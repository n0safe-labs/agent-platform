/**
 * The platform toolbox, seen by the tool gateway.
 *
 * Everything the gateway needs to know about a platform tool lives here: its
 * catalog entry, its role rules, its rate limit and its timeouts. The MCP
 * service stays a composition root: it builds the gateway from these pieces,
 * calls `callPlatformTool` and persists the audit notice.
 *
 * Approval: a sensitive platform tool already enforces `request_capability`
 * grants itself (see platform-mcp-tools.ts), so grant-gated tools are marked
 * approved for the gateway. The gateway policy still runs and stays an override
 * (a deny rule wins), and its own `needs-approval` outcome is reported to the
 * model with the same instructions as the tools' one.
 */

import { AGENT_ROLES, READ_ONLY_ROLES, type AgentRole } from '../agent-jobs/utils/roles';
import type { AuditLedger, AuditOutcome } from '../tool-gateway/audit';
import { ToolCatalog } from '../tool-gateway/catalog';
import type { ToolCallOutcome, ToolDeniedOutcome, ToolExecutor, ToolGateway } from '../tool-gateway/gateway';
import type { DryRunPreview } from '../tool-gateway/preview';
import type { RateLimitRule } from '../tool-gateway/rate-limit';
import type { JsonSchemaLike, ToolDefinition } from '../tool-gateway/types';
import type { McpTool } from './mcp-dispatch';
import { needsApproval, projectTarget, type ToolJob, type ToolResult } from './platform-mcp-tools';
import { KNOWLEDGE_WRITING_ROLES, PLATFORM_TOOLS, toolSpec, type ToolSpec } from './platform-mcp-toolbox';
import { cap } from './util';

export const RESULT_MAX = 12_000;
const AUDIT_PREVIEW_MAX = 600;
const AUDIT_REASON_MAX = 300;
const READ_TIMEOUT_MS = 15_000;
const NETWORKED_READ_TIMEOUT_MS = 20_000;
const WRITE_TIMEOUT_MS = 20_000;
/** Ops tools that create or drive jobs: one retry or workflow tick can wait on the jobs service. */
const SLOW_TOOLS: ReadonlySet<string> = new Set(['job_retry', 'workflow_start', 'workflow_tick', 'workflow_decide', 'schedule_run', 'security_fix_create']);
const SLOW_TIMEOUT_MS = 60_000;
const WRITE_CALLS_PER_MINUTE = 10;

/** Knowledge tools are not part of PLATFORM_TOOLS (they do not go through the toolbox), but they are gateway tools too. */
export const KNOWLEDGE_TOOLS: readonly McpTool[] = [
    {
        name: 'knowledge_search',
        description: 'Search the knowledge sources (documentation, runbooks, wikis) available to this project. Returns titles, links and snippets.',
        inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'What to look for' }, limit: { type: 'integer', minimum: 1, maximum: 10, description: 'Maximum results (default 5)' } }, required: ['query'], additionalProperties: false },
    },
    {
        name: 'knowledge_read',
        description: 'Read one document found with knowledge_search, by its uri (or docId).',
        inputSchema: {
            type: 'object',
            properties: { uri: { type: 'string' }, docId: { type: 'string' }, source: { type: 'string', description: 'Source id, when known' }, max_chars: { type: 'integer', minimum: 200, maximum: 12000 } },
            additionalProperties: false,
        },
    },
];

/** Deterministic reads: repeat calls inside the cache TTL are served from the gateway cache. */
export const CACHEABLE_READS: ReadonlySet<string> = new Set(['knowledge_search', 'knowledge_read', 'tickets_search', 'memory_search']);

/** Every tool this MCP server owns (knowledge and the toolbox). Extension tools are not in here. */
export const PLATFORM_TOOL_NAMES: ReadonlySet<string> = new Set([...PLATFORM_TOOLS.map((tool) => tool.name), ...KNOWLEDGE_TOOLS.map((tool) => tool.name)]);

export const isPlatformTool = (name: string): boolean => PLATFORM_TOOL_NAMES.has(name);

