import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { DatabaseService } from '@/core/database/database.service';
import { agentDocuments, type AgentDocumentRow } from '@/config/drizzle/schema';

@Injectable()
export class DocumentsRepository {
    constructor(private readonly databaseService: DatabaseService) {}

    private get db() {
        return this.databaseService.db;
    }

    async list(kind?: string, scope?: string): Promise<AgentDocumentRow[]> {
        const filters = [
            ...(kind ? [eq(agentDocuments.kind, kind)] : []),
            ...(scope ? [eq(agentDocuments.scope, scope)] : []),
            // Only the current version of each address.
            sql`${agentDocuments.version} = (select max(d.version) from agent_documents d where d.kind = ${agentDocuments.kind} and d.scope = ${agentDocuments.scope} and d.key = ${agentDocuments.key})`,
        ];
        return await this.db.select().from(agentDocuments).where(and(...filters)).orderBy(desc(agentDocuments.updatedAt)).limit(500);
    }

    async find(kind: string, scope: string, key: string, version?: number): Promise<AgentDocumentRow | null> {
        const [row] = await this.db
            .select()
            .from(agentDocuments)
            .where(and(eq(agentDocuments.kind, kind), eq(agentDocuments.scope, scope), eq(agentDocuments.key, key), ...(version ? [eq(agentDocuments.version, version)] : [])))
            .orderBy(desc(agentDocuments.version))
            .limit(1);
        return row ?? null;
    }

    async versions(kind: string, scope: string, key: string): Promise<AgentDocumentRow[]> {
        return await this.db
            .select()
            .from(agentDocuments)
            .where(and(eq(agentDocuments.kind, kind), eq(agentDocuments.scope, scope), eq(agentDocuments.key, key)))
            .orderBy(desc(agentDocuments.version));
    }

    async insert(values: { kind: string; scope: string; key: string; version: number; data: Record<string, unknown>; createdBy: string | null }): Promise<AgentDocumentRow> {
        const [row] = await this.db.insert(agentDocuments).values(values).returning();
        return row!;
    }

    async remove(kind: string, scope: string, key: string): Promise<number> {
        const rows = await this.db.delete(agentDocuments).where(and(eq(agentDocuments.kind, kind), eq(agentDocuments.scope, scope), eq(agentDocuments.key, key))).returning({ id: agentDocuments.id });
        return rows.length;
    }

    /** Used by the service to pick the next immutable version (the unique index is the final guard). */
    async nextVersion(kind: string, scope: string, key: string): Promise<number> {
        const [row] = await this.db.select({ version: sql<number>`coalesce(max(${agentDocuments.version}), 0)::int` }).from(agentDocuments).where(and(eq(agentDocuments.kind, kind), eq(agentDocuments.scope, scope), eq(agentDocuments.key, key)));
        return (row?.version ?? 0) + 1;
    }

    /** Every current document for a kind/scope without a 500-row ceiling, used by built-in registries. */
    async allVersions(kind: string, scope: string): Promise<AgentDocumentRow[]> {
        return await this.db.select().from(agentDocuments).where(and(eq(agentDocuments.kind, kind), eq(agentDocuments.scope, scope))).orderBy(asc(agentDocuments.key), asc(agentDocuments.version));
    }
}
