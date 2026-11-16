/**
 * Tool gateway orchestration.
 *
 * One pipeline for every tool call:
 *   validate -> approval policy -> egress (network) -> rate limit -> capability
 *   -> dry-run preview / cache lookup -> execute -> cache + audit + redact.
 *
 * The gateway never executes a denied, needs-approval or dry-run call. All
 * outcomes are typed and reference the audit sequence that recorded them.
 */

import { redactSecrets as redactPatterns, sanitizeError } from '@/core/agent-runtime/utils/redaction';
import type { AgentRole } from '@/modules/agent-jobs/utils/roles';
import type { Clock } from '@/modules/agent-jobs/safety/capability-token';
import type { ApprovalPolicy } from './approval';
import type { AuditEntry, AuditLedger } from './audit';
import type { ToolResultCache } from './cache';
import type { CapabilityBroker } from './capability';
import type { ToolCatalog } from './catalog';
import type { ToolEgressGuard } from './egress';
import type { HeartbeatMonitor } from './heartbeat';
import { previewToolCall, type DryRunPreview } from './preview';
import type { ToolRateLimiter } from './rate-limit';
import type { SecretsBroker } from './secrets';
import { scanOutbound, type DlpPolicy } from './dlp';
import type { ToolApprovalPolicy } from './tool-approval';
import type { ToolDefinition } from './types';

export interface ToolCallRequest {
    jobId: string;
    projectId: string;
    agentId: string;
    role: AgentRole;
    tool: string;
    args: Record<string, unknown>;
    repository?: string;
    /** Paths touched by the call, used by path approval rules. */
    paths?: readonly string[];
    /** Command executed by shell tools, used by command approval rules. */
    command?: string;
    /** Scoped capability token. Required unless the gateway disables token checks. */
    capabilityToken?: string;
    /** Set only after an approval workflow approved a needs-approval decision. */
    approved?: boolean;
    /** Return a preview instead of executing a write or shell call. */
    dryRun?: boolean;
    /** Rate-limit cost. Defaults to 1. */
    cost?: number;
}

export interface ToolExecutionContext {
    tool: string;
    jobId: string;
    projectId: string;
    agentId: string;
    /** Extend the execution lease while the tool is still working. */
    heartbeat(): void;
}

export type ToolExecutor = (args: Record<string, unknown>, context: ToolExecutionContext) => unknown | Promise<unknown>;

interface ToolCallBase {
    tool: string;
    jobId: string;
    projectId: string;
    /** Sequence of the audit record for this outcome. */
    auditSeq: number;
}

export interface ToolSuccessOutcome extends ToolCallBase {
    outcome: 'success';
    result: unknown;
    /** Redacted, byte-bounded preview for display and audit. */
    resultPreview: string;
    durationMs: number;
}

export interface ToolCachedOutcome extends ToolCallBase {
    outcome: 'cached';
    result: unknown;
    resultPreview: string;
    durationMs: number;
}

export interface ToolDryRunOutcome extends ToolCallBase {
    outcome: 'dry-run';
    preview: DryRunPreview;
    durationMs: number;
}

export type ToolDeniedStage = 'validation' | 'policy' | 'dlp' | 'egress' | 'rate-limit' | 'capability';

export interface ToolDeniedOutcome extends ToolCallBase {
    outcome: 'denied';
    stage: ToolDeniedStage;
    reason: string;
    /** Present for rate-limit denials. */
    retryAfterMs?: number;
}

export interface ToolNeedsApprovalOutcome extends ToolCallBase {
    outcome: 'needs-approval';
    stage: 'policy';
    reason: string;
}

export interface ToolErrorOutcome extends ToolCallBase {
    outcome: 'error';
    stage: 'execution';
    reason: string;
    durationMs: number;
}

export type ToolCallOutcome =
    | ToolSuccessOutcome
    | ToolCachedOutcome
    | ToolDryRunOutcome
    | ToolDeniedOutcome
    | ToolNeedsApprovalOutcome
    | ToolErrorOutcome;

