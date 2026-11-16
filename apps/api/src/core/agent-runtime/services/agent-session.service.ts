import { parseAgentNotice } from '../utils/agent-notice';
import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { AgentHostClient } from '../ahp/ahp-client';
import type { AhpActionEnvelope, AhpInitializeResult, AhpSessionState } from '../ahp/ahp.types';
import { formLabels, parseAgentComment, parseAgentMessage, parseEnvironmentNote, parseEnvironmentRequest, parseMemoryNote, parseParentMessage, parsePresentCard, parseQuestionForm, parseWorkClaim, type QuestionForm } from '@agent-platform/api-contracts';
import { redactSecrets } from '../utils/redaction';
import { ProgressTimer } from '../utils/progress-timer';
import { CircuitBreaker, type BreakerState } from '@/modules/agent-jobs/reliability/circuit-breaker';
import { RetryPolicy } from '@/modules/agent-jobs/reliability/retry-policy';
import { callGuarded, type RetryRecord } from '@/modules/agent-jobs/reliability/guarded-call';
import { SessionTelemetry } from '@/modules/agent-jobs/telemetry/session-telemetry';

export interface AgentSessionEvent {
    type: string;
    message?: string;
    payload?: Record<string, unknown>;
}

export interface AgentApprovalRequest {
    turnId: string;
    toolCallId: string;
    toolName?: string;
}

export interface AgentSessionHandlers {
    onEvent: (event: AgentSessionEvent) => void | Promise<void>;
    /**
     * Called when the host marks a tool call as pending confirmation. Returning
     * `false` denies the call. When omitted, pending confirmations are denied
     * (never auto-approved).
     */
    onApprovalRequired?: (request: AgentApprovalRequest) => Promise<boolean>;
}

export interface AgentSessionInput {
    hostUrl: string;
    token?: string;
    provider: string;
    prompt: string;
    handlers: AgentSessionHandlers;
    timeoutMs?: number;
    clientId?: string;
    signal?: AbortSignal;
    protocolVersions?: string[];
    /** Directories the agent may work in, as URIs (default: the worker checkout). */
    workingDirectories?: string[];
    /**
     * Controller-held credentials keyed by the protected-resource id the host
     * advertises (e.g. `https://api.github.com`). Sent over AHP `authenticate`;
     * never placed in the worker environment.
     */
    credentials?: Record<string, string>;
    /** Upper bound for provider/session setup (separate from the whole-turn timeout). */
    readyTimeoutMs?: number;
    /** How long to wait for a freshly started worker's host to accept connections. */
    hostStartTimeoutMs?: number;
}

interface AdvertisedAgent {
    provider: string;
    protectedResources?: Array<{ resource: string; resource_name?: string; required?: boolean }>;
}

/** Breaker plus the last state that was recorded, so only a real transition is emitted. */
interface GuardState {
    breaker: CircuitBreaker;
    breakerState: BreakerState;
}

/** Mark an error as not worth retrying: the retry core reads `retryable: false` as a permanent failure. */
function permanent(error: unknown): Error {
    return Object.assign(error instanceof Error ? error : new Error(String(error)), { retryable: false });
}

/** Documented rename: the id the host registers for GitHub Copilot is `copilotcli`. */
export function normalizeProvider(provider: string): string {
    return provider === 'copilot' ? 'copilotcli' : provider;
}

export interface AgentSessionResult {
    status: 'completed' | 'failed' | 'cancelled' | 'needs_input';
    sessionUri: string;
    chatUri?: string;
    protocolVersion?: string;
    summary?: string;
    error?: string;
    /** Normalized questions the agent asked; only set when `status` is `needs_input`. */
    questions?: string[];
    /** The guided form the agent asked, validated; set with `questions` when the agent used one. */
    form?: QuestionForm;
}

/**
 * Owns the AHP session/chat lifecycle for a single job.
 *
 * The controller must never treat a successful WebSocket connection or a
 * successful `createSession` request as "ready": it waits for the `session/ready`
 * action (or `session/creationFailed`) exactly as the protocol defines.
 */
@Injectable()
export class AgentSessionService {
    private readonly logger = new Logger(AgentSessionService.name);

