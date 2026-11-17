import { Inject, Injectable, Logger, forwardRef } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { EnvService } from '@/config/env/env.module';
import { AgentHostClient } from '@/core/agent-runtime/ahp/ahp-client';
import { AgentSessionService } from '@/core/agent-runtime/services/agent-session.service';
import { WORKER_RUNTIME, type WorkerRuntime } from '@/core/agent-runtime/worker/worker-runtime.interface';
import { redactSecrets, sanitizeError } from '@/core/agent-runtime/utils/redaction';
import { AgentJobsRepository, type AgentJob } from '../repositories/agent-jobs.repository';
import { AgentRepositoryConfigsRepository } from '../repositories/agent-repository-configs.repository';
import { AgentCheckpointsService } from './agent-checkpoints.service';
import { AgentJobEventsService } from './agent-job-events.service';
import { AgentJobsService } from './agent-jobs.service';
import { AgentPublicationService } from './agent-publication.service';
import { AgentSpawnService } from './agent-spawn.service';
import { McpService } from '@/modules/mcp/services/mcp.service';
import { AgentWorkspaceService, type RangeChange } from './agent-workspace.service';
import { FollowUpService } from './follow-up.service';
import { stripSpawnBlocks } from '../utils/spawn-requests';
import { REVIEW_CHECK_NAME } from '../utils/review-findings';
import { buildAgentPrompt } from './agent-prompt.service';
import { CodeGateways, WorkGateways } from './repository-gateway';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { applySnapshot, restrictionsOf } from '../policy/policy';
import { applyToolRules, narrowTools, presetTools, toolPresetOf } from '../utils/tool-presets';
import { effortSettingOf, planEffort } from '../utils/task-effort';
import { renderSharedContext } from '../utils/shared-context';
import { SharedMemoryService } from './shared-memory.service';
import { PromptSectionsService } from '@/modules/prompt-preview/prompt-sections.service';
import { readRepositoryInstructions } from '@/modules/prompt-preview/repository-instructions';
import { disabledSections, estimateTokens, SECTION_LABEL, TOTAL_TOKEN_WARN } from '@/modules/prompt-preview/prompt-preview.logic';
import { ActivityService } from './activity.service';
import { AgentSideEffectsService } from './agent-side-effects.service';
import { applyOverrides, autonomyOf, subjectOf, type AutonomyMode, type SettingsOverrides } from '../utils/scoped-settings';
import { ScopedSettingsService } from './scoped-settings.service';
import { parseExtraHosts } from '@/core/agent-runtime/worker/extra-hosts';
import { preflightImage } from '@/core/agent-runtime/worker/image';
import { selectCanaryImage } from '@/core/agent-runtime/worker/image-canary';
import { ProjectAccessService } from './project-access.service';
import { PlatformLinksService } from './platform-links.service';
import { mergeGrants, parseAccessRequests, stripAccessBlocks } from '../utils/access-requests';
import { parseContextRequests, stripContextBlocks } from '../utils/context-requests';
import { ContextRequestsService } from './context-requests.service';
import { CapabilitiesService } from './capabilities.service';
import { PlatformMcpService, describeToolbox } from '@/modules/extensions/platform-mcp.service';
import { PromptContextService } from '@/modules/extensions/prompt-context.service';
import { SettingsService } from '@/modules/settings/settings.service';
import { CostsService } from '@/modules/costs/costs.service';
import { HarnessExecutorService } from '@/modules/harness-executor/harness-executor.service';
import type { HarnessModelCapability } from '@/modules/harness-executor/harness-executor.types';
import {
    applyHarnessSubagents,
    harnessEnvOverrides,
    harnessPolicyEnv,
    renderHarnessKnowledge,
    selectHarnessMcp,
    selectHarnessSkills,
} from '@/modules/harness-executor/harness-executor.env';
import { KnowledgeService } from '@/modules/knowledge/knowledge.service';
import type { HarnessResolvedCapabilities } from '@agent-platform/api-contracts';
import { SkillsService } from '@/modules/skills/skills.service';
import { EvalsService } from '@/modules/evals/evals.service';
import { NATIVE_TOOLS } from '@agent-platform/plugin-sdk';
import { NO_GRANTS, parseCapabilityRequests, stripCapabilityBlocks } from '../utils/capability-requests';
import { EnvironmentsService } from './environments.service';
import { renderEnvironments, toolEnvironments } from '../utils/environments';
import { READ_ONLY_ROLES, type AgentRole } from '../utils/roles';
import { parseReviewTarget, reviewRequestOf, storedBody, targetInstruction } from '../utils/review-target';
import { autoRetryDelayMs, isTransientProviderFailure } from '../utils/transient-failure';
import { renderProjectSkills } from '../utils/project-skills';
import { normalizeDryRun, normalizeSelfCritique, runtimeFeatureEnv } from '../telemetry/runtime-features';
import { runtimeLimitEnv } from '../telemetry/runtime-limits';

/** How many runs a job may have before link-approved access stops re-running it on its own. */
const MAX_AUTO_ATTEMPTS = 4;

/** Where the worker writes its own durable snapshots, and how often the controller looks at the pause flag. */
const CHECKPOINT_DIR = '/tmp/agent-checkpoints';
const PAUSE_POLL_MS = 3000;

/** The second AHP channel of a run: control commands one way, the agent's checkpoints the other. */
const controlChannelOf = (jobId: string) => `ahp-control:/${jobId}`;

interface ControlCapabilities {
    checkpoints: boolean;
    pause: boolean;
}

/**
 * A worker's control channel. It is deliberately separate from the session: the session belongs to one turn, while pause
 * and checkpoints outlive a turn, and a host that does not know them simply never advertises them.
 */
class WorkerControlChannel {
    readonly channel: string;
    capabilities: ControlCapabilities = { checkpoints: false, pause: false };
    private client?: AgentHostClient;
    private closed = false;

    constructor(
        private readonly options: {
            jobId: string;
            hostUrl: string;
            token: string;
            protocolVersions: string[];
            onCheckpoint: (payload: unknown) => Promise<void> | void;
            onControlState: (paused: boolean) => void;
            logger: (line: string) => void;
        },
    ) {
        this.channel = controlChannelOf(options.jobId);
    }

    /** Best effort: an unreachable or old host costs the run nothing. */
    async open(): Promise<boolean> {
        const client = new AgentHostClient({
            url: this.options.hostUrl,
            token: this.options.token,
            clientId: `agent-platform-control-${this.options.jobId}`,
            protocolVersions: this.options.protocolVersions,
            reconnect: { enabled: true, maxAttempts: 2, baseDelayMs: 500 },
            logger: this.options.logger,
        });
        client.onAction((envelope) => {
            if (envelope.channel !== this.channel) return;
            if (envelope.action.type === 'checkpoint') {
                void Promise.resolve(this.options.onCheckpoint(envelope.action.checkpoint)).catch(() => undefined);
            } else if (envelope.action.type === 'control/state') {
                this.options.onControlState(envelope.action.paused === true);
            }
        });
        // A just-started host needs a moment; anything else is a fact about this image, not an error worth failing for.
        for (const delay of [250, 500, 1000, 2000, 4000]) {
            try {
                const init = (await client.connect()) as unknown as { capabilities?: Partial<ControlCapabilities> };
                const advertised = init.capabilities ?? {};
                this.capabilities = { checkpoints: advertised.checkpoints === true, pause: advertised.pause === true };
                await client.subscribe(this.channel);
                this.client = client;
                return true;
            } catch (error) {
                this.options.logger(`control channel not available yet: ${sanitizeError(error)}`);
                await new Promise((resolve) => setTimeout(resolve, delay));
                if (this.closed) break;
            }
        }
        client.close();
        return false;
    }

    apply(paused: boolean): void {
        if (!this.client || !this.capabilities.pause) return;
        this.client.dispatchAction(this.channel, { type: 'chat/control', command: paused ? 'pause' : 'resume' });
    }

    close(): void {
        this.closed = true;
        this.client?.close();
        this.client = undefined;
    }
}

/** Runs the full provision -> session -> validate -> publish -> cleanup pipeline. */
@Injectable()
export class AgentWorkerService {
    private readonly logger = new Logger(AgentWorkerService.name);

    constructor(
        private readonly env: EnvService,
        private readonly jobsRepository: AgentJobsRepository,
        private readonly configsRepository: AgentRepositoryConfigsRepository,
        private readonly jobs: AgentJobsService,
        private readonly events: AgentJobEventsService,
        private readonly checkpoints: AgentCheckpointsService,
        private readonly sessions: AgentSessionService,
        private readonly publication: AgentPublicationService,
        private readonly workspace: AgentWorkspaceService,
        private readonly spawner: AgentSpawnService,
        private readonly work: WorkGateways,
        private readonly code: CodeGateways,
        private readonly followUp: FollowUpService,
        @Inject(WORKER_RUNTIME) private readonly runtime: WorkerRuntime,
        private readonly registry: PluginRegistry,
        private readonly mcp: McpService,
        private readonly environments: EnvironmentsService,
        private readonly scoped: ScopedSettingsService,
        private readonly contextRequests: ContextRequestsService,
        private readonly access: ProjectAccessService,
        private readonly links: PlatformLinksService,
        private readonly memory: SharedMemoryService,
        private readonly promptSections: PromptSectionsService,
        private readonly activity: ActivityService,
        private readonly sideEffects: AgentSideEffectsService,
        private readonly capabilities: CapabilitiesService,
        private readonly platformMcp: PlatformMcpService,
        private readonly promptContext: PromptContextService,
        private readonly settings: SettingsService,
        private readonly costs: CostsService,
        private readonly harnessExecutor: HarnessExecutorService,
        private readonly skills: SkillsService,
        private readonly knowledge: KnowledgeService,
        @Inject(forwardRef(() => EvalsService)) private readonly evals: EvalsService,
    ) {}

