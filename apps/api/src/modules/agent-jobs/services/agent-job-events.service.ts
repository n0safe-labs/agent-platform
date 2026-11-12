import { Injectable } from '@nestjs/common';
import { EventEmitter } from 'events';
import { AgentJobEventsRepository } from '../repositories/agent-job-events.repository';
import { redactObject, redactSecrets } from '@/core/agent-runtime/utils/redaction';

export type LiveAgentJobEvent = {
    id: string;
    seq: number;
    type: string;
    level: 'debug' | 'info' | 'warn' | 'error';
    message: string | null;
    payload: Record<string, unknown> | null;
    createdAt: string;
};

export interface RecordEventInput {
    level?: 'debug' | 'info' | 'warn' | 'error';
    message?: string;
    payload?: Record<string, unknown>;
}

const ANY_TOPIC = '__any__';

/**
 * Persisted lifecycle events plus a bounded in-memory fan-out for live
 * subscribers. Everything is redacted before it is stored or broadcast, so a
 * leaked worker token can never surface through the API or event stream.
 */
@Injectable()
export class AgentJobEventsService {
    private readonly emitter = new EventEmitter();

    constructor(private readonly repository: AgentJobEventsRepository) {
        this.emitter.setMaxListeners(500);
    }

    async record(jobId: string, type: string, input: RecordEventInput = {}): Promise<LiveAgentJobEvent> {
        const event = await this.repository.append(jobId, {
            type,
            level: input.level,
            message: input.message ? redactSecrets(input.message) : null,
            payload: input.payload ? (redactObject(input.payload) as Record<string, unknown>) : null,
        });

        const live: LiveAgentJobEvent = {
            id: event.id,
            seq: event.seq,
            type: event.type,
            level: event.level,
            message: event.message,
            payload: event.payload,
            createdAt: event.createdAt.toISOString(),
        };
        this.emitter.emit(this.topic(jobId), live);
        this.emitter.emit(ANY_TOPIC, { jobId, event: live });
        return live;
    }

    subscribe(jobId: string, listener: (event: LiveAgentJobEvent) => void): () => void {
        const topic = this.topic(jobId);
        this.emitter.on(topic, listener);
        return () => this.emitter.off(topic, listener);
    }

    /** Subscribe to every job's events (dashboard-wide SSE stream). */
    subscribeAll(listener: (update: { jobId: string; event: LiveAgentJobEvent }) => void): () => void {
        this.emitter.on(ANY_TOPIC, listener);
        return () => this.emitter.off(ANY_TOPIC, listener);
    }

    async history(jobId: string, afterSeq = 0, limit = 200, tail = false): Promise<LiveAgentJobEvent[]> {
        const events = await this.repository.list(jobId, afterSeq, limit, tail);
        return events.map((event) => ({
            id: event.id,
            seq: event.seq,
            type: event.type,
            level: event.level,
            message: event.message,
            payload: event.payload,
            createdAt: event.createdAt.toISOString(),
        }));
    }

    private topic(jobId: string): string {
        return `job:${jobId}`;
    }
}