const WRITE_ROLES: readonly AgentRole[] = AGENT_ROLES.filter((role) => !READ_ONLY_ROLES.includes(role));

/** `write` covers the toolbox flag; the other two change stored data without being role-restricted. */
const WRITE_ISH: ReadonlySet<string> = new Set(['memory_save', 'environment_note']);

/** Changing tools are capped per tool; reads are only bounded by the per-job MCP call budget. */
export const PLATFORM_RATE_LIMITS: readonly RateLimitRule[] = PLATFORM_TOOLS.filter((tool) => tool.write || WRITE_ISH.has(tool.name)).map((tool) => ({
    scope: 'tool',
    id: tool.name,
    limit: WRITE_CALLS_PER_MINUTE,
    windowMs: 60_000,
}));

function rolesFor(spec: ToolSpec): readonly AgentRole[] {
    if (!spec.write) return AGENT_ROLES;
    if (spec.name === 'knowledge_write') return ['issue_solver', ...KNOWLEDGE_WRITING_ROLES] as AgentRole[];
    return WRITE_ROLES;
}

function definitionOf(spec: ToolSpec): ToolDefinition {
    return {
        id: spec.name,
        name: spec.name,
        description: spec.description,
        input: spec.inputSchema as unknown as JsonSchemaLike,
        roles: rolesFor(spec),
        access: spec.write ? 'write' : 'read',
        deterministic: CACHEABLE_READS.has(spec.name),
        timeoutMs: !spec.write ? READ_TIMEOUT_MS : SLOW_TOOLS.has(spec.name) ? SLOW_TIMEOUT_MS : WRITE_TIMEOUT_MS,
        // Sensitive tools enforce their own grants; a deployment adds deny rules on top.
        defaultApproval: 'allow',
        maxOutputBytes: RESULT_MAX,
    };
}

function knowledgeDefinition(tool: McpTool): ToolDefinition {
    return {
        id: tool.name,
        name: tool.name,
        description: tool.description,
        input: tool.inputSchema as unknown as JsonSchemaLike,
        roles: AGENT_ROLES,
        access: 'read',
        deterministic: CACHEABLE_READS.has(tool.name),
        timeoutMs: tool.name === 'knowledge_read' ? NETWORKED_READ_TIMEOUT_MS : READ_TIMEOUT_MS,
        defaultApproval: 'allow',
        maxOutputBytes: RESULT_MAX,
    };
}

/** The catalog the platform MCP server validates calls against. */
export function platformCatalog(): ToolCatalog {
    return new ToolCatalog([...PLATFORM_TOOLS.map(definitionOf), ...KNOWLEDGE_TOOLS.map(knowledgeDefinition)]);
}

export interface PlatformCall {
    job: ToolJob & { id: string };
    /** `<platform>:<scope>` of the job. */
    projectId: string;
    role: AgentRole;
    tool: string;
    args: Record<string, unknown>;
}

/** One audit entry as it leaves the ledger, bounded and already redacted. */
export interface AuditNotice {
    seq: number;
    tool: string;
    outcome: ToolCallOutcome['outcome'];
    /** The ledger's own outcome; null when the record could not be read back. */
    ledger: AuditOutcome | null;
    reason?: string;
    stage?: string;
    durationMs?: number;
    preview: string;
}

export interface GatewayCallDeps {
    gateway: Pick<ToolGateway, 'call'>;
    audit: Pick<AuditLedger, 'list'>;
    /** Persist the audit entry. Never allowed to change the tool result. */
    sink?: (notice: AuditNotice) => Promise<unknown> | void;
}

/** Run one platform tool call through the gateway, report its audit entry and return the model-facing text. */
export async function callPlatformTool(
    deps: GatewayCallDeps,
    call: PlatformCall,
    execute: ToolExecutor,
): Promise<ToolResult> {
    const spec = toolSpec(call.tool);
    const outcome = await deps.gateway.call(
        {
            jobId: call.job.id,
            projectId: call.projectId,
            agentId: call.job.id,
            role: call.role,
            tool: call.tool,
            args: call.args,
            // Grant-gated tools check request_capability themselves; mark them approved so a person's approval is
            // one decision (the grant), not two.
            ...(spec !== undefined && spec.sensitivity !== 'free' ? { approved: true } : {}),
        },
        execute,
    );

    await notify(deps, call, outcome);
    return toolResultOf(outcome, call.job);
}