    async runSession(input: AgentSessionInput): Promise<AgentSessionResult> {
        const sessionUri = `ahp-session:/${randomUUID()}`;
        const client = new AgentHostClient({
            url: input.hostUrl,
            token: input.token,
            clientId: input.clientId ?? `agent-platform-job-${randomUUID()}`,
            protocolVersions: input.protocolVersions,
            reconnect: { enabled: true, maxAttempts: 3, baseDelayMs: 500 },
            logger: (line) => this.logger.debug(line),
        });

        const emit = async (event: AgentSessionEvent) => {
            await input.handlers.onEvent(event);
        };

        // One breaker and one latency/span tracer per job: nothing is shared across sessions.
        const retry = new RetryPolicy({
            maxAttempts: 4,
            baseDelayMs: 250,
            maxDelayMs: 4_000,
            budgetMs: input.readyTimeoutMs ?? 120_000,
        });
        const breaker = new CircuitBreaker({ failureThreshold: 5, cooldownMs: 30_000 });
        const state: GuardState = { breaker, breakerState: 'closed' };
        const telemetry = new SessionTelemetry({ emit: (event) => emit(event) });

        try {
            const init = await this.connectWhenReady(client, input.hostStartTimeoutMs ?? 60000, input.signal, emit);
            await emit({
                type: 'session.connected',
                message: `Connected to agent host (protocol ${init.protocolVersion})`,
                payload: { protocolVersion: init.protocolVersion },
            });

            const provider = normalizeProvider(input.provider);
            let agents: AdvertisedAgent[] | undefined;
            try {
                const root = await this.guarded('provider.subscribe', state, retry, emit, () => client.subscribe('ahp-root://'));
                const advertised = (root.state as { agents?: AdvertisedAgent[] } | undefined)?.agents;
                if (Array.isArray(advertised)) {
                    agents = advertised;
                    await emit({
                        type: 'session.providers',
                        payload: { providers: advertised.map((agent) => agent.provider) },
                    });
                }
            } catch (error) {
                this.logger.debug(`root subscribe skipped: ${redactSecrets(String(error))}`);
            }

            if (provider !== input.provider) {
                await emit({
                    type: 'session.provider_alias',
                    message: `Provider "${input.provider}" is an alias of "${provider}"`,
                });
            }

            // Fail fast, with the real cause, instead of waiting for a session that can never become ready.
            if (agents) {
                const agent = agents.find((candidate) => candidate.provider === provider);
                if (!agent) {
                    return {
                        status: 'failed',
                        sessionUri,
                        error: `Provider "${provider}" is not offered by the agent host (available: ${agents.map((a) => a.provider).join(', ') || 'none'})`,
                    };
                }
                for (const resource of agent.protectedResources ?? []) {
                    const token = input.credentials?.[resource.resource];
                    if (token) {
                        await this.guarded('provider.authenticate', state, retry, emit, () => client.authenticate(resource.resource, token));
                        await emit({
                            type: 'session.authenticated',
                            message: `Authenticated ${resource.resource_name ?? resource.resource}`,
                            payload: { resource: resource.resource },
                        });
                    } else if (resource.required) {
                        return {
                            status: 'failed',
                            sessionUri,
                            error: `Provider "${provider}" requires authentication for ${resource.resource_name ?? resource.resource} (${resource.resource}) and no credential is configured for it`,
                        };
                    }
                }
            }

            if (input.signal?.aborted) {
                return { status: 'cancelled', sessionUri };
            }

            // Listen BEFORE creating/subscribing so a fast `session/ready` is never missed.
            const readyWait = this.waitForSessionReady(client, sessionUri, input.signal, input.readyTimeoutMs ?? 120000);
            readyWait.catch(() => undefined);
            await this.guarded(
                'provider.createSession',
                state,
                retry,
                emit,
                () => client.createSession(sessionUri, provider, input.workingDirectories ?? ['file:///workspace']),
                { idempotent: false },
            );
            const snapshot = await this.guarded('provider.subscribe', state, retry, emit, () => client.subscribe(sessionUri));
            const initial = snapshot.state as AhpSessionState;
            await emit({
                type: 'session.created',
                message: `Session lifecycle: ${initial.lifecycle ?? 'unknown'}`,
                payload: { sessionUri, lifecycle: initial.lifecycle },
            });

            // The snapshot may already be terminal; no action would follow in that case.
            let ready: { kind: 'ready'; state: AhpSessionState } | { kind: 'failed'; error: string };
            if (initial.lifecycle === 'ready') {
                ready = { kind: 'ready', state: initial };
            } else if (initial.lifecycle === 'failed') {
                ready = { kind: 'failed', error: redactSecrets(describeCreationError(initial)) };
            } else {
                ready = await readyWait;
            }
            if (ready.kind === 'failed') {
                return { status: 'failed', sessionUri, error: ready.error };
            }

            const chatUri = this.resolveChatUri(ready.state, snapshot.resource);
            if (!chatUri) {
                return { status: 'failed', sessionUri, error: 'Session became ready without a default chat' };
            }
            await this.guarded('provider.subscribe', state, retry, emit, () => client.subscribe(chatUri));
            await emit({
                type: 'session.ready',
                message: `Session ready; chat ${chatUri}`,
                payload: { sessionUri, chatUri, protocolVersion: init.protocolVersion },
            });

            return await this.runTurn(client, { sessionUri, chatUri, ...input }, emit, telemetry);
        } catch (error) {
            const message = redactSecrets(error instanceof Error ? error.message : String(error));
            return { status: 'failed', sessionUri, error: message };
        } finally {
            await telemetry.finish().catch(() => undefined);
            client.close();
        }
    }

