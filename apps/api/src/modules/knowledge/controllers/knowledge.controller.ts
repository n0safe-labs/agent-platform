import { Controller, NotFoundException } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { knowledgeContract } from '@agent-platform/api-contracts';
import { actorLabel } from '@/core/auth/principal';
import { RequireRole } from '@/core/auth/decorators';
import type { AgentKnowledgeSourceRow } from '@/config/drizzle/schema';
import { KnowledgeService } from '../knowledge.service';
import { KnowledgeRepository } from '../repositories/knowledge.repository';
import { KnowledgePluginsService, modesOf } from '../services/knowledge-plugins.service';
import { KnowledgeSourcesService } from '../services/knowledge-sources.service';
import { KnowledgeSyncService } from '../services/knowledge-sync.service';
import { RepoFreshnessService } from '../repo-freshness.service';

const STATUSES = ['idle', 'syncing', 'error'] as const;

const docView = (row: { id: string; sourceId: string; uri: string; title: string; url: string | null; chars: number; author?: string | null; updatedAt: Date }) => ({
    id: row.id,
    sourceId: row.sourceId,
    uri: row.uri,
    title: row.title,
    url: row.url,
    chars: row.chars,
    author: row.author ?? null,
    updatedAt: row.updatedAt.toISOString(),
});

/** Knowledge sources. Everyone signed in can look and search; only administrators change anything. */
@Controller()
export class KnowledgeController {
    constructor(
        private readonly repo: KnowledgeRepository,
        private readonly plugins: KnowledgePluginsService,
        private readonly sources: KnowledgeSourcesService,
        private readonly sync: KnowledgeSyncService,
        private readonly knowledge: KnowledgeService,
        private readonly freshness: RepoFreshnessService,
    ) {}

    private view(row: AgentKnowledgeSourceRow, counts: { docs: number; chunks: number } = { docs: 0, chunks: 0 }) {
        const status = (STATUSES as readonly string[]).includes(row.status) ? (row.status as (typeof STATUSES)[number]) : 'idle';
        return {
            id: row.id,
            scope: row.scope,
            name: row.name,
            kind: row.kind as 'text' | 'web' | 'plugin',
            plugin: row.plugin,
            config: row.config,
            enabled: row.enabled,
            live: row.live,
            status,
            error: row.error,
            docCount: counts.docs,
            chunkCount: counts.chunks,
            intervalHours: row.intervalHours,
            lastSyncAt: row.lastSyncAt ? row.lastSyncAt.toISOString() : null,
            createdAt: row.createdAt.toISOString(),
        };
    }

    private async viewOne(row: AgentKnowledgeSourceRow) {
        return this.view(row, (await this.repo.counts()).get(row.id));
    }

    @Implement(knowledgeContract.overview)
    overview() {
        return implement(knowledgeContract.overview).handler(async () => {
            const [rows, counts] = await Promise.all([this.repo.listSources(), this.repo.counts()]);
            const plugins = await Promise.all(
                this.plugins.all().map(async (plugin) => {
                    const manifest = plugin.manifest;
                    const enabled = await this.plugins.isEnabled(manifest.id);
                    return {
                        id: manifest.id,
                        name: manifest.name,
                        description: manifest.description,
                        enabled,
                        ready: enabled ? await this.plugins.ready(manifest.id) : false,
                        modes: modesOf(plugin),
                        sourceConfig: manifest.sourceConfig ?? [],
                    };
                }),
            );
            return { sources: rows.map((row) => this.view(row, counts.get(row.id))), plugins };
        });
    }

    @RequireRole('admin')
    @Implement(knowledgeContract.createSource)
    createSource() {
        return implement(knowledgeContract.createSource).handler(async ({ input }) => {
            const row = await this.sources.create({ ...input, config: input.config });
            return { source: await this.viewOne(row) };
        });
    }

    @RequireRole('admin')
    @Implement(knowledgeContract.updateSource)
    updateSource() {
        return implement(knowledgeContract.updateSource).handler(async ({ input }) => {
            const row = await this.sources.update(input);
            return { source: await this.viewOne(row) };
        });
    }

