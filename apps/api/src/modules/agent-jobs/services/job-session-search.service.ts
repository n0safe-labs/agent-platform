import { Injectable } from '@nestjs/common';
import { and, desc, eq, ilike, or, sql } from 'drizzle-orm';
import { agentJobEvents, agentJobs } from '@/config/drizzle/schema';
import { DatabaseService } from '@/core/database/database.service';

export type SessionSearchKind = 'message' | 'tool' | 'error' | 'question' | 'event';

export type SessionSearchHit = {
    jobId: string;
    jobTitle: string | null;
    sourceRef: string;
    repositoryFullName: string;
    state: string;
    role: string;
    eventId: string;
    seq: number;
    type: string;
    level: string;
    kind: SessionSearchKind;
    message: string;
    snippet: string;
    at: string;
    toolCallId: string | null;
};

export type SessionSearchInput = {
    query: string;
    repositoryFullName?: string;
    role?: string;
    state?: string;
    limit: number;
};

const likeTerm = (query: string): string => `%${query.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;

const textOf = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value : undefined);
const clip = (text: string, max = 240): string => (text.length > max ? `${text.slice(0, max)}…` : text);

const kindOf = (type: string, level: string): SessionSearchKind =>
    level === 'error' ? 'error' : type.startsWith('agent.tool') ? 'tool' : type.includes('question') ? 'question' : type.startsWith('agent.turn') || type.startsWith('agent.reasoning') ? 'message' : 'event';

/**
 * Global search inside job sessions: messages, tool names and errors, grouped by job. Bounded on purpose — one
 * `ILIKE` over the event text with a hard limit — so a large installation never pages through every event.
 */
@Injectable()
export class JobSessionSearchService {
    constructor(private readonly database: DatabaseService) {}

    private get db() {
        return this.database.db;
    }

    async search(input: SessionSearchInput): Promise<{ query: string; hits: SessionSearchHit[]; total: number; limit: number; truncated: boolean }> {
        const query = input.query.trim();
        if (query.length < 2) return { query, hits: [], total: 0, limit: input.limit, truncated: false };
        const pattern = likeTerm(query);
        const conditions = [or(ilike(agentJobEvents.message, pattern), sql`${agentJobEvents.payload}::text ilike ${pattern}`)];
        if (input.repositoryFullName) conditions.push(eq(agentJobs.repositoryFullName, input.repositoryFullName));
        if (input.role) conditions.push(eq(agentJobs.role, input.role));
        if (input.state) conditions.push(eq(agentJobs.state, input.state as never));

        const rows = await this.db
            .select({
                jobId: agentJobs.id,
                jobTitle: agentJobs.issueTitle,
                sourceRef: agentJobs.sourceScope,
                repositoryFullName: agentJobs.repositoryFullName,
                state: agentJobs.state,
                role: agentJobs.role,
                issueNumber: agentJobs.issueNumber,
                eventId: agentJobEvents.id,
                seq: agentJobEvents.seq,
                type: agentJobEvents.type,
                level: agentJobEvents.level,
                message: agentJobEvents.message,
                payload: agentJobEvents.payload,
                at: agentJobEvents.createdAt,
            })
            .from(agentJobEvents)
            .innerJoin(agentJobs, eq(agentJobEvents.jobId, agentJobs.id))
            .where(and(...conditions))
            .orderBy(desc(agentJobEvents.createdAt))
            .limit(input.limit);

        const hits = rows.map((row) => {
            const payload = row.payload ?? {};
            const payloadText = textOf(payload.output) ?? textOf(payload.input) ?? (Object.keys(payload).length ? JSON.stringify(payload) : undefined);
            const message = (row.message ?? textOf(payload.content) ?? textOf(payload.text) ?? textOf(payload.toolName) ?? payloadText ?? row.type).trim();
            return {
                jobId: row.jobId,
                jobTitle: row.jobTitle,
                sourceRef: `${row.sourceRef ?? row.repositoryFullName}#${row.issueNumber}`,
                repositoryFullName: row.repositoryFullName,
                state: row.state,
                role: row.role,
                eventId: row.eventId,
                seq: row.seq,
                type: row.type,
                level: row.level,
                kind: kindOf(row.type, row.level),
                message: clip(message, 4000),
                snippet: clip(message.replace(/\s+/g, ' ').trim()),
                at: row.at.toISOString(),
                toolCallId: textOf(payload.toolCallId) || null,
            };
        });
        return { query, hits, total: hits.length, limit: input.limit, truncated: hits.length >= input.limit };
    }
}