    /**
     * Runs one provider/session call through the retry policy and breaker and emits what happened: `agent.retry` per
     * retry, `agent.breaker` on a state change, and one `agent.call` carrying the terminal outcome and attempt count.
     * Anything with a side effect must pass `{ idempotent: false }` and is then attempted exactly once.
     */
    private async guarded<T>(
        call: string,
        state: GuardState,
        retry: RetryPolicy,
        emit: (event: AgentSessionEvent) => Promise<void>,
        operation: () => Promise<T>,
        options: { idempotent?: boolean } = {},
    ): Promise<T> {
        const idempotent = options.idempotent ?? true;
        const result = await callGuarded({
            operation,
            retry,
            breaker: state.breaker,
            idempotent,
            onRetry: async (record: RetryRecord) => {
                await emit({
                    type: 'retry',
                    message: `${call} failed (${record.failureClass}); retrying in ${record.delayMs}ms`,
                    payload: {
                        call,
                        attempt: record.attempt,
                        nextAttempt: record.attempt + 1,
                        delayMs: record.delayMs,
                        failureClass: record.failureClass,
                        reason: record.reason,
                        idempotent,
                    },
                });
            },
        });
        if (result.breaker.state !== state.breakerState) {
            state.breakerState = result.breaker.state;
            await emit({
                type: 'breaker',
                message: `Provider breaker ${result.breaker.state} after ${call}`,
                payload: {
                    call,
                    state: result.breaker.state,
                    failures: result.breaker.failures,
                    retryAfterMs: result.breaker.retryAfterMs,
                },
            });
        }
        await emit({
            type: 'call',
            message: `${call} ${result.outcome}`,
            payload: {
                call,
                outcome: result.outcome,
                idempotent,
                attempts: result.attempts.length,
                durationMs: result.durationMs,
                failureClass: result.failureClass ?? null,
                reason: result.reason ?? null,
                breakerState: result.breaker.state,
                ...(result.retryAfterMs === undefined ? {} : { retryAfterMs: result.retryAfterMs }),
            },
        });
        if (result.outcome === 'ok') return result.value as T;
        throw result.error ?? new Error(`${call} refused: circuit breaker open`);
    }