    @RequireRole('admin')
    @Implement(knowledgeContract.removeSource)
    removeSource() {
        return implement(knowledgeContract.removeSource).handler(async ({ input }) => ({ removed: await this.sources.remove(input.id) }));
    }

    @RequireRole('admin')
    @Implement(knowledgeContract.syncSource)
    syncSource() {
        return implement(knowledgeContract.syncSource).handler(async ({ input }) => ({ source: await this.viewOne(await this.sync.syncSource(input.id)) }));
    }

    @Implement(knowledgeContract.docs)
    docs() {
        return implement(knowledgeContract.docs).handler(async ({ input }) => ({ docs: (await this.repo.listDocs(input.sourceId, input.limit)).map(docView) }));
    }

    @RequireRole('admin')
    @Implement(knowledgeContract.addText)
    addText() {
        return implement(knowledgeContract.addText).handler(async ({ input }) => ({ doc: docView(await this.sources.addText(input.sourceId, input.title, input.body)) }));
    }

    @RequireRole('admin')
    @Implement(knowledgeContract.removeDoc)
    removeDoc() {
        return implement(knowledgeContract.removeDoc).handler(async ({ input }) => {
            if (!(await this.repo.findDoc(input.id))) throw new NotFoundException('Unknown page');
            return { removed: await this.repo.deleteDoc(input.id) };
        });
    }

    @Implement(knowledgeContract.notesOverview)
    notesOverview() {
        return implement(knowledgeContract.notesOverview).handler(async ({ input }) => await this.knowledge.notesOverview(input));
    }

    @RequireRole('admin')
    @Implement(knowledgeContract.notesRename)
    notesRename() {
        return implement(knowledgeContract.notesRename).handler(async ({ input }) => ({ page: await this.knowledge.notesRename(input) }));
    }

    @Implement(knowledgeContract.notesPage)
    notesPage() {
        return implement(knowledgeContract.notesPage).handler(async ({ input }) => {
            const page = await this.knowledge.notesPage(input);
            if (!page) throw new NotFoundException('Unknown note');
            return { page };
        });
    }

    @RequireRole('admin')
    @Implement(knowledgeContract.notesWrite)
    notesWrite() {
        return implement(knowledgeContract.notesWrite).handler(async ({ input }) => await this.knowledge.notesWrite({ ...input, actor: actorLabel() }));
    }

    @RequireRole('admin')
    @Implement(knowledgeContract.notesRemove)
    notesRemove() {
        return implement(knowledgeContract.notesRemove).handler(async ({ input }) => ({ removed: await this.knowledge.notesRemove(input) }));
    }

    @Implement(knowledgeContract.search)
    search() {
        return implement(knowledgeContract.search).handler(async ({ input }) => {
            const scopes = input.scopes?.length ? ['global', ...input.scopes] : input.scope ? ['global', input.scope] : (await this.repo.listSources()).map((source) => source.scope);
            return {
                hits: await this.knowledge.search({
                    scopes: [...new Set(scopes)],
                    query: input.query,
                    limit: input.limit,
                    ...(input.sourceIds?.length ? { sourceIds: input.sourceIds } : {}),
                    ...(input.kinds?.length ? { kinds: input.kinds } : {}),
                }),
            };
        });
    }

    @Implement(knowledgeContract.syncHistory)
    syncHistory() {
        return implement(knowledgeContract.syncHistory).handler(async ({ input }) => ({
            events: (await this.repo.listSyncEvents(input)).map((event) => ({
                id: event.id,
                sourceId: event.sourceId,
                sourceName: event.sourceName,
                scope: event.scope,
                status: event.status === 'ok' ? ('ok' as const) : ('error' as const),
                error: event.error,
                at: event.at.toISOString(),
            })),
        }));
    }

    @Implement(knowledgeContract.freshness)
    freshnessStatus() {
        return implement(knowledgeContract.freshness).handler(async ({ input }) => await this.freshness.freshnessOf(input.project));
    }

    @RequireRole('admin')
    @Implement(knowledgeContract.promoteMemory)
    promoteMemory() {
        return implement(knowledgeContract.promoteMemory).handler(async ({ input }) => await this.knowledge.promoteMemory({ ...input, actor: actorLabel() }));
    }
}