type WithoutAuditSeq<T> = T extends unknown ? Omit<T, 'auditSeq'> : never;
type PendingOutcome = WithoutAuditSeq<ToolCallOutcome>;
type AuditScope = Omit<AuditEntry, 'jobId' | 'projectId' | 'tool'>;

export interface ToolGatewayOptions {
    catalog: ToolCatalog;
    approval: ApprovalPolicy;
    rateLimiter: ToolRateLimiter;
    capabilities: CapabilityBroker;
    audit: AuditLedger;
    cache?: ToolResultCache;
    egress?: ToolEgressGuard;
    heartbeat?: HeartbeatMonitor;
    secrets?: SecretsBroker;
    /** Outbound data-loss prevention for tool arguments. */
    dlp?: DlpPolicy;
    /** Harness-independent tool approval: tool pattern -> none/before/after. */
    toolApproval?: ToolApprovalPolicy;
    clock?: Clock;
    /** Defaults to true: every call must present a valid scoped token. */
    requireToken?: boolean;
}

class ToolTimeoutError extends Error {
    constructor(timeoutMs: number) {
        super(`tool timed out after ${timeoutMs}ms`);
        this.name = 'ToolTimeoutError';
    }
}

export class ToolGateway {
    private readonly catalog: ToolCatalog;
    private readonly approval: ApprovalPolicy;
    private readonly rateLimiter: ToolRateLimiter;
    private readonly capabilities: CapabilityBroker;
    private readonly audit: AuditLedger;
    private readonly cache?: ToolResultCache;
    private readonly egress?: ToolEgressGuard;
    private readonly heartbeat?: HeartbeatMonitor;
    private readonly secrets?: SecretsBroker;
    private readonly dlp?: DlpPolicy;
    private readonly toolApproval?: ToolApprovalPolicy;
    private readonly clock: Clock;
    private readonly requireToken: boolean;

    constructor(options: ToolGatewayOptions) {
        this.catalog = options.catalog;
        this.approval = options.approval;
        this.rateLimiter = options.rateLimiter;
        this.capabilities = options.capabilities;
        this.audit = options.audit;
        this.cache = options.cache;
        this.egress = options.egress;
        this.heartbeat = options.heartbeat;
        this.secrets = options.secrets;
        this.dlp = options.dlp;
        this.toolApproval = options.toolApproval;
        this.clock = options.clock ?? Date.now;
        this.requireToken = options.requireToken ?? true;
    }