    /**
     * A just-started worker needs a moment before its host listens. Retry only
     * "not reachable yet" failures; auth/protocol errors (e.g. 403) fail immediately.
     */
    private async connectWhenReady(
        client: AgentHostClient,
        timeoutMs: number,
        signal: AbortSignal | undefined,
        emit: (event: AgentSessionEvent) => Promise<void>,
    ) {
        // The deadline, not the breaker, bounds a slow-booting worker: a warming host must not block later calls.
        const retry = new RetryPolicy({ maxAttempts: 64, baseDelayMs: 250, maxDelayMs: 2_000, factor: 2, jitterRatio: 0, budgetMs: timeoutMs });
        const result = await callGuarded({
            operation: async () => {
                if (signal?.aborted) throw permanent(new Error('cancelled'));
                try {
                    return await client.connect();
                } catch (error) {
                    // Only an explicit HTTP 401/403 from the host is a permanent (auth) failure. Do not match
                    // loose digits: error text contains the port number (e.g. 127.0.0.1:40123).
                    const message = error instanceof Error ? error.message : String(error);
                    throw /Unexpected server response: 40[13]\b/i.test(message) ? permanent(error) : error;
                }
            },
            retry,
            onRetry: async (record: RetryRecord) => {
                await emit({
                    type: 'retry',
                    message: `Agent host not reachable yet; retrying in ${record.delayMs}ms`,
                    payload: { call: 'provider.connect', attempt: record.attempt, delayMs: record.delayMs, reason: record.reason },
                });
            },
        });
        await emit({
            type: 'call',
            message: `provider.connect ${result.outcome}`,
            payload: {
                call: 'provider.connect',
                outcome: result.outcome,
                idempotent: true,
                attempts: result.attempts.length,
                durationMs: result.durationMs,
                failureClass: result.failureClass ?? null,
                reason: result.reason ?? null,
                breakerState: 'closed',
            },
        });
        if (result.outcome === 'ok') return result.value as AhpInitializeResult;
        throw result.error ?? new Error('Agent host not reachable');
    }

    private resolveChatUri(state: AhpSessionState, fallbackChat: string): string | undefined {
        if (typeof state.defaultChat === 'string' && state.defaultChat.length > 0) {
            return state.defaultChat;
        }
        const first = state.chats?.[0] as { uri?: string; resource?: string; id?: string } | undefined;
        if (first) return first.resource ?? first.uri ?? `ahp-chat:/${first.id}`;
        return fallbackChat.startsWith('ahp-chat:/') ? fallbackChat : undefined;
    }

