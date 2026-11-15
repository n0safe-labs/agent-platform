import { Injectable } from '@nestjs/common';
import { and, desc, eq, ilike, or, sql } from 'drizzle-orm';
import { agentDocuments, agentJobs, agentKnowledgeDocs, agentKnowledgeSources } from '@/config/drizzle/schema';
import { DatabaseService } from '@/core/database/database.service';
import { groupSearchHits, totalHits } from './search.group';
import { snippetOf, type SearchHit } from './search.types';

/** `%` and `_` are wildcards in `ilike`: a search for them means the literal character. */
const likeTerm = (query: string): string => `%${query.replace(/[\\%_]/g, (character) => `\\${character}`)}%`;

/**
 * Global search over the three things the dashboard owns: agent jobs, workflow definitions and knowledge notes.
 *
 * Deliberately simple: bounded `ILIKE` over indexed columns with a hard `LIMIT` per kind. No full-text index, no
 * cross-database index, no search engine to keep in sync. Large installations should move this to a dedicated index.
 */
@Injectable()
export class SearchService {
    constructor(private readonly database: DatabaseService) {}

    private get db() {
        return this.database.db;
    }

    async search(input: { query: string; limit: number }) {
        const query = input.query.trim();
        if (query.length < 2) return { query, groups: groupSearchHits([], input.limit), total: 0 };
        const pattern = likeTerm(query);
        // Three independent bounded reads: a slow or huge table cannot hold the other groups hostage.
        const [jobs, workflows, notes] = await Promise.all([
            this.searchJobs(pattern, input.limit),
            this.searchWorkflows(pattern, input.limit),
            this.searchNotes(pattern, input.limit),
        ]);
        const groups = groupSearchHits([...jobs, ...workflows, ...notes], input.limit);
        return { query, groups, total: totalHits(groups) };
    }

    private async searchJobs(pattern: string, limit: number): Promise<SearchHit[]> {
        const rows = await this.db
            .select({
                id: agentJobs.id,
                title: agentJobs.issueTitle,
                repository: agentJobs.repositoryFullName,
                issueNumber: agentJobs.issueNumber,
                failure: agentJobs.failureMessage,
                result: agentJobs.resultSummary,
                prompt: agentJobs.prompt,
                updatedAt: agentJobs.updatedAt,
            })
            .from(agentJobs)
            .where(
                or(
                    ilike(agentJobs.issueTitle, pattern),
                    ilike(agentJobs.repositoryFullName, pattern),
                    ilike(agentJobs.sourceScope, pattern),
                    sql`${agentJobs.issueNumber}::text ilike ${pattern}`,
                ),
            )
            .orderBy(desc(agentJobs.updatedAt))
            .limit(limit);
        return rows.map((row) => ({
            id: row.id,
            kind: 'job',
            title: row.title ?? `${row.repository}#${row.issueNumber}`,
            snippet: snippetOf(row.failure ?? row.result ?? row.prompt ?? row.repository),
            link: `/jobs/${row.id}`,
            updatedAt: row.updatedAt.toISOString(),
        }));
    }

    private async searchWorkflows(pattern: string, limit: number): Promise<SearchHit[]> {
        // Versions of one document share a key: read a small window, then keep the newest per scope+key.
        const rows = await this.db
            .select({ id: agentDocuments.id, scope: agentDocuments.scope, key: agentDocuments.key, data: agentDocuments.data, updatedAt: agentDocuments.updatedAt })
            .from(agentDocuments)
            .where(
                and(
                    eq(agentDocuments.kind, 'workflow'),
                    or(
                        ilike(agentDocuments.key, pattern),
                        sql`${agentDocuments.data}->>'name' ilike ${pattern}`,
                        sql`${agentDocuments.data}->>'description' ilike ${pattern}`,
                    ),
                ),
            )
            .orderBy(desc(agentDocuments.updatedAt))
            .limit(Math.min(80, limit * 4));
        const seen = new Set<string>();
        const hits: SearchHit[] = [];
        for (const row of rows) {
            const key = `${row.scope}\u0000${row.key}`;
            if (seen.has(key)) continue;
            seen.add(key);
            const data = row.data as { name?: unknown; description?: unknown };
            hits.push({
                id: key,
                kind: 'workflow',
                title: String(data.name ?? row.key),
                snippet: snippetOf(String(data.description ?? row.key)),
                link: `/playbooks?kind=workflow&scope=${encodeURIComponent(row.scope)}&key=${encodeURIComponent(row.key)}`,
                updatedAt: row.updatedAt.toISOString(),
            });
            if (hits.length >= limit) break;
        }
        return hits;
    }

    private async searchNotes(pattern: string, limit: number): Promise<SearchHit[]> {
        const rows = await this.db
            .select({ id: agentKnowledgeDocs.id, title: agentKnowledgeDocs.title, body: agentKnowledgeDocs.body, scope: agentKnowledgeSources.scope, updatedAt: agentKnowledgeDocs.updatedAt })
            .from(agentKnowledgeDocs)
            .innerJoin(agentKnowledgeSources, eq(agentKnowledgeSources.id, agentKnowledgeDocs.sourceId))
            .where(and(eq(agentKnowledgeSources.kind, 'text'), or(ilike(agentKnowledgeDocs.title, pattern), ilike(agentKnowledgeDocs.body, pattern))))
            .orderBy(desc(agentKnowledgeDocs.updatedAt))
            .limit(limit);
        return rows.map((row) => ({
            id: row.id,
            kind: 'note',
            title: row.title,
            snippet: snippetOf(row.body),
            link: `/knowledge?tab=notes&scope=${encodeURIComponent(row.scope)}`,
            updatedAt: row.updatedAt.toISOString(),
        }));
    }
}