    async call(request: ToolCallRequest, execute: ToolExecutor): Promise<ToolCallOutcome> {
        const startedAt = this.clock();
        const base = {
            tool: typeof request.tool === 'string' && request.tool.length > 0 ? request.tool : '(unknown)',
            jobId: typeof request.jobId === 'string' ? request.jobId : '',
            projectId: typeof request.projectId === 'string' ? request.projectId : '',
        };

        const invalid = invalidRequest(request);
        if (invalid) {
            return this.settle({ ...base, outcome: 'denied', stage: 'validation', reason: invalid }, {
                outcome: 'denied',
                reason: invalid,
                detail: { args: request.args },
            });
        }

        const validation = this.catalog.validateCall(request.tool, request.role, request.args);
        if (!validation.ok) {
            return this.settle({ ...base, outcome: 'denied', stage: 'validation', reason: validation.reason }, {
                outcome: 'denied',
                reason: validation.reason,
                detail: { code: validation.code, args: request.args },
            });
        }
        const tool = validation.tool;
        let args = request.args;

        let dlpNote = '';
        if (this.dlp) {
            const scan = scanOutbound(args, this.dlp);
            const summary = scan.findings.map((finding) => `${finding.label} ×${finding.count}`).join(', ');
            if (scan.action === 'block') {
                const reason = `outbound content blocked by DLP: ${summary}`;
                return this.settle({ ...base, outcome: 'denied', stage: 'dlp', reason }, {
                    outcome: 'denied',
                    reason,
                    role: request.role,
                    detail: { findings: scan.findings },
                });
            }
            if (scan.action === 'redact') {
                args = scan.value as Record<string, unknown>;
                dlpNote = `redacted by DLP: ${summary}`;
            }
        }

        const toolApproval = this.toolApproval?.decide(tool.id);
        const toolApprovalNote = toolApproval?.mode === 'before' ? `${toolApproval.reason} (approved)` : toolApproval?.mode === 'after' ? `post-approval required: ${toolApproval.reason}` : '';

        const approval = this.approval.decide({
            tool: tool.id,
            repository: request.repository,
            role: request.role,
            paths: request.paths,
            command: request.command,
            defaultDecision: tool.defaultApproval,
        });

        if (approval.decision === 'deny') {
            return this.settle({ ...base, outcome: 'denied', stage: 'policy', reason: approval.reason }, {
                outcome: 'denied',
                reason: approval.reason,
                role: request.role,
                detail: { ruleId: approval.ruleId, args },
            });
        }

        if (approval.decision === 'needs-approval' && request.approved !== true) {
            return this.settle({ ...base, outcome: 'needs-approval', stage: 'policy', reason: approval.reason }, {
                outcome: 'needs-approval',
                reason: approval.reason,
                role: request.role,
                detail: { ruleId: approval.ruleId, args },
            });
        }

        if (toolApproval?.mode === 'before' && request.approved !== true) {
            const reason = `approval required before ${tool.id}: ${toolApproval.reason}`;
            return this.settle({ ...base, outcome: 'needs-approval', stage: 'policy', reason }, {
                outcome: 'needs-approval',
                reason,
                role: request.role,
                detail: { ruleId: toolApproval.ruleId, args },
            });
        }

        const approvalNote = [approval.decision === 'needs-approval' ? `${approval.reason} (approved)` : approval.reason, toolApprovalNote, dlpNote].filter(Boolean).join('; ');

        if (tool.access === 'network') {
            if (!this.egress) {
                return this.settle(
                    { ...base, outcome: 'denied', stage: 'egress', reason: 'egress guard is not configured' },
                    { outcome: 'denied', reason: 'egress guard is not configured', role: request.role },
                );
            }
            const url = readStringArg(args, ['url', 'href', 'endpoint']);
            if (!url) {
                return this.settle(
                    { ...base, outcome: 'denied', stage: 'egress', reason: 'network tool needs a url argument' },
                    { outcome: 'denied', reason: 'network tool needs a url argument', role: request.role },
                );
            }
            const egress = this.egress.check(url);
            if (!egress.allowed) {
                const reason = `egress denied: ${egress.reason}${egress.rule ? ` (${egress.rule})` : ''}`;
                return this.settle({ ...base, outcome: 'denied', stage: 'egress', reason }, {
                    outcome: 'denied',
                    reason,
                    role: request.role,
                    detail: { url },
                });
            }
        }

        const rate = this.rateLimiter.evaluate({
            tool: tool.id,
            projectId: request.projectId,
            agentId: request.agentId,
            cost: request.cost,
        });
        if (!rate.allowed) {
            const scope = rate.bucket ? `${rate.bucket.scope}:${rate.bucket.id}` : 'rate-limit';
            const reason = `rate limit exceeded for ${scope}`;
            return this.settle({ ...base, outcome: 'denied', stage: 'rate-limit', reason, retryAfterMs: rate.retryAfterMs }, {
                outcome: 'denied',
                reason,
                role: request.role,
                detail: { scope, retryAfterMs: rate.retryAfterMs },
            });
        }

        if (this.requireToken) {
            const token = request.capabilityToken;
            if (typeof token !== 'string' || token.length === 0) {
                return this.settle(
                    { ...base, outcome: 'denied', stage: 'capability', reason: 'missing capability token' },
                    { outcome: 'denied', reason: 'missing capability token', role: request.role },
                );
            }
            const check = this.capabilities.consume(token, {
                tool: tool.id,
                jobId: request.jobId,
                projectId: request.projectId,
            });
            if (!check.ok) {
                const reason = `capability denied: ${check.reason}`;
                return this.settle({ ...base, outcome: 'denied', stage: 'capability', reason }, {
                    outcome: 'denied',
                    reason,
                    role: request.role,
                });
            }
        }

        if (request.dryRun) {
            const preview = buildDryRunPreview(tool, args);
            if (!preview) {
                const reason = 'dry-run preview requires write(path, content) or shell(command) arguments';
                return this.settle({ ...base, outcome: 'denied', stage: 'validation', reason }, {
                    outcome: 'denied',
                    reason,
                    role: request.role,
                });
            }
            return this.settle(
                { ...base, outcome: 'dry-run', preview, durationMs: this.clock() - startedAt },
                {
                    outcome: 'dry-run',
                    reason: preview.destructive ? 'destructive preview' : 'preview',
                    role: request.role,
                    detail: { preview },
                },
            );
        }

        const cacheInput = {
            tool: tool.id,
            args,
            scope: `${request.projectId}:${request.agentId}`,
        };

        if (this.cache && tool.access === 'read' && tool.deterministic) {
            const hit = this.cache.get(cacheInput);
            if (hit.hit) {
                const resultPreview = this.previewResult(hit.value, tool.maxOutputBytes);
                return this.settle(
                    {
                        ...base,
                        outcome: 'cached',
                        result: hit.value,
                        resultPreview,
                        durationMs: this.clock() - startedAt,
                    },
                    {
                        outcome: 'cached',
                        reason: approvalNote,
                        role: request.role,
                        detail: { args, result: resultPreview },
                    },
                );
            }
        }

        const execution = this.heartbeat?.start({
            tool: tool.id,
            jobId: request.jobId,
            timeoutMs: tool.timeoutMs,
        });

        const context: ToolExecutionContext = {
            tool: tool.id,
            jobId: request.jobId,
            projectId: request.projectId,
            agentId: request.agentId,
            heartbeat: () => {
                if (!execution) return;
                try {
                    this.heartbeat?.heartbeat(execution.id);
                } catch {
                    // The monitor may have pruned or timed out this record already.
                }
            },
        };

        try {
            const result = await withTimeout(
                Promise.resolve().then(() => execute(args, context)),
                tool.timeoutMs,
            );
            const durationMs = this.clock() - startedAt;

            if (execution) {
                try {
                    this.heartbeat?.finish(execution.id, 'succeeded');
                } catch {
                    // Observed only; the call already succeeded.
                }
            }

            if (this.cache && tool.access === 'read' && tool.deterministic) {
                this.cache.set(cacheInput, result);
            }

            const resultPreview = this.previewResult(result, tool.maxOutputBytes);
            return this.settle(
                { ...base, outcome: 'success', result, resultPreview, durationMs },
                {
                    outcome: 'allowed',
                    reason: approvalNote,
                    role: request.role,
                    durationMs,
                    detail: { args, result: resultPreview },
                },
            );
        } catch (error) {
            const durationMs = this.clock() - startedAt;
            const timedOut = error instanceof ToolTimeoutError;

            if (execution) {
                try {
                    this.heartbeat?.finish(execution.id, timedOut ? 'timed-out' : 'failed');
                } catch {
                    // Best effort: the record may already be gone.
                }
            }

            const reason = this.redact(timedOut ? (error as Error).message : sanitizeError(error));
            return this.settle(
                { ...base, outcome: 'error', stage: 'execution', reason, durationMs },
                {
                    outcome: 'error',
                    reason,
                    role: request.role,
                    durationMs,
                    detail: { args },
                },
            );
        }
    }