    private async waitForSessionReady(
        client: AgentHostClient,
        sessionUri: string,
        signal: AbortSignal | undefined,
        timeoutMs = 120000,
    ): Promise<{ kind: 'ready'; state: AhpSessionState } | { kind: 'failed'; error: string }> {
        return await new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                cleanup();
                reject(
                    new Error(
                        `Agent session did not become ready within ${Math.round(timeoutMs / 1000)}s (host still "creating"); ` +
                            'typical causes: provider authentication or provider backend unreachable from the worker',
                    ),
                );
            }, timeoutMs);
            const onAbort = () => {
                cleanup();
                reject(new Error('Session cancelled before it became ready'));
            };
            const offLost = client.onLost((reason) => {
                cleanup();
                reject(new Error(reason));
            });
            const offAction = client.onAction((envelope: AhpActionEnvelope) => {
                if (envelope.channel !== sessionUri) return;
                if (envelope.action.type === 'session/ready') {
                    cleanup();
                    resolve({ kind: 'ready', state: (envelope.action.state as AhpSessionState) ?? {} });
                } else if (envelope.action.type === 'session/creationFailed') {
                    cleanup();
                    resolve({
                        kind: 'failed',
                        error: redactSecrets(String(envelope.action.error ?? 'session creation failed')),
                    });
                }
            });
            const cleanup = () => {
                clearTimeout(timer);
                offAction();
                offLost();
                signal?.removeEventListener('abort', onAbort);
            };
            signal?.addEventListener('abort', onAbort, { once: true });
        });
    }

    private async runTurn(
        client: AgentHostClient,
        input: AgentSessionInput & { sessionUri: string; chatUri: string },
        emit: (event: AgentSessionEvent) => Promise<void>,
        telemetry: SessionTelemetry,
    ): Promise<AgentSessionResult> {
        let summary = '';
        const idleTimeoutMs = input.timeoutMs ?? 900000;
        const maxTurnMs = Math.max(idleTimeoutMs * 2, 30 * 60_000);
        // Questions asked by the agent during this turn, in arrival order before `chat/turnComplete`.
        const pendingQuestions: { value: string[]; form?: QuestionForm } = { value: [] };

        // Actions are handled strictly in arrival order. Handlers persist events asynchronously, so
        // without a queue a late delta could be recorded after `turn.completed` or after the job has
        // moved on to VALIDATING, breaking the append-only event order.
        let queue: Promise<void> = Promise.resolve();
        let progressTimer: ProgressTimer | undefined;
        // Token deltas are coalesced (one persisted event per ~300ms / ~1.5KB) instead of one row per token.
        const deltas = { text: '', lastFlush: Date.now() };
        // Any action from the host counts as progress: a turn that keeps using tools is not killed by the idle clock.
        const progress = new Promise<never>((_, reject) => {
            const timer = new ProgressTimer(idleTimeoutMs, maxTurnMs, (timeout) => {
                reject(new Error(timeout.kind === 'idle'
                    ? `Agent turn timed out: no progress for ${Math.round(timeout.idleMs / 60_000)} min (last activity: ${timeout.last})`
                    : `Agent turn exceeded the maximum runtime of ${Math.round(timeout.maxMs / 60_000)} min`));
            });
            timer.start();
            progressTimer = timer;
        });
        progress.catch(() => undefined);
        const completion = new Promise<{ status: 'completed' | 'failed' | 'needs_input'; error?: string }>((resolve) => {
            const off = client.onAction((envelope: AhpActionEnvelope) => {
                progressTimer?.touch(String((envelope.action as { type?: unknown })?.type ?? 'activity'));
                if (envelope.channel !== input.chatUri) return;
                const action = envelope.action as { type: string; [key: string]: unknown };
                queue = queue
                    .then(() =>
                        this.handleChatAction(client, input, action, emit, (text) => {
                            summary += text;
                        }, resolve, off, deltas, pendingQuestions, telemetry),
                    )
                    .catch((error) => this.logger.warn(`chat action handler failed: ${redactSecrets(String(error))}`));
            });
        });

        const lost = new Promise<never>((_, reject) => {
            client.onLost((reason) => reject(new Error(reason)));
        });
        lost.catch(() => undefined);
        const aborted = new Promise<never>((_, reject) => {
            if (!input.signal) return;
            input.signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
        });

        // Persist the turn before the prompt leaves: a fast first delta must never be recorded before its turn.
        await emit({ type: 'turn.started', payload: {} });
        if (!telemetry.canStartModelCall) {
            return {
                status: 'failed',
                sessionUri: input.sessionUri,
                chatUri: input.chatUri,
                error: 'Model latency budget exceeded: further model calls were stopped',
            };
        }
        telemetry.modelStarted();
        client.sendTurn(input.chatUri, input.prompt);

        try {
            const outcome = await Promise.race([completion, progress, aborted, lost]);
            // Every queued action (and its persisted event) is flushed before we report a result.
            await queue;
            if (outcome.status === 'failed') {
                return { status: 'failed', sessionUri: input.sessionUri, chatUri: input.chatUri, error: outcome.error };
            }
            if (outcome.status === 'needs_input') {
                return {
                    status: 'needs_input',
                    sessionUri: input.sessionUri,
                    chatUri: input.chatUri,
                    summary: summary.trim().slice(0, 20000),
                    questions: pendingQuestions.value,
                    ...(pendingQuestions.form ? { form: pendingQuestions.form } : {}),
                };
            }
            return {
                status: 'completed',
                sessionUri: input.sessionUri,
                chatUri: input.chatUri,
                summary: summary.trim().slice(0, 20000),
            };
        } catch (error) {
            // Timeout, cancellation or a lost host: the queue is done, but a coalesced tail may still be buffered.
            await queue.catch(() => undefined);
            if (deltas.text) {
                const text = deltas.text;
                deltas.text = '';
                await emit({ type: 'turn.delta', payload: { length: text.length, content: redactSecrets(text) } });
            }
            const message = redactSecrets(error instanceof Error ? error.message : String(error));
            const cancelled = message === 'cancelled';
            return {
                status: cancelled ? 'cancelled' : 'failed',
                sessionUri: input.sessionUri,
                chatUri: input.chatUri,
                error: cancelled ? undefined : message,
            };
        } finally {
            await telemetry.finish().catch(() => undefined);
            progressTimer?.stop(); // otherwise every finished turn keeps its timers alive
        }
    }

    protected async handleChatAction(
        client: AgentHostClient,
        input: AgentSessionInput & { chatUri: string },
        action: { type: string; [key: string]: unknown },
        emit: (event: AgentSessionEvent) => Promise<void>,
        appendText: (text: string) => void,
        resolve: (value: { status: 'completed' | 'failed' | 'needs_input'; error?: string }) => void,
        off: () => void,
        deltas: { text: string; lastFlush: number },
        pendingQuestions: { value: string[]; form?: QuestionForm } = { value: [] },
        telemetry?: SessionTelemetry,
    ): Promise<void> {
        const type = String(action.type ?? '');
        const turnId = String(action.turnId ?? '');

        // Keep the last 64 characters buffered: redaction works on contiguous text, and a token split across two
        // persisted deltas would be stored in two harmless-looking halves. `all` is used when the burst really ends.
        const flushDeltas = async (all = false) => {
            if (!deltas.text) return;
            const text = all ? deltas.text : deltas.text.slice(0, Math.max(0, deltas.text.length - 64));
            if (!text) return;
            deltas.text = deltas.text.slice(text.length);
            deltas.lastFlush = Date.now();
            await emit({ type: 'turn.delta', payload: { length: text.length, content: redactSecrets(text) } });
        };

        if (type === 'chat/delta') {
            const content = typeof action.content === 'string' ? action.content : '';
            if (content) {
                appendText(content);
                deltas.text += content;
            }
            if (deltas.text.length >= 1500 || Date.now() - deltas.lastFlush >= 300) await flushDeltas();
            return;
        }
        // Any other action ends the current burst: flush it whole so event order matches arrival order.
        await flushDeltas(true);

        switch (type) {
            case 'chat/reasoning': {
                const content = typeof action.content === 'string' ? action.content : '';
                if (content) {
                    await emit({
                        type: 'reasoning',
                        payload: { length: content.length, content: redactSecrets(content) },
                    });
                }
                break;
            }
            case 'chat/reflectionMode': {
                const mode = action.mode;
                if (mode === 'off' || mode === 'brief' || mode === 'full') {
                    await emit({ type: 'reflection.mode', payload: { mode } });
                }
                break;
            }
            case 'chat/toolCallStart': {
                // The model call that asked for this tool is over; the tool call gets its own span.
                await telemetry?.modelEnded({ status: 'ok' });
                telemetry?.toolStarted(action.toolCallId, action.toolName ?? action.name);
                const payload: Record<string, unknown> = {
                    toolCallId: action.toolCallId,
                    toolName: action.toolName ?? action.name,
                };
                const toolInput = typeof action.input === 'string' ? action.input : '';
                // Redact before truncating: a secret cut in half would slip past the patterns.
                if (toolInput) payload.input = redactSecrets(toolInput).slice(0, 2000);
                await emit({ type: 'tool.started', message: 'Tool call started', payload });
                break;
            }
            case 'chat/toolCallReady': {
                const toolCallId = String(action.toolCallId ?? '');
                const requiresConfirmation =
                    action.requiresConfirmation === true || action.state === 'pending-confirmation';
                if (requiresConfirmation) {
                    const approved = input.handlers.onApprovalRequired
                        ? await input.handlers.onApprovalRequired({
                              turnId,
                              toolCallId,
                              toolName: action.toolName as string | undefined,
                          })
                        : false;
                    client.confirmToolCall(input.chatUri, turnId, toolCallId, approved, approved ? undefined : 'denied');
                    await emit({
                        type: 'tool.confirmation',
                        message: approved ? 'Tool call approved' : 'Tool call denied',
                        payload: { toolCallId, approved },
                    });
                } else {
                    await emit({ type: 'tool.ready', payload: { toolCallId } });
                }
                break;
            }
            case 'chat/toolCallComplete': {
                await telemetry?.toolCompleted(action.toolCallId, action.isError === true);
                telemetry?.modelStarted();
                const payload: Record<string, unknown> = { toolCallId: action.toolCallId };
                const output = typeof action.output === 'string' ? action.output : '';
                if (output) payload.output = redactSecrets(output).slice(0, 4000);
                if (action.isError === true) payload.isError = true;
                await emit({ type: 'tool.completed', payload });
                break;
            }
            case 'chat/usage': {
                // Cumulative for the turn, reported after every model call by hosts that know their token counts.
                const count = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0);
                await emit({
                    type: 'usage',
                    payload: { promptTokens: count(action.promptTokens), completionTokens: count(action.completionTokens), totalTokens: count(action.totalTokens), requests: count(action.requests) },
                });
                break;
            }
            case 'chat/notice': {
                // How the agent's own run is going (context compacted, repeating itself, budget low): validated, then shown in the session.
                const notice = parseAgentNotice(action.notice);
                if (notice) await emit({ type: 'notice', payload: { notice } });
                break;
            }
            case 'chat/present': {
                // A card the agent wants people to see (status, findings, a table...): validated here, shown in the session.
                const card = parsePresentCard(action.card);
                if (card) await emit({ type: 'present', payload: { card } });
                break;
            }
            // What the agent shares with the rest of the platform. Validated here; the job worker acts on the events
            // (post the comment, store the memory, record the claim, deliver the message) and decides what is allowed.
            case 'chat/comment': {
                const comment = parseAgentComment(action.comment);
                if (comment) await emit({ type: 'comment', payload: { comment } });
                break;
            }
            case 'chat/remember': {
                const note = parseMemoryNote(action.note);
                if (note) await emit({ type: 'remember', payload: { note } });
                break;
            }
            case 'chat/claim': {
                const claim = parseWorkClaim(action.claim);
                if (claim) await emit({ type: 'claim', payload: { claim } });
                break;
            }
            case 'chat/environment': {
                const environment = parseEnvironmentNote(action.environment ?? action);
                if (environment) await emit({ type: 'environment', payload: { environment } });
                break;
            }
            case 'chat/environment-request': {
                const request = parseEnvironmentRequest(action.request ?? action);
                if (request) await emit({ type: 'environment_request', payload: { request } });
                break;
            }
            case 'chat/message': {
                const message = parseAgentMessage(action.message);
                if (message) await emit({ type: 'message', payload: { message } });
                break;
            }
            case 'chat/parent-message': {
                const message = parseParentMessage(action.message);
                if (message) await emit({ type: 'parent_message', payload: { message } });
                break;
            }
            case 'chat/needsHelp': {
                // An escalation is durable: the card is shown and the job parks on the same question flow.
                const question = typeof action.question === 'string' ? action.question.trim().slice(0, 500) : '';
                const context = typeof action.context === 'string' ? action.context.trim().slice(0, 1000) : '';
                if (question) await emit({ type: 'needs_help', payload: { question, ...(context ? { context } : {}) } });
                break;
            }
            case 'chat/questions': {
                // A guided form (choices, steps, widgets...) is validated here; one that cannot be shown falls back to its labels.
                const parsed = action.form !== undefined ? parseQuestionForm(action.form) : null;
                if (parsed?.form) {
                    const labels = formLabels(parsed.form).map((label) => label.slice(0, 500));
                    pendingQuestions.value = labels;
                    pendingQuestions.form = parsed.form;
                    await emit({ type: 'questions', payload: { questions: labels, form: parsed.form, ...(parsed.problems.length ? { problems: parsed.problems } : {}) } });
                    break;
                }
                const questions = normalizeQuestions(action.questions);
                if (questions.length) {
                    pendingQuestions.value = questions;
                    pendingQuestions.form = undefined;
                    await emit({ type: 'questions', payload: { questions, ...(parsed?.problems.length ? { problems: parsed.problems } : {}) } });
                }
                break;
            }
            case 'chat/turnComplete':
                await telemetry?.modelEnded({ status: 'ok' });
                await emit({ type: 'turn.completed', payload: { turnId } });
                off();
                resolve(
                    pendingQuestions.value.length
                        ? { status: 'needs_input' }
                        : { status: 'completed' },
                );
                break;
            case 'session/error':
            case 'chat/turnFailed':
                await telemetry?.modelEnded({ status: 'error' });
                off();
                resolve({ status: 'failed', error: redactSecrets(String(action.error ?? 'agent turn failed')) });
                break;
            default:
                break;
        }
    }
}

/** Trim, drop empty, cap each question at 500 chars, and keep at most 5 (the protocol's own limit). */
function normalizeQuestions(raw: unknown): string[] {
    if (!Array.isArray(raw)) return [];
    return raw
        .filter((entry): entry is string => typeof entry === 'string')
        .map((entry) => entry.trim().slice(0, 500))
        .filter((entry) => entry.length > 0)
        .slice(0, 5);
}

function describeCreationError(state: AhpSessionState): string {
    const error = (state as { creationError?: { message?: string } | string }).creationError;
    if (typeof error === 'string') return error;
    return error?.message ?? 'session creation failed';
}