    /** Optional loop tuning an operator set on the API: only valid values are passed on (AGENT_CONTEXT_BUDGET_TOKENS, AGENT_SELF_CHECK). */
    private loopTuningEnv(): Record<string, string> {
        const out: Record<string, string> = {};
        const budget = Number.parseInt(process.env.AGENT_CONTEXT_BUDGET_TOKENS ?? '', 10);
        if (Number.isFinite(budget) && budget >= 2000) out.AGENT_CONTEXT_BUDGET_TOKENS = String(Math.min(2_000_000, budget));
        if (process.env.AGENT_SELF_CHECK === '0') out.AGENT_SELF_CHECK = '0';
        return out;
    }

    /**
     * The conversation to continue from, when a person picked a checkpoint. The check is repeated here because the base
     * revision can move between the request and the run; a refusal is a warning on the job, and the run starts clean.
     */
    private async resumePayload(job: AgentJob): Promise<string | null> {
        const ref = job.policySnapshot?.resumeFromCheckpoint as { jobId?: unknown; checkpointId?: unknown } | undefined;
        if (!ref || typeof ref.jobId !== 'string' || typeof ref.checkpointId !== 'string') return null;
        try {
            const { envelope } = await this.checkpoints.forResume(ref.jobId, ref.checkpointId, job);
            return JSON.stringify(envelope);
        } catch (error) {
            await this.events.record(job.id, 'agent.resume_refused', {
                level: 'warn',
                message: `Not resuming from the checkpoint: ${sanitizeError(error)} The run starts from the task.`,
            });
            return null;
        }
    }

