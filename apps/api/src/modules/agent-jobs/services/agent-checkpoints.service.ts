import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { redactObject } from '@/core/agent-runtime/utils/redaction';
import { AgentCheckpointsRepository } from '../repositories/agent-checkpoints.repository';
import type { AgentJobCheckpoint } from '@/config/drizzle/schema';

/** A snapshot this large is not a checkpoint any more, and must not be pushed into a worker's environment. */
export const MAX_CHECKPOINT_STORED_BYTES = 256_000;
/** A resume payload travels as one environment variable, which the kernel caps around 128 KiB. */
export const MAX_RESUME_BYTES = 96_000;
export const CHECKPOINT_VERSION = 1;
const MAX_MESSAGES = 80;
const MAX_MESSAGE_CHARS = 6000;
const MAX_TOOL_CALLS = 40;
const MAX_CHANGED = 200;
const MAX_SUMMARY = 2000;

export interface CheckpointMessage {
    role: 'system' | 'user' | 'assistant' | 'tool';
    content?: string;
    tool_call_id?: string;
    tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
}

/** What the worker reported, validated and bounded. `messages` is what a resume continues from. */
export interface CheckpointSnapshot {
    version: number;
    step: number;
    summary: string;
    changed: string[];
    messages: CheckpointMessage[];
    used: Record<string, number>;
}

/** Provenance the controller adds: a checkpoint belongs to one run, of one repository, at one revision. */
export interface CheckpointContext {
    baseSha?: string | null;
    repository?: string | null;
}

const clip = (value: unknown, limit: number): string => {
    const text = typeof value === 'string' ? value : value === undefined || value === null ? '' : JSON.stringify(value);
    return text.length > limit ? `${text.slice(0, limit)}…` : text;
};

const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0);

function cleanMessage(raw: unknown): CheckpointMessage | null {
    if (!raw || typeof raw !== 'object') return null;
    const value = raw as Record<string, unknown>;
    const role = value.role;
    if (role !== 'system' && role !== 'user' && role !== 'assistant' && role !== 'tool') return null;
    const message: CheckpointMessage = { role };
    if (value.content !== undefined) message.content = clip(value.content, MAX_MESSAGE_CHARS);
    if (typeof value.tool_call_id === 'string') message.tool_call_id = value.tool_call_id.slice(0, 120);
    if (Array.isArray(value.tool_calls)) {
        message.tool_calls = value.tool_calls.slice(0, MAX_TOOL_CALLS).flatMap((raw) => {
            const call = raw as { id?: unknown; function?: { name?: unknown; arguments?: unknown } } | null;
            const name = typeof call?.function?.name === 'string' ? call.function.name.slice(0, 120) : '';
            if (!name) return [];
            return [{ id: clip(call?.id, 120), type: 'function' as const, function: { name, arguments: clip(call?.function?.arguments, 4000) } }];
        });
    }
    return message;
}

/**
 * A reported checkpoint, or why it is not one. Strict where a resume depends on it (the system prompt and the task must be
 * there), lenient where a model may add a field. Secrets never reach the database: the payload is redacted first.
 */
export function normalizeCheckpoint(raw: unknown): { ok: true; value: CheckpointSnapshot } | { ok: false; reason: string } {
    if (!raw || typeof raw !== 'object') return { ok: false, reason: 'the checkpoint is not an object' };
    const value = raw as Record<string, unknown>;
    if (value.version !== CHECKPOINT_VERSION) return { ok: false, reason: `unsupported checkpoint version ${String(value.version)}` };
    if (!Number.isInteger(value.step) || (value.step as number) < 1) return { ok: false, reason: 'the step must be a positive integer' };
    if (!Array.isArray(value.messages) || value.messages.length < 2) return { ok: false, reason: 'the conversation is missing' };
    const messages = value.messages.slice(-MAX_MESSAGES).map(cleanMessage).filter((message): message is CheckpointMessage => Boolean(message));
    if (messages[0]?.role !== 'system' || messages[1]?.role !== 'user') return { ok: false, reason: 'the system prompt and the task are missing' };
    const used = value.used && typeof value.used === 'object' ? (value.used as Record<string, unknown>) : {};
    return {
        ok: true,
        value: {
            version: CHECKPOINT_VERSION,
            step: value.step as number,
            summary: clip(value.summary, MAX_SUMMARY),
            changed: [...new Set((Array.isArray(value.changed) ? value.changed : []).filter((entry): entry is string => typeof entry === 'string'))].slice(0, MAX_CHANGED).map((path) => path.slice(0, 500)),
            messages: redact(messages),
            used: { prompt: count(used.prompt), completion: count(used.completion), total: count(used.total), requests: count(used.requests) },
        },
    };
}

/** Redacts secret-shaped keys and values, without changing the shape a resume depends on. */
const redact = (value: unknown): CheckpointMessage[] => redactObject(value) as CheckpointMessage[];

/** The messages a resume continues from, oldest turns dropped until the envelope fits an environment variable. */
export function resumeEnvelope(checkpoint: CheckpointSnapshot): { version: number; step: number; messages: CheckpointMessage[]; used: Record<string, number>; changed: string[]; summary: string } {
    const envelope = { version: CHECKPOINT_VERSION, step: checkpoint.step, messages: checkpoint.messages.map((message) => ({ ...message })), used: checkpoint.used, changed: checkpoint.changed, summary: checkpoint.summary };
    while (envelope.messages.length > 2 && Buffer.byteLength(JSON.stringify(envelope), 'utf8') > MAX_RESUME_BYTES) {
        const victim = envelope.messages[2];
        let drop = 1;
        // Never strand a tool result without its call: the provider refuses that conversation.
        if (Array.isArray(victim?.tool_calls) || victim?.role === 'tool') {
            while (envelope.messages[2 + drop]?.role === 'tool') drop += 1;
        }
        envelope.messages.splice(2, drop);
    }
    return envelope;
}