async function notify(deps: GatewayCallDeps, call: PlatformCall, outcome: ToolCallOutcome): Promise<void> {
    if (!deps.sink) return;
    let stored: AuditNotice['ledger'] = null;
    let detail: string | undefined;
    try {
        const record = deps.audit.list({ jobId: call.job.id, sinceSeq: outcome.auditSeq, limit: 1 })[0];
        stored = record?.outcome ?? null;
        detail = record?.detail;
    } catch {
        // Reading the ledger back is best effort; the outcome itself is enough.
    }

    const notice: AuditNotice = {
        seq: outcome.auditSeq,
        tool: outcome.tool,
        outcome: outcome.outcome,
        ledger: stored,
        preview: cap(detail ?? previewOf(outcome), AUDIT_PREVIEW_MAX),
        ...('reason' in outcome ? { reason: cap(outcome.reason, AUDIT_REASON_MAX) } : {}),
        ...('stage' in outcome ? { stage: outcome.stage } : {}),
        ...('durationMs' in outcome ? { durationMs: outcome.durationMs } : {}),
    };

    try {
        await deps.sink(notice);
    } catch {
        // Persisting the audit must never turn a tool result into a failure.
    }
}

function previewOf(outcome: ToolCallOutcome): string {
    if (outcome.outcome === 'success' || outcome.outcome === 'cached') return outcome.resultPreview;
    if (outcome.outcome === 'dry-run') return outcome.preview.summary;
    return outcome.reason;
}

/** The tool-result text for every gateway outcome. Never throws. */
export function toolResultOf(outcome: ToolCallOutcome, job: ToolJob): ToolResult {
    switch (outcome.outcome) {
        case 'success':
            return asToolResult(outcome.result, outcome.resultPreview);
        case 'cached': {
            const value = asToolResult(outcome.result, outcome.resultPreview);
            return { ...value, content: cap(`(cached) ${value.content}`, RESULT_MAX) };
        }
        case 'dry-run':
            return { content: dryRunText(outcome.preview), isError: false, code: 'dry_run' };
        case 'needs-approval':
            return needsApproval(outcome.tool, projectTarget(job), outcome.reason);
        case 'denied':
            return { content: deniedText(outcome), isError: true, code: 'denied' };
        case 'error':
            return { content: `The tool failed: ${outcome.reason}`, isError: true };
    }
}

function asToolResult(result: unknown, preview: string): ToolResult {
    if (typeof result === 'object' && result !== null && typeof (result as ToolResult).content === 'string') {
        const value = result as ToolResult;
        return {
            content: cap(value.content, RESULT_MAX),
            isError: value.isError === true,
            ...(value.code ? { code: value.code } : {}),
        };
    }
    return { content: cap(preview, RESULT_MAX), isError: false };
}

function dryRunText(preview: DryRunPreview): string {
    const lines = [preview.summary];
    if (preview.reasons.length > 0) lines.push(`Reasons: ${preview.reasons.join(', ')}`);
    if (preview.diff) lines.push(preview.diff);
    return cap(`Dry run only, nothing was executed.\n${lines.join('\n')}`, RESULT_MAX);
}

function deniedText(outcome: ToolDeniedOutcome): string {
    if (outcome.stage === 'rate-limit') {
        const seconds = Math.max(1, Math.ceil((outcome.retryAfterMs ?? 0) / 1_000));
        return `denied: ${outcome.reason}. Retry in about ${seconds}s or do something else.`;
    }
    if (outcome.stage === 'policy') {
        return `denied: ${outcome.reason}. This tool may not be used in this job; do not work around it.`;
    }
    return `denied: ${outcome.reason}`;
}