    /** Operator-defined env vars forwarded to workers (model-access credentials only). */
    private passthroughEnv(): Record<string, string> {
        const names = this.env
            .get('AGENT_WORKER_ENV_ALLOWLIST')
            .split(',')
            .map((name) => name.trim())
            .filter((name) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name));
        const out: Record<string, string> = {};
        for (const name of names) {
            const value = process.env[name];
            if (value) out[name] = value;
        }
        return out;
    }

    /** The ticket, and the configuration for it once the scoped settings (project, repository, board, epic) are layered on. */
    private async loadContext<T extends Parameters<typeof applyOverrides>[0]>(
        job: AgentJob,
        jobScope: string,
        base: T,
    ): Promise<{ issue: Awaited<ReturnType<ReturnType<WorkGateways['for']>['getIssue']>>; config: T; overrides: SettingsOverrides; applied: { id: string; name: string; dimension: string }[] }> {
        let issue: Awaited<ReturnType<ReturnType<WorkGateways['for']>['getIssue']>> = null;
        try {
            // A release or a list of commits has no ticket to read.
            if (job.issueNumber > 0) issue = await this.work.for(job.sourcePlugin).getIssue(jobScope, job.issueNumber, (base as { useInstallationId?: number | null } | null)?.useInstallationId ?? undefined, job.targetType === 'pull_request' ? 'pull_request' : 'issue');
        } catch {
            // Without the ticket the job still runs, on the repository's own settings.
        }
        // What the item belongs to, by dimension: what the platform reports, plus the older plain fields every platform fills.
        const context: Record<string, string[]> = { ...(issue?.context ?? {}) };
        const add = (dimension: string, values: ReadonlyArray<string | null | undefined> | undefined) => {
            const list = (values ?? []).filter((value): value is string => Boolean(value));
            if (list.length) context[dimension] = [...new Set([...(context[dimension] ?? []), ...list])];
        };
        add('board', issue?.boards);
        add('epic', [issue?.epic]);
        add('label', issue?.labels);
        const resolved = await this.scoped.resolve(subjectOf({ sourcePlugin: job.sourcePlugin, codePlugin: job.codePlugin, project: jobScope, repository: job.repositoryFullName, context }));
        return { issue, config: applyOverrides(base, resolved.overrides) as T, overrides: resolved.overrides, applied: resolved.applied };
    }

    async run(job: AgentJob): Promise<void> {
        // The job runs under the policy that allowed it (project overlays included), not the repository's current one.
        const jobScope = job.sourceScope ?? job.repositoryFullName;
        const baseConfig = applySnapshot(await this.configsRepository.findByScope(job.sourcePlugin, jobScope), job.policySnapshot);
        // What the ticket belongs to (its epic, its boards) decides which scoped settings apply, so it is read before anything uses the settings.
        const context = await this.loadContext(job, jobScope, baseConfig);
        const config = context.config;
        // A one-off choice made when the job was retried wins over the scopes, which win over the project.
        const forced = job.policySnapshot?.autonomy;
        const autonomy: AutonomyMode = forced === 'autonomous' || forced === 'interactive' ? forced : (context.overrides.autonomy ?? autonomyOf(baseConfig));
        const autonomous = autonomy === 'autonomous';
        // What the rest of the platform knows that this ticket does not say. Best effort: it never stops a run from starting.
        const toggles = await this.promptSections.forJob(job).catch(() => ({ memory: true, knowledge: true, environments: true, extensions: true }));
        const memory = toggles.memory
            ? await this.memory.retrieveRanked(job, [job.issueTitle, context.issue?.body, job.triggerRequest].filter(Boolean).join('\n'), { limit: 8 }).catch(() => ({ rows: [], omitted: 0, note: '' }))
            : { rows: [], omitted: 0, note: '' };
        // What was actually offered to the run, bounded, so the job page can show it and link back to the memory.
        if (memory.rows.length) {
            await this.events.record(job.id, 'agent.memory_context', {
                message: `${memory.rows.length} memor${memory.rows.length === 1 ? 'y' : 'ies'} in the prompt: ${memory.rows.map((row) => row.title).join('; ')}`,
                payload: {
                    scopes: this.memory.scopesFor(job),
                    omitted: memory.omitted,
                    memories: memory.rows.slice(0, 8).map((row) => ({ id: row.id, title: row.title, kind: row.kind, scope: row.scope, pinned: row.pinned })),
                },
            });
        }
        const others = await this.activity.othersFor(job).catch(() => []);
        const heard = await this.activity.messagesFor(job, new Date(Date.now() - 6 * 3_600_000)).catch(() => []);
        const shared = [
            renderSharedContext({ memories: memory.rows.map((row) => ({ kind: row.kind, title: row.title, body: row.body, scope: row.scope, pinned: row.pinned })), others, messages: heard }),
            memory.note,
        ]
            .filter(Boolean)
            .join('\n');
        const sharing = { comments: true, memory: toggles.memory, coordination: true };
        // How much care this task deserves: a pinned level, or an assessment of the ticket. It decides the advisor and verifier
        // phases, the generation temperature and the step budget (planEffort, once the harness cap is known).
        const effortSignals = {
            title: job.issueTitle ?? context.issue?.title,
            body: context.issue?.body,
            request: job.triggerRequest,
            labels: context.issue?.labels,
            role: job.role,
            writeRepositories: 1 + (await this.access.grantsFor(job, config ?? null).catch(() => [])).filter((grant) => grant.access === 'write').length,
            underEpic: Boolean(context.issue?.epic ?? context.issue?.parent),
            relatedActive: others.filter((other) => other.sameRepository).length,
        };
        // The installation hint belongs to the platform the config was made for: pass it only to that platform's code.
        const codeHint = job.codePlugin === job.sourcePlugin ? config?.useInstallationId : undefined;
        // A Studio harness may route this run to another provider/model. Read just that field before the plugin is chosen;
        // the full profile below reports a broken document.
        let harnessModel: HarnessModelCapability | null = null;
        if (config?.harnessDocument) {
            for (const scope of [`${job.sourcePlugin}:${jobScope}`, 'global']) {
                try {
                    harnessModel = await this.harnessExecutor.readModel({
                        scope,
                        key: config.harnessDocument,
                        ...(config.harnessDocumentVersion ? { version: config.harnessDocumentVersion } : {}),
                    });
                    break;
                } catch {
                    // Ignored here: the profile pass reports the reason and falls back to the job's own provider.
                }
            }
        }
        const provider = harnessModel?.provider ?? job.agentProvider ?? config?.agentProvider ?? this.env.get('AGENT_PROVIDER');
        const network = config?.networkName ?? this.env.get('AGENT_WORKER_NETWORK');
        const hostPort = this.env.get('AGENT_HOST_PORT');
        const containerName = `agent-platform-${job.id.replace(/-/g, '').slice(0, 12)}`;
        // Unique per-worker credential; never logged or persisted in plain text.
        const hostToken = this.env.get('AGENT_HOST_TOKEN') || randomBytes(32).toString('hex');
        const hostUrl = `ws://${containerName}:${hostPort}`;
        const protocolVersions = this.env
            .get('AGENT_AHP_PROTOCOL_VERSIONS')
            .split(',')
            .map((value) => value.trim())
            .filter(Boolean);

        // Control outlives no single turn: declared here so the cleanup below always releases it.
        let control: WorkerControlChannel | null = null;
        let pausePoll: ReturnType<typeof setInterval> | null = null;
        let paused = job.paused === true;

        try {
            // The provider plugin says which runtime drives the job and how to reach the model.
            const providerId = this.registry.resolveProviderId(provider);
            let launch;
            try {
                const entry = await this.registry.agentProvider(providerId);
                launch = await entry.plugin.prepare(entry.ctx, { jobId: job.id, repositoryFullName: job.repositoryFullName, model: harnessModel?.model ?? job.agentModel });
            } catch (error) {
                await this.fail(job.id, 'provider_unavailable', `AI provider "${provider}": ${sanitizeError(error)}`);
                return;
            }
            const baseImage =
                config?.agentImage ?? (launch.runtime === 'native-agent' ? this.env.get('AGENT_WORKER_IMAGE_NATIVE') : this.env.get('AGENT_WORKER_IMAGE'));
            // A project may roll a new tag to a share of jobs, decided by job id (a retry keeps its image).
            const canary = selectCanaryImage(
                job.id,
                baseImage,
                await this.settings.getValue<string>('worker.imageCanary', `${job.sourcePlugin}:${jobScope}`).catch(() => ''),
            );
            let image = baseImage;
            let canaryReady = false;
            if (canary) {
                const check = await preflightImage(this.runtime, canary.image);
                if (check.ok) {
                    image = canary.image;
                    canaryReady = true;
                    await this.events.record(job.id, 'agent.worker_image', {
                        message: `Canary worker image ${canary.image} (bucket ${canary.bucket} < ${canary.percent}%)`,
                        payload: { image: canary.image, tag: canary.tag, percent: canary.percent, bucket: canary.bucket },
                    });
                } else {
                    // A canary that is not built here never runs a job: the project keeps its normal image, and the fallback is on the job.
                    await this.events.record(job.id, 'agent.worker_image_fallback', {
                        level: 'warn',
                        message: `Canary worker image ${canary.image} is not available; running ${baseImage} instead. ${check.message}`,
                        payload: { canary: canary.image, image: baseImage },
                    });
                }
            }
            // Never start a container for an image this engine does not have: fail the job with the build hint instead.
            const preflight = canaryReady ? { ok: true as const } : await preflightImage(this.runtime, image);
            if (!preflight.ok) {
                await this.fail(job.id, 'worker_image_missing', preflight.message);
                return;
            }

            // The harness is the system prompt; MCP servers add tools. Both only apply to the platform's own runtime.
            const native = launch.runtime === 'native-agent';
            let harnessPrompt = '';
            let harnessMaxSteps: number | null = null;
            let harnessMaxTokens: number | null = null;
            let harnessMaxMinutes: number | null = null;
            let harnessCapabilities: HarnessResolvedCapabilities | null = null;
            // How the run's tools are named and which it gets: the harness decides, the role can only narrow it.
            const toolEnv: Record<string, string> = {};
            // A review or a triage looks and reports: it is never given tools that change files, whatever the prompt says.
            if (READ_ONLY_ROLES.includes(job.role as AgentRole)) toolEnv.AGENT_READ_ONLY = '1';
            if (native) {
                try {
                    const harness = await this.registry.agentHarness(config?.harness);
                    if (harness) {
                        const harnessInput = {
                            jobId: job.id,
                            repositoryFullName: job.repositoryFullName,
                            codePlugin: job.codePlugin,
                            sourcePlugin: job.sourcePlugin,
                            sourceScope: job.sourceScope,
                            targetType: job.targetType as 'issue' | 'pull_request',
                            role: job.role,
                            provider: providerId,
                            model: launch.model ?? null,
                            projectInstructions: config?.instructions,
                            repositories: (await this.access.grantsFor(job, config ?? null)).map((grant) => ({ repository: grant.repository, access: grant.access })),
                        };
                        const prompt = await harness.plugin.systemPrompt(harness.ctx, harnessInput);
                        harnessPrompt = prompt.trim().slice(0, 20_000);
                        const profile = await harness.plugin.profile?.(harness.ctx, harnessInput);
                        if (profile?.toolStyle && profile.toolStyle !== 'native') toolEnv.AGENT_TOOL_STYLE = profile.toolStyle;
                        if (profile?.reflection) toolEnv.AGENT_REFLECTION = profile.reflection;
                        if (profile?.tools?.length) toolEnv.AGENT_TOOLS = profile.tools.filter((name) => /^[a-z][a-z0-9_]*$/.test(name)).join(',');
                    }
                } catch (error) {
                    // Visible on the job: the agent then runs under the worker's own prompt, which people should know.
                    this.logger.warn(`Could not build the harness prompt: ${sanitizeError(error)}`);
                    await this.events.record(job.id, 'agent.harness_failed', { level: 'warn', message: `The harness failed (${sanitizeError(error)}); the agent runs under its built-in prompt` });
                }
            }
            // A Studio harness document wins over the plugin/default prompt. Project scope first, then global.
            if (native && config?.harnessDocument) {
                try {
                    let profile = null;
                    for (const scope of [`${job.sourcePlugin}:${jobScope}`, 'global']) {
                        try {
                            profile = await this.harnessExecutor.buildProfile({
                                document: { scope, key: config.harnessDocument, ...(config.harnessDocumentVersion ? { version: config.harnessDocumentVersion } : {}) },
                                jobId: job.id,
                                canary: {},
                                variables: {
                                    repository: job.repositoryFullName,
                                    issue: `${job.sourceScope ?? job.repositoryFullName}#${job.issueNumber}`,
                                    title: job.issueTitle ?? '',
                                    role: job.role,
                                    task: job.prompt ?? '',
                                },
                                runtime: {
                                    name: launch.runtime,
                                    version: '1.0.0',
                                    features: ['git', 'shell', 'mcp', 'browser', ...(READ_ONLY_ROLES.includes(job.role as AgentRole) ? [] : ['write'])],
                                    tools: [...NATIVE_TOOLS],
                                    providers: [providerId],
                                },
                            });
                            break;
                        } catch (error) {
                            const notFound = error instanceof Error && /No harness document|not found/i.test(error.message);
                            if (!notFound) throw error;
                        }
                    }
                    if (!profile) throw new Error(`Harness document “${config.harnessDocument}” was not found in this project or globally`);
                    if (profile.refusal) {
                        const reason = profile.refusal.reasons.join('; ') || 'the harness cannot run here';
                        await this.events.record(job.id, 'agent.harness_refused', { level: 'error', message: `Harness “${config.harnessDocument}” refused: ${reason}` });
                        throw new Error(`Harness refused: ${reason}`);
                    }
                    harnessPrompt = profile.systemPrompt.slice(0, 20_000);
                    harnessCapabilities = profile.capabilities;
                    Object.assign(toolEnv, harnessEnvOverrides(profile.capabilities));
    const hooksAllowed = (this.env.get as (key: string) => string | undefined)('AGENT_HARNESS_HOOKS_ALLOW') === '1';
                    Object.assign(toolEnv, harnessPolicyEnv(profile, { hooksAllowed }));
                    if (profile.canary?.fallbackReason) {
                        await this.events.record(job.id, 'agent.harness_canary_fallback', {
                            level: 'warn',
                            message: `Canary harness fell back to the control document: ${profile.canary.fallbackReason}`,
                            payload: { lane: profile.canary.lane, bucket: profile.canary.bucket, percentage: profile.canary.percentage },
                        });
                    }
                    const allowed = profile.toolAllowlist.filter((name) => /^[a-z][a-z0-9_]*$/.test(name));
                    if (allowed.length) toolEnv.AGENT_TOOLS = allowed.join(',');
                    if (profile.budgets.maxSteps) harnessMaxSteps = profile.budgets.maxSteps;
                    if (profile.budgets.maxTokens) harnessMaxTokens = profile.budgets.maxTokens;
                    if (profile.budgets.maxMinutes) harnessMaxMinutes = profile.budgets.maxMinutes;
                    const contract = this.harnessExecutor.buildCompletionContract(profile);
                    const checks = contract.checks.map((check) => `- ${check.kind}: ${check.value}`).join('\n');
                    if (checks) harnessPrompt += `\n\n## Completion contract\n${checks}`;
                    await this.events.record(job.id, 'agent.harness', {
                        message: `Studio harness “${config.harnessDocument}” v${profile.document.version}${profile.ab ? ` (variant ${profile.variant})` : ''}${profile.canary ? ` (${profile.canary.lane} lane)` : ''}`,
                        payload: { document: profile.document, variant: profile.variant, canary: profile.canary, warnings: profile.warnings },
                    });
                } catch (error) {
                    this.logger.warn(`Could not compile the Studio harness: ${sanitizeError(error)}`);
                    await this.events.record(job.id, 'agent.harness_refused', { level: 'error', message: sanitizeError(error) });
                    throw error;
                }
            }
            // The harness may disable sub-agents or lower the repository's cap; it never raises it.
            const spawnConfig = config ? applyHarnessSubagents(config, harnessCapabilities?.subagents ?? null) : null;
            // What a person or a rule granted this job (more web, steps, time, credentials, tools, a bigger worker).
            const granted = await this.capabilities.effective(job).catch(() => NO_GRANTS);
            // What the project's policy now narrows on top of the harness and the settings (tools, web, capabilities).
            const restrictions = restrictionsOf(job.policySnapshot);
            await this.capabilities.noteExpired(job).catch(() => undefined);
            const grantedTools = granted.tools.filter((name) => !restrictions.blockedTools.includes(name));
            const refusedTools = granted.tools.filter((name) => restrictions.blockedTools.includes(name));
            if (refusedTools.length) {
                await this.events.record(job.id, 'agent.tool_refused', {
                    level: 'warn',
                    message: `Not using ${refusedTools.join(', ')}: the project's tool policy blocks ${refusedTools.length === 1 ? 'it' : 'them'}`,
                    payload: { tools: refusedTools },
                });
            }
            // The web: off unless the operator turned it on, or a person granted hosts to this job.
            // Web, explore and search come from the central settings store (project overrides, then global, then the environment default).
            const projectKey = `${job.sourcePlugin}:${jobScope}`;
            // The full effort decision, now that the harness step cap is known: tier, phases, temperature and step budget.
            const effortPlan = planEffort(effortSettingOf(config), effortSignals, { maxSteps: (harnessMaxSteps ?? config?.maxSteps ?? 200) + granted.steps });
            // Studio skills the team registered for this project: prompt context, so the agent starts with the playbooks.
            if (native) {
                const resolution = await this.skills.resolve(projectKey).catch((error) => {
                    this.logger.warn(`Could not resolve project skills: ${sanitizeError(error)}`);
                    return null;
                });
                const usable = (resolution?.skills ?? []).filter((skill) => skill.surfaces.includes('job'));
                const selected = selectHarnessSkills(harnessCapabilities?.skills ?? [], usable);
                const skillsPrompt = renderProjectSkills(selected.skills);
                if (skillsPrompt) harnessPrompt = `${harnessPrompt}${harnessPrompt ? '\n\n' : ''}${skillsPrompt}`;
                if (selected.skills.length) {
                    await this.events.record(job.id, 'agent.skills', { message: `${selected.skills.length} project skill${selected.skills.length === 1 ? '' : 's'} in the prompt: ${selected.skills.map((skill) => skill.key).join(', ')}` });
                }
                const skillProblems = [
                    ...(resolution?.conflicts.map((conflict) => conflict.message) ?? []),
                    ...(resolution?.missing.map((key) => `missing ${key}`) ?? []),
                    ...selected.missing.map((key) => `harness names missing skill ${key}`),
                ];
                if (skillProblems.length) {
                    await this.events.record(job.id, 'agent.skills_warning', {
                        level: 'warn',
                        message: `Skills not fully resolved: ${skillProblems.join('; ')}`,
                    });
                }
                // The harness may ask for knowledge excerpts: a bounded search over the sources the job can see.
                if (harnessCapabilities?.knowledge && toggles.knowledge) {
                    const wanted = harnessCapabilities.knowledge;
                    const query = (wanted.query || [job.issueTitle, context.issue?.title, job.prompt, job.triggerRequest].filter(Boolean).join('\n')).slice(0, 2_000);
                    const scopes = this.knowledge.scopesFor(job);
                    const sources = await Promise.all(wanted.sources.map((ref) => this.knowledge.findVisibleSource(scopes, ref).catch(() => null)));
                    const missingSources = wanted.sources.filter((_, index) => !sources[index]);
                    const sourceIds = sources.flatMap((source) => (source ? [source.id] : []));
                    // Named sources that all resolved to nothing must not fall back to searching every source.
                    const searchable = Boolean(query) && (wanted.sources.length === 0 || sourceIds.length > 0);
                    const hits = searchable
                        ? await this.knowledge.search({ scopes, query, limit: 8, ...(wanted.sources.length ? { sourceIds } : {}) }).catch(() => [])
                        : [];
                    const knowledgePrompt = renderHarnessKnowledge(hits, wanted.maxChars);
                    if (knowledgePrompt) harnessPrompt = `${harnessPrompt}${harnessPrompt ? '\n\n' : ''}${knowledgePrompt}`;
                    await this.events.record(job.id, 'agent.knowledge', {
                        message: hits.length
                            ? `${hits.length} knowledge excerpt${hits.length === 1 ? '' : 's'} in the prompt${missingSources.length ? `; missing sources: ${missingSources.join(', ')}` : ''}`
                            : `No knowledge excerpt matched${missingSources.length ? ` (missing sources: ${missingSources.join(', ')})` : ''}`,
                        level: missingSources.length ? 'warn' : 'info',
                        payload: { sources: wanted.sources, missingSources, hits: hits.length, maxChars: wanted.maxChars },
                    });
                    // Which pages the excerpt came from, bounded: the job page links back to them.
                    if (hits.length) {
                        await this.events.record(job.id, 'agent.knowledge_context', {
                            message: `Knowledge pages used: ${[...new Set(hits.map((hit) => hit.title))].slice(0, 8).join('; ')}`,
                            payload: {
                                pages: hits.slice(0, 8).map((hit) => ({ uri: hit.uri, title: hit.title, url: hit.url ?? null, sourceId: hit.sourceId, sourceName: hit.sourceName })),
                            },
                        });
                    }
                }
            }
            const configuredHosts = ((await this.settings.getValue<string[]>('web.hosts', projectKey).catch(() => [])) ?? []).map((host) => host.trim()).filter(Boolean);
            const searchUrl = (await this.settings.getValue<string>('web.searchUrl').catch(() => '')) || '';
            let webMode: 'off' | 'allowlist' | 'public' = ((await this.settings.getValue<string>('web.mode', projectKey).catch(() => 'off')) as 'off' | 'allowlist' | 'public') ?? 'off';
            let webHosts = configuredHosts;
            if (granted.hosts.length && webMode !== 'public') {
                webHosts = [...new Set([...(webMode === 'allowlist' ? configuredHosts : []), ...granted.hosts])];
                webMode = 'allowlist';
            }
            // A board's host allow-list narrows what the settings and grants allow. It never turns the web on by itself.
            if (restrictions.allowedWebHosts.length && webMode !== 'off') {
                const limit = new Set(restrictions.allowedWebHosts);
                webHosts = webHosts.length ? webHosts.filter((host) => limit.has(host.toLowerCase())) : [...restrictions.allowedWebHosts];
                webMode = 'allowlist';
            }
            if (native) {
                toolEnv.AGENT_WEB_MODE = webMode;
                if (webMode === 'allowlist' && webHosts.length) toolEnv.AGENT_WEB_HOSTS = webHosts.join(',');
                if (webMode !== 'off' && searchUrl) toolEnv.AGENT_SEARCH_URL = searchUrl;
                if ((await this.settings.getValue<boolean>('agents.explore', projectKey).catch(() => true)) === false) toolEnv.AGENT_EXPLORE = '0';
                // Opt-in runtime passes. A project setting wins over the deployment env; both default to off.
                const selfCritiqueSetting = await this.settings.getValue<string>('agents.selfCritique', projectKey).catch(() => '');
                const dryRunSetting = await this.settings.getValue<string>('agents.dryRun', projectKey).catch(() => '');
                const runtimeFeatures = runtimeFeatureEnv({
                    selfCritique: selfCritiqueSetting || process.env.AGENT_SELF_CRITIQUE,
                    dryRun: dryRunSetting || process.env.AGENT_DRY_RUN,
                    effort: effortPlan,
                });
                Object.assign(toolEnv, runtimeFeatures);
                // Guard settings (tool budgets, retrieval, edit snapshots, model fallback, help limit) are the deployment's
                // own environment: forwarded as-is, never invented here.
                Object.assign(toolEnv, runtimeLimitEnv(process.env));
                await this.events.record(job.id, 'agent.runtime_features', {
                    message: `Runtime features: self-critique ${normalizeSelfCritique(runtimeFeatures.AGENT_SELF_CRITIQUE)}, dry run ${normalizeDryRun(runtimeFeatures.AGENT_DRY_RUN)}; ${effortPlan.tier} effort, ${effortPlan.stepBudget} steps, temperature ${effortPlan.temperature}`,
                    payload: {
                        selfCritique: normalizeSelfCritique(runtimeFeatures.AGENT_SELF_CRITIQUE),
                        dryRun: normalizeDryRun(runtimeFeatures.AGENT_DRY_RUN),
                        effort: { tier: effortPlan.tier, phases: effortPlan.phases, temperature: effortPlan.temperature, stepBudget: effortPlan.stepBudget, reasons: effortPlan.reasons.slice(0, 8) },
                    },
                });
                toolEnv.AGENT_CAPABILITY_REQUESTS = '1';
                // Credentials the job was given: only names an operator made requestable, read from the controller's own environment.
                for (const name of granted.secrets) {
                    const value = await this.capabilities.secretValue(name);
                    if (value) toolEnv[name] = value;
                }
                if (granted.secrets.length) toolEnv.AGENT_GRANTED_SECRETS = granted.secrets.join(',');
            }
            // The project's toolbox preset narrows what the harness asked for (the stricter side wins); it applies to every provider that reads these variables.
            const preset = presetTools(toolPresetOf(config));
            if (preset.readOnly) toolEnv.AGENT_READ_ONLY = '1';
            const allowedTools = narrowTools(toolEnv.AGENT_TOOLS ? toolEnv.AGENT_TOOLS.split(',') : null, preset.tools);
            // The project's own allow/deny lists come last: they can only narrow what the harness and the preset left.
            const ruledTools = applyToolRules(allowedTools, { allowed: restrictions.allowedTools, blocked: restrictions.blockedTools }, NATIVE_TOOLS);
            if (ruledTools) toolEnv.AGENT_TOOLS = ruledTools.join(',');
            // A test run may reach the environments the team registered (and only those); the worker enforces it again per request.
            const reviewTarget = parseReviewTarget(job.target);
            const reviewOptions = reviewRequestOf(job.target);
            const testing = job.role === 'qa_tester';
            let testEnvironments: Awaited<ReturnType<EnvironmentsService['forJob']>> = [];
            if (testing) {
                testEnvironments = await this.environments.forJob(job).catch(() => []);
                if (reviewOptions.environment) {
                    const chosen = testEnvironments.filter((row) => row.name === reviewOptions.environment);
                    // A name that matches nothing is not silently ignored: the agent is told, and may still use what is registered.
                    if (chosen.length) testEnvironments = chosen;
                }
                const allowed = toolEnvironments(testEnvironments);
                if (native) toolEnv[allowed.length ? 'AGENT_TEST_ENVS' : 'AGENT_TESTING'] = allowed.length ? JSON.stringify(allowed) : '1';
            }
            // Global servers, minus the ones this project switched off; the project may also name headers a server needs.
            const projectMcp = config?.mcpServers ?? {};
            const hasProjectMcp = Object.keys(projectMcp).length > 0;
            const headersOf = (name: string) => {
                const headers = projectMcp[name]?.headers ?? {};
                return Object.fromEntries(Object.entries(headers).filter(([key, value]) => /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(key) && !/[\r\n]/.test(value)));
            };
            const availableMcp = native
                ? [
                      { ...this.platformMcp.serverFor(job) },
                      ...(await this.mcp.enabledForWorkers().catch(() => [])),
                      ...(await this.mcp.namedForWorkers(grantedTools).catch(() => [])),
                  ]
                      .filter((server, index, all) => all.findIndex((other) => other.name === server.name) === index)
                      // The platform's own server is not a project tool; every other name may be refused by the deny list.
                      .filter((server) => server.name === 'platform' || !restrictions.blockedTools.includes(server.name))
                      .filter((server) => server.name === 'platform' || !hasProjectMcp || projectMcp[server.name]?.enabled !== false && Object.hasOwn(projectMcp, server.name))
                      .map((server) => {
                          const headers = server.name === 'platform' ? null : headersOf(server.name);
                          return headers && Object.keys(headers).length ? { ...server, headers } : server;
                      })
                : [];
            // A harness that names servers gets only those (and the platform's own); the missing ones are on the job.
            const mcpSelection = selectHarnessMcp(harnessCapabilities?.mcp ?? [], availableMcp, ['platform']);
            const mcpServers = mcpSelection.servers;
            if (mcpSelection.missing.length) {
                await this.events.record(job.id, 'agent.mcp_warning', {
                    level: 'warn',
                    message: `The harness names MCP servers this run cannot use: ${mcpSelection.missing.join(', ')} (off, blocked or unknown)`,
                    payload: { missing: mcpSelection.missing },
                });
            }

            // Continuing from a checkpoint: the conversation comes back, never the files.
            const resume = native ? await this.resumePayload(job) : null;

            await this.jobs.transition(
                job.id,
                ['SCHEDULING'],
                'PROVISIONING',
                {
                    attempts: job.attempts + 1,
                    startedAt: new Date(),
                    lastHeartbeatAt: new Date(),
                    workerRuntime: this.runtime.name,
                    agentProvider: provider,
                    agentHostUrl: hostUrl,
                },
                { message: `Provisioning ${this.runtime.name} worker` },
            );

            // A review is visible while it runs: the check exists as in_progress, so the PR never looks untouched.
            if (job.role === 'code_reviewer' && job.targetType === 'pull_request' && job.baseSha) {
                await this.code
                    .for(job.codePlugin)
                    .review?.setCheck?.(
                        job.repositoryFullName,
                        { name: REVIEW_CHECK_NAME, commitSha: job.baseSha, status: 'in_progress', summary: 'The agent is reviewing this change.' },
                        codeHint ?? null,
                    )
                    .catch(() => null);
            }

            const handle = await this.runtime.createWorker({
                jobId: job.id,
                name: containerName,
                image,
                networkName: network ?? undefined,
                extraHosts: parseExtraHosts(this.env.get('AGENT_WORKER_EXTRA_HOSTS')),
                cpus: granted.cpus ? String(Math.max(Number(config?.workerCpus ?? 0) || 0, granted.cpus)) : config?.workerCpus,
                memoryMb: granted.memoryMb ? Math.max(config?.workerMemoryMb ?? 0, granted.memoryMb) : config?.workerMemoryMb,
                pidsLimit: config?.workerPidsLimit,
                env: {
                    ...this.passthroughEnv(),
                    ...launch.env,
                    AGENT_PROVIDER: launch.hostProvider,
                    AHP_PORT: String(hostPort),
                    AHP_TOKEN: hostToken,
                    ...(harnessPrompt ? { AGENT_SYSTEM_PROMPT: harnessPrompt } : {}),
                    ...toolEnv,
                    ...((config?.allowAccessRequests ?? true) ? { AGENT_ACCESS_REQUESTS: '1' } : {}),
                    AGENT_AUTONOMY: autonomy,
                    ...(effortPlan.phases.length ? { AGENT_PHASES: effortPlan.phases.join(',') } : {}),
                    AGENT_MAX_STEPS: String(Math.min(500, Math.max(5, (harnessMaxSteps ?? config?.maxSteps ?? 200) + granted.steps))),
                    ...(harnessMaxTokens ? { AGENT_TOKEN_BUDGET: String(harnessMaxTokens) } : {}),
                    ...(harnessMaxMinutes ? { AGENT_TIME_BUDGET_SECONDS: String(harnessMaxMinutes * 60) } : {}),
                    AGENT_CONTEXT_REQUESTS: '1',
                    ...(native ? { AGENT_CHECKPOINT_DIR: CHECKPOINT_DIR } : {}),
                    ...(resume ? { AGENT_RESUME_CHECKPOINT: resume, AGENT_RESUME: '1' } : {}),
                    ...this.loopTuningEnv(),
                    // The sharing tools: every run may remember and coordinate; comments follow the project's follow-up level.
                    AGENT_SHARED: '1',
                    // Only a sub-agent gets the tool that reports back to the job that spawned it.
                    ...(job.parentJobId ? { AGENT_PARENT_JOB_ID: job.parentJobId } : {}),
                    ...(this.followUp.levelOf(job) !== 'off' ? { AGENT_COMMENTS: '1' } : {}),
                    ...(mcpServers.length ? { AGENT_MCP_SERVERS: JSON.stringify(mcpServers.map((server) => ({ name: server.name, url: server.url, ...(server.token ? { token: server.token } : {}), ...('headers' in server && server.headers ? { headers: server.headers } : {}) }))) } : {}),
                },
                labels: { 'agent-platform.repository': job.repositoryFullName },
            });
            await this.runtime.startWorker(handle.workerId);
            await this.events.record(job.id, 'agent.provider', {
                message: `Provider ${providerId} (${launch.runtime})${launch.model ? `, model ${launch.model}` : ''}`,
                payload: { provider: providerId, runtime: launch.runtime, model: launch.model ?? null },
            });

            await this.jobs.transition(
                job.id,
                ['PROVISIONING'],
                'STARTING',
                { workerId: handle.workerId, lastHeartbeatAt: new Date() },
                { message: `Worker ${handle.name} started`, payload: { workerId: handle.workerId } },
            );

            // The ticket first: what it names decides what the agent starts with (a portal ticket that is really about
            // `admin-api` gets that repository up front when a platform link already allows it, instead of a round trip).
            const workGateway = this.work.for(job.sourcePlugin);
            const issue = context.issue;
            await this.events.record(job.id, 'effort.assessed', {
                message: `Care: ${effortPlan.tier}${effortPlan.phases.length ? ` (${effortPlan.phases.join(' + ')})` : ''}${effortPlan.pinned ? ', set for the project' : ''}; ${effortPlan.stepBudget} steps, temperature ${effortPlan.temperature}`,
                payload: { tier: effortPlan.tier, phases: effortPlan.phases, pinned: effortPlan.pinned, temperature: effortPlan.temperature, stepBudget: effortPlan.stepBudget, complexity: effortPlan.complexity, reasons: effortPlan.reasons },
            });
            if (context.applied.length || autonomous) {
                await this.events.record(job.id, 'settings.resolved', {
                    message: [
                        context.applied.length ? `Scoped settings applied: ${context.applied.map((entry) => entry.name || entry.dimension).join(', ')}` : '',
                        autonomous ? 'Fully autonomous: the agent decides alone and never waits for a person' : '',
                    ].filter(Boolean).join('. '),
                    payload: { applied: context.applied, autonomy },
                });
            }
            const ticketText = [job.issueTitle ?? issue?.title, issue?.body, job.triggerRequest].filter(Boolean).join('\n');
            const projectGrants = await this.access.grantsFor(job, config ?? null);
            const named = await this.access.mentionedGrants(job, ticketText).catch(() => []);
            // Seed the checkout through the engine API: the worker never gets git credentials.
            const grants = mergeGrants({ codePlugin: job.codePlugin, repository: job.repositoryFullName }, [...projectGrants, ...named]);
            // Autonomous jobs can only ask for what a link approves on the spot: an administrator is never waited for.
            const requestable = (config?.allowAccessRequests ?? true)
                ? (await this.access.requestable(job, ticketText, grants).catch(() => [])).filter((entry) => !autonomous || entry.preApproved)
                : [];
            const seed = await this.workspace.seed(handle.workerId, {
                jobId: job.id,
                codePlugin: job.codePlugin,
                repositoryFullName: job.repositoryFullName,
                targetType: job.targetType,
                issueNumber: job.issueNumber,
                baseRef: job.baseRef,
                baseBranchDefault: config?.baseBranch,
                grants,
                installationId: codeHint,
            });
            await this.jobsRepository.patch(job.id, { baseSha: seed.baseSha, baseRef: seed.baseRef });
            await this.events.record(job.id, 'workspace.seeded', {
                message: `Checkout ${seed.baseRef} @ ${seed.baseSha.slice(0, 12)} seeded`,
                payload: {
                    baseSha: seed.baseSha,
                    scopeCheckouts: seed.scopeCheckouts,
                    repositories: seed.checkouts.map((c) => ({ codePlugin: c.grant.codePlugin, repository: c.grant.repository, access: c.grant.access, via: c.grant.via })),
                },
            });

            if (named.length) {
                await this.events.record(job.id, 'access.auto_granted', {
                    message: `The ticket names ${named.map((grant) => `${grant.repository} (${grant.access})`).join(', ')}; a platform link allows it`,
                    payload: { repositories: named.map((grant) => ({ codePlugin: grant.codePlugin, repository: grant.repository, access: grant.access })) },
                });
            }
            // A reviewer needs the change itself: the checkout is the head commit only, so get the diff. A patch somebody pasted is already stored on
            // the job; a pull request comes from the code host; a range, release or list of commits from the host's own range diff when it has one,
            // else (or when that fails) straight from git, which works for any host.
            const reviewer = job.role === 'code_reviewer' || job.role === 'investigator' || testing;
            const review = this.code.for(job.codePlugin).review;
            const stored = storedBody(job.target);
            let rangeCommits: Array<{ sha: string; message: string; author: string }> = [];
            let change: { patch: string; baseSha: string | null; headSha: string | null; truncated: boolean } | null = null;
            if (reviewer && reviewTarget?.type === 'diff' && stored.patch) {
                change = { patch: stored.patch, baseSha: null, headSha: null, truncated: false };
            } else if (reviewer && (reviewTarget?.type === 'release' || reviewTarget?.type === 'range' || reviewTarget?.type === 'commits')) {
                let range: { base: string; head: string } | { shas: string[] } | null = null;
                if (reviewTarget.type === 'commits') range = { shas: reviewTarget.shas };
                else if (reviewTarget.type === 'range') range = { base: reviewTarget.base, head: reviewTarget.head };
                else {
                    const previous = reviewTarget.previousTag ?? (await review?.previousRelease?.(job.repositoryFullName, reviewTarget.tag, codeHint ?? null).catch(() => null)) ?? null;
                    if (previous) range = { base: previous, head: reviewTarget.tag };
                    else await this.events.record(job.id, 'review.no_previous_release', { level: 'warn', message: `No release before ${reviewTarget.tag} was found: the agent reviews the checkout without a diff` });
                }
                if (range) {
                    let found: RangeChange | null = null;
                    try {
                        found = (await review?.rangeDiff?.(job.repositoryFullName, range, codeHint ?? null)) ?? null;
                    } catch (error) {
                        this.logger.warn(`The code host could not give the range of ${job.repositoryFullName}: ${sanitizeError(error)}`);
                    }
                    if (!found) {
                        try {
                            found = await this.workspace.diffBetween(job.codePlugin, job.repositoryFullName, range, codeHint ?? null);
                        } catch (error) {
                            this.logger.warn(`Could not read the change of ${job.repositoryFullName} (${job.targetType}): ${sanitizeError(error)}`);
                            await this.events.record(job.id, 'review.diff_failed', { level: 'warn', message: `The change could not be read: ${sanitizeError(error)}` });
                        }
                    }
                    if (found) {
                        change = { patch: found.patch, baseSha: found.baseSha, headSha: found.headSha, truncated: found.truncated };
                        rangeCommits = found.commits;
                    }
                }
            } else if (reviewer && review && job.targetType === 'pull_request' && job.issueNumber > 0) {
                try {
                    change = (await review.diff?.(job.repositoryFullName, job.issueNumber, codeHint ?? null)) ?? null;
                } catch (error) {
                    this.logger.warn(`Could not read the change of ${job.repositoryFullName} (${job.targetType}): ${sanitizeError(error)}`);
                    await this.events.record(job.id, 'review.diff_failed', { level: 'warn', message: `The change could not be read from the code host: ${sanitizeError(error)}` });
                }
            }
            const environmentContext = testing ? await this.environments.contextFor(job, testEnvironments).catch(() => '') : '';
            // The repository's own instructions, discovered from the checkout the worker now has. The native agent reads
            // them itself, so it gets a pointer instead of a second copy of the text.
            const repositoryInstructions = await readRepositoryInstructions(this.runtime, handle.workerId, { nativeReads: native });
            const prompt =
                job.prompt ??
                buildAgentPrompt({
                    repositoryFullName: job.repositoryFullName,
                    workRef: workGateway.formatRef(jobScope, job.issueNumber),
                    sourcePlugin: job.sourcePlugin === job.codePlugin ? null : job.sourcePlugin,
                    issueNumber: job.issueNumber,
                    issueTitle: job.issueTitle ?? issue?.title,
                    issueBody: issue?.body,
                    baseRef: seed.baseRef,
                    baseSha: seed.baseSha,
                    role: job.role,
                    extraInstruction: job.triggerRequest,
                    scopeCheckouts: seed.scopeCheckouts,
                    projectInstructions: config?.instructions,
                    instructionsFromRepo: repositoryInstructions.text || null,
                    disabledSections: disabledSections(toggles).map((name) => SECTION_LABEL[name]),
                    repositories: seed.checkouts.map((c) => ({
                        repository: c.grant.repository,
                        platform: c.grant.codePlugin === job.codePlugin ? '' : c.grant.codePlugin,
                        access: c.grant.access,
                        purpose: c.grant.purpose,
                        dir: c.dir,
                    })),
                    accessRequests: (config?.allowAccessRequests ?? true) && (!autonomous || requestable.length > 0),
                    autonomy,
                    effort: effortPlan.tier,
                    effortPlan: { tier: effortPlan.tier, temperature: effortPlan.temperature, stepBudget: effortPlan.stepBudget, reasons: effortPlan.reasons },
                    shared,
                    sharing: { ...sharing, comments: sharing.comments && this.followUp.levelOf(job) !== 'off' },
                    toolPreset: toolPresetOf(config),
                    ticket: issue ? { epic: issue.epic, parent: issue.parent, boards: issue.boards, labels: issue.labels } : null,
                    requestable,
                    change: change ? { patch: change.patch, baseSha: change.baseSha, headSha: change.headSha, truncated: change.truncated } : null,
                    target: reviewTarget ? { instruction: targetInstruction(reviewTarget), commits: rangeCommits, ...(stored.body ? { document: { title: stored.title, body: stored.body } } : {}) } : null,
                    web: native && webMode !== 'off' ? { mode: webMode, hosts: webHosts.slice(0, 30), search: Boolean(searchUrl) } : null,
                    extensions: native && toggles.extensions ? await this.promptContext.forJob(job).catch(() => []) : [],
                    platformTools: native && toggles.knowledge,
                    toolbox: native ? describeToolbox({ role: job.role, policySnapshot: job.policySnapshot }) : undefined,
                    capabilities: native ? { secrets: await this.capabilities.requestableSecrets(), webOff: webMode === 'off', granted: { hosts: granted.hosts, steps: granted.steps, minutes: granted.minutes, secrets: granted.secrets, approvals: granted.approvals } } : null,
                    testing: testing && toggles.environments ? { environments: renderEnvironments(testEnvironments), focus: reviewOptions.focus, chosen: reviewOptions.environment, context: environmentContext } : null,
                    spawn:
                        spawnConfig?.createSubAgents && spawnConfig.createIssues
                            ? {
                                  max: spawnConfig.maxSubAgents,
                                  repositories: [jobScope, ...(spawnConfig.scopeRepositories ?? []), ...grants.filter((g) => g.codePlugin === job.codePlugin).map((g) => g.repository)],
                                  linked: (await this.links.reachable({ sourcePlugin: job.sourcePlugin, scope: jobScope, role: job.role, kind: job.targetType }, 'sub-issues').catch(() => []))
                                      .filter((target) => target.platform !== job.sourcePlugin)
                                      .slice(0, 30)
                                      .map((target) => ({ platform: target.platform, scope: target.scope })),
                              }
                            : null,
                });

            // The task is part of the session: store the exact instructions the agent received.
            await this.events.record(job.id, 'agent.prompt', {
                message: 'Instructions sent to the agent',
                payload: { prompt: prompt.slice(0, 20_000) },
            });
            // Before the run: an oversized prompt is a warning on the job (and in the preview), never a silent context loss.
            const promptTokens = estimateTokens(prompt);
            if (promptTokens > TOTAL_TOKEN_WARN) {
                await this.events
                    .record(job.id, 'agent.prompt_oversized', {
                        level: 'warn',
                        message: `The instructions are about ${promptTokens} tokens (over ${TOTAL_TOKEN_WARN}); trim a section or switch one off before the next run.`,
                        payload: { tokens: promptTokens, limit: TOTAL_TOKEN_WARN },
                    })
                    .catch(() => undefined);
            }

            // Control runs beside the session: pause/resume one way, the agent's checkpoints the other. A host that does not
            // advertise it costs the run nothing, and an older worker keeps running exactly as it did.
            control = new WorkerControlChannel({
                jobId: job.id,
                hostUrl,
                token: hostToken,
                protocolVersions,
                logger: (line) => this.logger.debug(line),
                onCheckpoint: async (payload) => {
                    await this.checkpoints.report(job.id, payload, { baseSha: seed.baseSha, repository: job.repositoryFullName });
                },
                onControlState: (value) => {
                    if (value === paused) return;
                    paused = value;
                    void this.events
                        .record(job.id, value ? 'agent.paused' : 'agent.resumed', { message: value ? 'The agent stopped between tool calls' : 'The agent continued where it stopped' })
                        .catch(() => undefined);
                },
            });
            const open = await control.open();
            if (open && !control.capabilities.pause) {
                await this.events.record(job.id, 'agent.pause_unsupported', {
                    level: 'warn',
                    message: 'This worker image cannot hold a run: a pause marks the job and asks the agent to stop between steps, it does not freeze it',
                });
            }
            if (open && !control.capabilities.checkpoints) {
                await this.events.record(job.id, 'agent.checkpoints_unsupported', {
                    level: 'warn',
                    message: resume
                        ? 'This worker image does not report checkpoints: the run starts from the task, not from the checkpoint you picked'
                        : 'This worker image does not report checkpoints, so no new ones appear for this run',
                });
            }
            if (open) {
                control.apply(paused);
                // The job row is the durable switch; the channel only carries it to the run.
                pausePoll = setInterval(() => {
                    void (async () => {
                        const fresh = await this.jobsRepository.findById(job.id).catch(() => null);
                        if (!fresh || (fresh.paused === true) === paused) return;
                        paused = fresh.paused === true;
                        control?.apply(paused);
                        await this.events.record(job.id, paused ? 'agent.paused' : 'agent.resumed', {
                            message: paused ? 'The agent stops between tool calls' : 'The agent continues where it stopped',
                        });
                    })().catch(() => undefined);
                }, PAUSE_POLL_MS);
                pausePoll.unref?.();
            }

            const result = await this.sessions.runSession({
                hostUrl,
                token: hostToken,
                provider: launch.hostProvider,
                prompt,
                protocolVersions,
                credentials: launch.credentials,
                readyTimeoutMs: Math.min(job.timeoutSeconds * 1000, 180_000),
                timeoutMs: (job.timeoutSeconds + granted.minutes * 60) * 1000,
                handlers: {
                    onEvent: async (event) => {
                        if (event.type === 'session.ready') {
                            await this.safeTransition(job.id, ['STARTING'], 'RUNNING', {
                                lastHeartbeatAt: new Date(),
                                sessionUri: String(event.payload?.sessionUri ?? ''),
                                chatUri: String(event.payload?.chatUri ?? ''),
                            });
                        }
                        // What the agent asked the platform to do for it (comment, remember, claim, message).
                        if (['comment', 'remember', 'claim', 'message', 'parent_message', 'environment', 'environment_request'].includes(event.type)) await this.sideEffects.handle(job, event.type, event.payload);
                        await this.events.record(job.id, `agent.${event.type}`, {
                            level: event.type.includes('fail') ? 'error' : 'info',
                            message: event.message,
                            payload: event.payload,
                        });
                    },
                    // Never auto-approve sensitive tool calls. Operator approval is required.
                    onApprovalRequired: async (request) => {
                        await this.events.record(job.id, 'agent.approval_denied', {
                            level: 'warn',
                            message: `Denied tool call ${request.toolName ?? request.toolCallId} (no interactive approver)`,
                            payload: { toolCallId: request.toolCallId },
                        });
                        return false;
                    },
                },
            });

            if (result.status === 'cancelled') {
                await this.safeTransition(job.id, ['STARTING', 'RUNNING', 'WAITING_FOR_INPUT'], 'CANCELLED', {
                    finishedAt: new Date(),
                    failureKind: 'cancelled',
                });
                return;
            }

            if (result.status === 'failed') {
                const unreachable = /Failed to connect to agent host|Timed out connecting/i.test(result.error ?? '');
                await this.fail(
                    job.id,
                    unreachable ? 'agent_host_unreachable' : 'agent_failure',
                    result.error ?? 'agent session failed',
                );
                await this.publication.notifyFailure(
                    (await this.jobsRepository.findById(job.id)) ?? job,
                    config?.useInstallationId ?? null,
                    result.error ?? 'agent session failed',
                );
                return;
            }

            if (result.status === 'needs_input') {
                // The agent asked questions: park the job (not a failure) with no failure kind or message.
                await this.safeTransition(job.id, ['STARTING', 'RUNNING', 'WAITING_FOR_INPUT'], 'WAITING_FOR_INPUT', {
                    lastHeartbeatAt: new Date(),
                });
                // Autonomous: nobody answers, so the platform does ("decide, and say what you assumed"), a bounded number of times.
                if (autonomous && job.attempts < MAX_AUTO_ATTEMPTS) {
                    const note = ['The requester is not available and will not answer.', 'Decide each open question yourself with the most reasonable, least risky assumption, continue, and list every assumption in your final summary.'].join('\n');
                    if (await this.jobs.requeueWithNote(job, ['STARTING', 'RUNNING', 'WAITING_FOR_INPUT'], note, 'Autonomous mode: the agent decides its own open questions')) return;
                }
                await this.followUp.needsInput(job, result.questions ?? [], Boolean(result.form));
                return;
            }

            // The agent asked for repositories it does not have: park the job until an admin decides (nothing is published).
            if (config?.allowAccessRequests ?? true) {
                const asked = parseAccessRequests(result.summary, job.codePlugin);
                if (asked.problems.length) {
                    await this.events.record(job.id, 'agent.access_problems', { level: 'warn', message: asked.problems.join('; ') });
                }
                if (asked.requests.length) {
                    // Past the bound, links stop deciding: a loop of ever-new requests becomes a person's decision.
                    const { pending, approved, declined, problems } = await this.access.request(job, grants, asked.requests, { auto: job.attempts < MAX_AUTO_ATTEMPTS, decline: autonomous });
                    if (problems.length) await this.events.record(job.id, 'agent.access_problems', { level: 'warn', message: problems.join('; ') });
                    // Autonomous: what no link allows is declined, and the agent carries on with what it has.
                    if (autonomous && declined.length && job.attempts < MAX_AUTO_ATTEMPTS) {
                        const note = [
                            ...approved.map((r) => `Access granted: ${r.repository} (${r.access})`),
                            ...declined.map((r) => `Access NOT granted: ${r.repository} (${r.access}); nobody can approve it during this run`),
                            'Continue with the repositories you have. Do the part of the task you can, and say in your summary what is left and where it belongs.',
                        ].join('\n');
                        if (await this.jobs.requeueWithNote(job, ['STARTING', 'RUNNING'], note, 'Autonomous mode: continuing without the repositories no link allows')) return;
                    }
                    // Links approved everything asked: run again with the new checkouts.
                    if (!pending.length && approved.length) {
                        await this.access.requeueApproved(job, approved);
                        return;
                    }
                    if (pending.length) {
                        await this.safeTransition(job.id, ['STARTING', 'RUNNING'], 'WAITING_FOR_INPUT', {
                            lastHeartbeatAt: new Date(),
                            resultSummary: stripCapabilityBlocks(stripContextBlocks(stripAccessBlocks(stripSpawnBlocks(result.summary ?? '')))) || null,
                        });
                        return;
                    }
                }
            }

            // The agent asked for something to finish its work (more web, steps, a credential, a tool, an approval): a rule or a person decides.
            const askedCapabilities = parseCapabilityRequests(result.summary);
            if (askedCapabilities.problems.length) await this.events.record(job.id, 'agent.capability_problems', { level: 'warn', message: askedCapabilities.problems.join('; ') });
            if (askedCapabilities.requests.length && job.attempts < MAX_AUTO_ATTEMPTS) {
                const decided = await this.capabilities.request(job, askedCapabilities.requests, { autonomous });
                if (!decided.pending.length) {
                    if (await this.capabilities.requeueDecided(job, [...decided.approved, ...decided.denied])) return;
                } else {
                    await this.safeTransition(job.id, ['STARTING', 'RUNNING'], 'WAITING_FOR_INPUT', {
                        lastHeartbeatAt: new Date(),
                        resultSummary: stripCapabilityBlocks(stripContextBlocks(stripAccessBlocks(stripSpawnBlocks(result.summary ?? '')))) || null,
                    });
                    return;
                }
            }

            // The agent asked for more context (another ticket, the epic, similar tickets): fetch what it may see and run again, a bounded number of times.
            const askedContext = parseContextRequests(result.summary);
            if (askedContext.problems.length) await this.events.record(job.id, 'agent.context_problems', { level: 'warn', message: askedContext.problems.join('; ') });
            if (askedContext.requests.length && job.attempts < MAX_AUTO_ATTEMPTS) {
                const fetched = await this.contextRequests.fulfil(job, config, askedContext.requests, context.issue);
                await this.events.record(job.id, 'agent.context_provided', {
                    message: fetched.found.length ? `Context provided: ${fetched.found.join(', ')}` : 'No context could be provided',
                    payload: { found: fetched.found, refused: fetched.refused },
                });
                if (await this.jobs.requeueWithNote(job, ['STARTING', 'RUNNING'], fetched.note, 'The platform fetched the context the agent asked for; the job runs again')) return;
            }

            const from = ['STARTING', 'RUNNING', 'WAITING_FOR_INPUT'] as const;
            // Directives (spawn, access) are instructions for the controller, never part of the answer people read.
            const resultSummary = result.summary ? stripCapabilityBlocks(stripContextBlocks(stripAccessBlocks(stripSpawnBlocks(result.summary)))) || null : null;
            await this.jobs.transition(
                job.id,
                [...from],
                'VALIDATING',
                { resultSummary, validation: { agent: 'completed' } },
                { message: 'Agent finished; validating result' },
            );

            const fresh = (await this.jobsRepository.findById(job.id)) ?? job;
            const publication = await this.publication.publish({
                job: fresh,
                config: config ?? null,
                workerId: handle.workerId,
                resultSummary,
                checkouts: seed.checkouts,
            });

            // What the agent changed, file by file: shown in the session (the diff itself is never stored in events).
            if (publication.files?.length || publication.extra?.some((entry) => entry.files?.length)) {
                await this.events.record(job.id, 'publication.changes', {
                    message: `${publication.filesTotal ?? publication.files?.length ?? 0} file(s) changed in ${job.repositoryFullName}`,
                    payload: {
                        repository: job.repositoryFullName,
                        files: publication.files ?? [],
                        total: publication.filesTotal ?? publication.files?.length ?? 0,
                        others: (publication.extra ?? []).filter((entry) => entry.files?.length).map((entry) => ({ repository: entry.repository, codePlugin: entry.codePlugin, files: entry.files })),
                    },
                });
            }

            // The agent can only ASK for issues/sub-agents; the controller validates and performs them.
            const spawn = await this.spawner.process(fresh, spawnConfig, result.summary ?? null);
            if (publication.error) {
                await this.fail(job.id, publication.errorKind ?? 'publication_failure', publication.error);
                await this.publication.notifyFailure(fresh, config?.useInstallationId ?? null, publication.error);
                return;
            }

            const validation = {
                agent: 'completed',
                publication: publication.published ? 'published' : 'skipped',
                publicationReason: publication.skippedReason ?? null,
                spawn: spawn.requested ? { ...spawn } : null,
                changedFiles: publication.changedFiles ?? null,
                commitSha: publication.commitSha ?? null,
                extraPublications: publication.extra?.length ? publication.extra : null,
            };

            if (publication.published) {
                await this.jobs.transition(
                    job.id,
                    ['VALIDATING'],
                    'PUBLISHING',
                    { branchName: publication.branchName, pullRequestUrl: publication.pullRequestUrl },
                    { message: 'Publishing branch' },
                );
                await this.jobs.transition(
                    job.id,
                    ['PUBLISHING'],
                    'SUCCEEDED',
                    { validation, finishedAt: new Date() },
                    { message: 'Job succeeded', payload: { branchName: publication.branchName } },
                );
            } else {
                await this.jobs.transition(
                    job.id,
                    ['VALIDATING'],
                    'SUCCEEDED',
                    { validation, finishedAt: new Date() },
                    { message: `Job succeeded (publication ${publication.skippedReason ?? 'skipped'})` },
                );
            }
            await this.recordEvalRun(job.id).catch((error) => this.events.record(job.id, 'eval.record_failed', { level: 'warn', message: sanitizeError(error) }).catch(() => undefined));
        } catch (error) {
            if (await this.autoRetry(job, error).catch(() => false)) return;
            await this.fail(job.id, classifyError(error), sanitizeError(error));
        } finally {
            if (pausePoll) clearInterval(pausePoll);
            control?.close();
            await this.sideEffects.finished(job).catch(() => undefined);
            await this.costs.recordForJob((await this.jobsRepository.findById(job.id).catch(() => null)) ?? job).catch(() => undefined);
            await this.cleanup(job.id);
        }
    }

    /** Records the eval run an eval job belongs to; a recording failure never changes the job's outcome. */
    private async recordEvalRun(jobId: string): Promise<void> {
        const fresh = await this.jobsRepository.findById(jobId);
        const context = fresh?.evalContext as { scope?: string; suiteKey?: string; caseKey?: string; experimentKey?: string | null; variant?: string | null; harness?: string; model?: string | null } | null | undefined;
        if (!fresh || !context?.suiteKey || !context.caseKey) return;
        const durationMs = fresh.startedAt ? Math.max(0, Date.now() - fresh.startedAt.getTime()) : undefined;
        const run = await this.evals.recordRun({
            ...(context.scope ? { scope: context.scope } : {}),
            suiteKey: context.suiteKey,
            caseKey: context.caseKey,
            jobId: fresh.id,
            experimentKey: context.experimentKey ?? null,
            variant: context.variant ?? null,
            harness: context.harness ?? null,
            model: context.model ?? null,
            outputs: { [context.caseKey]: { output: fresh.resultSummary ?? null, ...(durationMs === undefined ? {} : { durationMs }) } },
        });
        await this.events.record(fresh.id, 'eval.recorded', {
            message: `Eval run ${run.key} recorded: ${Math.round(run.summary.score * 100)}% (${run.summary.passed}/${run.summary.total})`,
            payload: { suiteKey: context.suiteKey, caseKey: context.caseKey, variant: context.variant ?? null, score: run.summary.score },
        });
    }

    /**
     * Transient provider/network failures retry the same job from its latest checkpoint instead of failing the run.
     * A job keeps one identity and its transcript; only a person's explicit replay creates a new job.
     */
    private async autoRetry(job: AgentJob, error: unknown): Promise<boolean> {
        const message = sanitizeError(error);
        if (!isTransientProviderFailure(message)) return false;
        if (job.state === 'VALIDATING' || job.state === 'PUBLISHING' || job.state === 'CLEANING_UP') return false;
        const fresh = (await this.jobsRepository.findById(job.id)) ?? job;
        if (fresh.attempts >= fresh.maxAttempts) return false;
        const attempts = await this.jobsRepository.incrementAttempts(fresh.id);
        const checkpoint = await this.checkpoints.latest(fresh.id).catch(() => null);
        if (checkpoint) {
            await this.jobsRepository.patch(fresh.id, {
                policySnapshot: {
                    ...(fresh.policySnapshot ?? {}),
                    resumeFromCheckpoint: { jobId: fresh.id, checkpointId: checkpoint.id, step: checkpoint.step },
                },
            });
        }
        const delayMs = autoRetryDelayMs(attempts);
        await this.jobsRepository.patch(fresh.id, { nextAttemptAt: new Date(Date.now() + delayMs) });
        const note = checkpoint
            ? 'A transient provider or network failure interrupted this run. Continue from the latest checkpoint; do not repeat completed work.'
            : 'A transient provider or network failure interrupted this run. Continue the task; do not repeat completed work.';
        const requeued = await this.jobs.requeueWithNote(fresh, [fresh.state], note, `Automatic retry after a transient failure (attempt ${attempts} of ${fresh.maxAttempts})`);
        if (!requeued) return false;
        await this.events.record(fresh.id, 'job.auto_retry', {
            level: 'warn',
            message: `Transient failure; retrying in ${Math.round(delayMs / 1000)}s (attempt ${attempts} of ${fresh.maxAttempts})`,
            payload: { attempts, delayMs, checkpoint: checkpoint?.id ?? null, reason: message.slice(0, 300) },
        });
        return true;
    }

    /** Stop and remove the worker; tracked separately so cleanup survives failures. */    /** Stop and remove the worker; tracked separately so cleanup survives failures. */
    async cleanup(jobId: string): Promise<void> {
        const job = await this.jobsRepository.findById(jobId);
        if (!job?.workerId) {
            await this.jobsRepository.patch(jobId, { cleanupState: 'done' });
            return;
        }
        await this.jobsRepository.patch(jobId, { cleanupState: 'in_progress' });
        try {
            await this.runtime.stopWorker(job.workerId);
            await this.runtime.removeWorker(job.workerId);
            await this.jobsRepository.patch(jobId, { cleanupState: 'done', cleanupAttempts: job.cleanupAttempts + 1 });
            await this.events.record(jobId, 'job.cleaned', { message: 'Worker removed' });
        } catch (error) {
            await this.jobsRepository.patch(jobId, {
                cleanupState: 'failed',
                cleanupAttempts: job.cleanupAttempts + 1,
            });
            await this.events.record(jobId, 'job.cleanup_failed', {
                level: 'warn',
                message: `Cleanup failed: ${sanitizeError(error)}`,
            });
        }
    }

    private async fail(jobId: string, kind: string, message: string): Promise<void> {
        const from = [
            'SCHEDULING',
            'PROVISIONING',
            'STARTING',
            'RUNNING',
            'WAITING_FOR_INPUT',
            'VALIDATING',
            'PUBLISHING',
        ] as const;
        await this.safeTransition(jobId, [...from], 'FAILED', {
            failureKind: kind,
            failureMessage: redactSecrets(message).slice(0, 2000),
            finishedAt: new Date(),
        });
        await this.closeReviewCheck(jobId, sanitizeError(message));
    }

    /**
     * A review that failed must not leave `in_progress` behind: as a required status that would block the pull request
     * forever. Best effort, like every other check call.
     */
    private async closeReviewCheck(jobId: string, reason: string): Promise<void> {
        const job = await this.jobsRepository.findById(jobId).catch(() => null);
        if (!job || job.role !== 'code_reviewer' || !job.baseSha) return;
        await this.code
            .for(job.codePlugin)
            .review?.setCheck?.(
                job.repositoryFullName,
                {
                    name: REVIEW_CHECK_NAME,
                    commitSha: job.baseSha,
                    status: 'completed',
                    conclusion: 'cancelled',
                    summary: `The review did not finish: ${reason.slice(0, 500)}`,
                },
                null,
            )
            .catch(() => null);
    }

    private async safeTransition(
        jobId: string,
        from: readonly (
            | 'SCHEDULING'
            | 'PROVISIONING'
            | 'STARTING'
            | 'RUNNING'
            | 'WAITING_FOR_INPUT'
            | 'VALIDATING'
            | 'PUBLISHING'
        )[],
        to: 'RUNNING' | 'CANCELLED' | 'FAILED' | 'WAITING_FOR_INPUT',
        patch: Record<string, unknown>,
    ): Promise<void> {
        try {
            await this.jobs.transition(jobId, from, to, patch as never);
        } catch (error) {
            // A lost compare-and-set means another actor already moved the job; that is fine.
            this.logger.debug(`Transition to ${to} skipped: ${sanitizeError(error)}`);
        }
    }
}

function classifyError(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    if (/timed out|timeout/i.test(message)) return 'timeout';
    if (/connect|connection|websocket|ECONNREFUSED/i.test(message)) return 'agent_host_unreachable';
    if (/docker|container|image/i.test(message)) return 'provisioning_failure';
    return 'infrastructure_failure';
}