/**
 * Why this checkpoint cannot be continued from, or null when it can. Stale (the code moved) and foreign (another
 * repository) are refused by name: a run continued on the wrong revision would silently undo other work.
 */
export function resumeProblem(
    checkpoint: { state: Record<string, unknown> },
    job: { repositoryFullName: string; baseSha?: string | null },
): string | null {
    const state = checkpoint.state ?? {};
    if (state.checkpointVersion !== CHECKPOINT_VERSION) return 'this checkpoint was written by an incompatible agent version';
    const reported = normalizeCheckpoint({ ...state.checkpoint as Record<string, unknown>, summary: state.summary, changed: state.changed });
    if (!reported.ok) return `this checkpoint cannot be resumed: ${reported.reason}`;
    if (typeof state.repository === 'string' && state.repository !== job.repositoryFullName) {
        return `this checkpoint belongs to ${state.repository}, not ${job.repositoryFullName}`;
    }
    const recorded = typeof state.baseSha === 'string' ? state.baseSha : null;
    if (recorded && job.baseSha && recorded !== job.baseSha) {
        return `this checkpoint was taken at ${recorded.slice(0, 12)}, the job runs at ${job.baseSha.slice(0, 12)}: it is stale`;
    }
    return null;
}

/** Checkpoint metadata for a run: what the worker reported, bounded and redacted. */
@Injectable()
export class AgentCheckpointsService {
    constructor(private readonly checkpoints: AgentCheckpointsRepository) {}

    /** Where a run got to. `state` is metadata only, and capped like everything the worker sends. */
    async record(jobId: string, step: number, state: Record<string, unknown> = {}): Promise<AgentJobCheckpoint> {
        if (!Number.isInteger(step) || step < 0) throw new BadRequestException('A checkpoint step must be a non-negative integer');
        const serialized = JSON.stringify(state ?? {});
        if (Buffer.byteLength(serialized, 'utf8') > MAX_CHECKPOINT_STORED_BYTES) {
            throw new BadRequestException(`A checkpoint must stay under ${MAX_CHECKPOINT_STORED_BYTES} bytes`);
        }
        return await this.checkpoints.create({ jobId, step, state });
    }

    /** A checkpoint the agent reported over its control channel: the only kind that can be continued from. */
    async report(jobId: string, raw: unknown, context: CheckpointContext = {}): Promise<AgentJobCheckpoint | null> {
        const normalized = normalizeCheckpoint(raw);
        if (!normalized.ok) return null;
        const value = normalized.value;
        const checkpoint = { version: value.version, step: value.step, summary: value.summary, changed: value.changed, messages: value.messages, used: value.used };
        // One row has a budget: the oldest turns go first, never the prompt or the task.
        while (Buffer.byteLength(JSON.stringify(checkpoint), 'utf8') > MAX_CHECKPOINT_STORED_BYTES && checkpoint.messages.length > 2) {
            const victim = checkpoint.messages[2];
            let drop = 1;
            if (Array.isArray(victim?.tool_calls) || victim?.role === 'tool') {
                while (checkpoint.messages[2 + drop]?.role === 'tool') drop += 1;
            }
            checkpoint.messages.splice(2, drop);
        }
        return await this.record(jobId, value.step, {
            checkpointVersion: CHECKPOINT_VERSION,
            summary: value.summary,
            changed: value.changed,
            checkpoint,
            ...(context.baseSha ? { baseSha: context.baseSha } : {}),
            ...(context.repository ? { repository: context.repository } : {}),
        });
    }

    async list(jobId: string): Promise<AgentJobCheckpoint[]> {
        return await this.checkpoints.listForJob(jobId);
    }

    async latest(jobId: string): Promise<AgentJobCheckpoint | null> {
        const rows = await this.checkpoints.listForJob(jobId);
        return rows.at(-1) ?? null;
    }

    async get(jobId: string, checkpointId: string): Promise<AgentJobCheckpoint> {
        const rows = await this.checkpoints.listForJob(jobId);
        const found = rows.find((row) => row.id === checkpointId);
        if (!found) throw new NotFoundException(`Checkpoint ${checkpointId} does not belong to job ${jobId}`);
        return found;
    }

    /**
     * The checkpoint a run may continue from, or a clear refusal. The caller repeats the same check when it hands the
     * payload to the worker: a run that changed the base revision in between must not resume on old reasoning.
     */
    async forResume(
        jobId: string,
        checkpointId: string,
        job: { repositoryFullName: string; baseSha?: string | null },
    ): Promise<{ checkpoint: AgentJobCheckpoint; envelope: ReturnType<typeof resumeEnvelope> }> {
        const checkpoint = await this.get(jobId, checkpointId);
        const problem = resumeProblem(checkpoint, job);
        if (problem) throw new BadRequestException(problem);
        const normalized = normalizeCheckpoint({ ...(checkpoint.state.checkpoint as Record<string, unknown>), summary: checkpoint.state.summary, changed: checkpoint.state.changed });
        if (!normalized.ok) throw new BadRequestException(`This checkpoint cannot be resumed: ${normalized.reason}`);
        return { checkpoint, envelope: resumeEnvelope(normalized.value) };
    }
}