    private settle(partial: PendingOutcome, entry: AuditScope): ToolCallOutcome {
        const detail = entry.detail === undefined ? undefined : this.redactDetail(entry.detail);
        const record = this.audit.append({
            ...entry,
            detail,
            jobId: partial.jobId,
            projectId: partial.projectId,
            tool: partial.tool,
        });
        return { ...partial, auditSeq: record.seq } as ToolCallOutcome;
    }

    private previewResult(value: unknown, maxBytes: number): string {
        let text: string;
        if (typeof value === 'string') {
            text = value;
        } else {
            try {
                text = JSON.stringify(value) ?? String(value);
            } catch {
                text = '[unserializable]';
            }
        }
        return truncateUtf8(this.redact(text), maxBytes);
    }

    private redact(text: string): string {
        const scoped = this.secrets ? this.secrets.redact(text) : text;
        return redactPatterns(scoped);
    }

    private redactDetail(value: unknown, depth = 0): unknown {
        if (depth > 8) return '[deep]';
        if (typeof value === 'string') return this.redact(value);
        if (Array.isArray(value)) return value.map((entry) => this.redactDetail(entry, depth + 1));
        if (typeof value === 'object' && value !== null) {
            const output: Record<string, unknown> = {};
            for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
                output[key] = this.redactDetail(entry, depth + 1);
            }
            return output;
        }
        return value;
    }
}

