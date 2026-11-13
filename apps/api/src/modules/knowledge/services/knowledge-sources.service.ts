import { randomUUID } from 'node:crypto';
import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { validateConfig, type ConfigField } from '@agent-platform/plugin-sdk';
import type { AgentKnowledgeSourceRow } from '@/config/drizzle/schema';
import { sanitizeError } from '@/core/agent-runtime/utils/redaction';
import { KnowledgeRepository } from '../repositories/knowledge.repository';
import { chunkDocument, MAX_DOC_CHARS } from '../utils/chunker';
import { createHash } from 'node:crypto';
import { parseWebConfig } from '../utils/web-source';
import { KnowledgePluginsService, modesOf } from './knowledge-plugins.service';
import { KnowledgeSyncService } from './knowledge-sync.service';

type ConfigValue = string | number | boolean | string[];
type StoredConfig = Record<string, ConfigValue>;

export interface CreateSourceInput {
    scope: string;
    name: string;
    kind: 'text' | 'web' | 'plugin';
    plugin?: string;
    config: StoredConfig;
    intervalHours: number;
    live: boolean;
}

export interface UpdateSourceInput {
    id: string;
    name?: string;
    config?: StoredConfig;
    intervalHours?: number;
    live?: boolean;
    enabled?: boolean;
}

/** Creating, changing and removing sources and the pages written into text sources. */
@Injectable()
export class KnowledgeSourcesService {
    private readonly logger = new Logger(KnowledgeSourcesService.name);

    constructor(
        private readonly repo: KnowledgeRepository,
        private readonly plugins: KnowledgePluginsService,
        private readonly sync: KnowledgeSyncService,
    ) {}

    /** Validated, normalised settings for a source (throws BadRequest with a message a person can act on). */
    private async normalizeConfig(kind: string, pluginId: string | null, config: StoredConfig, live: boolean): Promise<StoredConfig> {
        if (kind === 'text') return {};
        if (kind === 'web') {
            try {
                const web = parseWebConfig(config);
                return { urls: web.urls, ...(web.sitemap ? { sitemap: web.sitemap } : {}), maxPages: web.maxPages, sameHost: web.sameHostOnly };
            } catch (error) {
                throw new BadRequestException(error instanceof Error ? error.message : 'Invalid web source');
            }
        }
        const plugin = pluginId ? this.plugins.find(pluginId) : null;
        if (!plugin) throw new BadRequestException(`"${pluginId ?? ''}" is not an installed knowledge plugin`);
        const modes = modesOf(plugin);
        if (live && !modes.includes('live')) throw new BadRequestException('This plugin does not support live mode');
        if (!live && !modes.includes('index')) throw new BadRequestException('This plugin only supports live mode');
        const fields: readonly ConfigField[] = plugin.manifest.sourceConfig ?? [];
        const result = validateConfig(fields, config);
        if (!result.ok) throw new BadRequestException(result.issues.map((issue) => `${issue.key}: ${issue.message}`).join('; '));
        const secrets = new Set(fields.filter((field) => field.type === 'secret').map((field) => field.key));
        const out: StoredConfig = {};
        for (const [key, value] of Object.entries(result.values)) if (value !== undefined && !secrets.has(key)) out[key] = value;
        return out;
    }

    async create(input: CreateSourceInput): Promise<AgentKnowledgeSourceRow> {
        const kind = input.kind;
        let pluginId: string | null = null;
        if (kind === 'plugin') {
            pluginId = input.plugin?.trim() ?? '';
            if (!pluginId || !this.plugins.find(pluginId)) throw new BadRequestException(`"${pluginId}" is not an installed knowledge plugin`);
            if (!(await this.plugins.isEnabled(pluginId))) throw new BadRequestException('Enable this plugin on the Plugins page first');
        }
        const live = kind === 'plugin' && input.live;
        const config = await this.normalizeConfig(kind, pluginId, input.config, live);
        const row = await this.repo.createSource({
            scope: input.scope.trim(),
            name: input.name.trim(),
            kind,
            plugin: pluginId,
            config,
            enabled: true,
            live,
            intervalHours: kind === 'text' || live ? 0 : input.intervalHours,
        });
        this.syncInBackground(row);
        return row;
    }

    async update(input: UpdateSourceInput): Promise<AgentKnowledgeSourceRow> {
        const row = await this.repo.findSource(input.id);
        if (!row) throw new NotFoundException('Unknown knowledge source');
        const live = row.kind === 'plugin' && input.live !== undefined ? input.live : row.live;
        const configGiven = input.config !== undefined && (Object.keys(input.config).length > 0 || row.kind === 'plugin');
        const config = configGiven || live !== row.live ? await this.normalizeConfig(row.kind, row.plugin, configGiven ? (input.config as StoredConfig) : (row.config as StoredConfig), live) : row.config;
        const updated = await this.repo.updateSource(row.id, {
            ...(input.name !== undefined ? { name: input.name.trim() } : {}),
            ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
            ...(input.intervalHours !== undefined && row.kind !== 'text' && !live ? { intervalHours: input.intervalHours } : {}),
            live,
            config,
        });
        if (!updated) throw new NotFoundException('Unknown knowledge source');
        if (live && !row.live) await this.clearIndex(row.id);
        if ((configGiven || live !== row.live) && updated.enabled) this.syncInBackground(updated);
        return updated;
    }

    private async clearIndex(sourceId: string): Promise<void> {
        const docs = await this.repo.docIndex(sourceId);
        await this.repo.deleteDocs([...docs.values()].map((doc) => doc.id));
    }

    remove(id: string): Promise<boolean> {
        return this.repo.deleteSource(id);
    }

    /** Add a page to a text source. */
    async addText(sourceId: string, title: string, body: string) {
        const source = await this.repo.findSource(sourceId);
        if (!source) throw new NotFoundException('Unknown knowledge source');
        if (source.kind !== 'text') throw new BadRequestException('Pages can only be written into a text source');
        const text = body.slice(0, MAX_DOC_CHARS);
        const cleanTitle = title.trim().slice(0, 200);
        return await this.repo.upsertDoc(
            sourceId,
            { uri: `text:${randomUUID()}`, title: cleanTitle, url: null, body: text, hash: createHash('sha256').update(`${cleanTitle}\n${text}`).digest('hex'), author: 'user' },
            chunkDocument(cleanTitle, text),
        );
    }

    private syncInBackground(source: AgentKnowledgeSourceRow): void {
        if (source.kind === 'text') return;
        void this.sync.syncSource(source.id).catch((error) => this.logger.warn(`First sync of "${source.name}" failed: ${sanitizeError(error)}`));
    }
}