function buildDryRunPreview(tool: ToolDefinition, args: Record<string, unknown>): DryRunPreview | null {
    if (tool.access === 'write') {
        const path = args.path;
        const content = args.content;
        if (typeof path !== 'string' || typeof content !== 'string') return null;
        const previous =
            args.previousContent === null
                ? null
                : typeof args.previousContent === 'string'
                  ? args.previousContent
                  : undefined;
        return previewToolCall({ kind: 'write', path, content, previousContent: previous });
    }

    if (tool.access === 'shell') {
        const command = args.command;
        if (typeof command !== 'string') return null;
        const cwd = typeof args.cwd === 'string' ? args.cwd : undefined;
        return previewToolCall({ kind: 'shell', command, cwd });
    }

    return null;
}

function readStringArg(args: Record<string, unknown>, keys: readonly string[]): string | null {
    for (const key of keys) {
        const value = args[key];
        if (typeof value === 'string' && value.length > 0) return value;
    }
    return null;
}

function invalidRequest(request: ToolCallRequest): string | null {
    for (const key of ['jobId', 'projectId', 'agentId', 'tool'] as const) {
        if (typeof request[key] !== 'string' || request[key].trim().length === 0) {
            return `${key} must be a non-empty string`;
        }
    }
    if (typeof request.role !== 'string' || request.role.trim().length === 0) return 'role must be a non-empty string';
    if (typeof request.args !== 'object' || request.args === null || Array.isArray(request.args)) {
        return 'args must be an object';
    }
    if (request.cost !== undefined && (!Number.isInteger(request.cost) || request.cost <= 0)) {
        return 'cost must be a positive integer';
    }
    return null;
}

function withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new ToolTimeoutError(timeoutMs)), timeoutMs);
        work.then(
            (value) => {
                clearTimeout(timer);
                resolve(value);
            },
            (error: unknown) => {
                clearTimeout(timer);
                reject(error);
            },
        );
    });
}

function truncateUtf8(text: string, maxBytes: number): string {
    if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
    if (maxBytes <= 0) return '';

    const suffix = '…';
    const budget = maxBytes - Buffer.byteLength(suffix, 'utf8');
    if (budget <= 0) return suffix.slice(0, maxBytes);

    let bytes = 0;
    let end = 0;
    for (const char of text) {
        const size = Buffer.byteLength(char, 'utf8');
        if (bytes + size > budget) break;
        bytes += size;
        end += char.length;
    }
    return `${text.slice(0, end)}${suffix}`;
}
