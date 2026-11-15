import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { actorLabel } from '@/core/auth/principal';
import type { AgentDocumentRow } from '@/config/drizzle/schema';
import { DocumentsRepository } from './documents.repository';

const MAX_BYTES = 2_000_000;

export interface DocumentView {
    id: string;
    kind: string;
    scope: string;
    key: string;
    version: number;
    data: Record<string, unknown>;
    createdBy: string | null;
    createdAt: string;
    updatedAt: string;
}

export const documentView = (row: AgentDocumentRow): DocumentView => ({
    id: row.id,
    kind: row.kind,
    scope: row.scope,
    key: row.key,
    version: row.version,
    data: row.data,
    createdBy: row.createdBy ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
});

/** Versioned JSON definitions (harness specs, workflows, skills, prompts, evals, templates). */
@Injectable()
export class DocumentsService {
    constructor(private readonly repository: DocumentsRepository) {}

    async list(kind?: string, scope?: string): Promise<DocumentView[]> {
        return (await this.repository.list(kind?.trim(), scope?.trim())).map(documentView);
    }

    async get(kind: string, scope: string, key: string, version?: number): Promise<DocumentView> {
        const row = await this.repository.find(kind, scope, key, version);
        if (!row) throw new NotFoundException(`No ${kind} document named “${key}” in ${scope}`);
        return documentView(row);
    }

    async versions(kind: string, scope: string, key: string): Promise<DocumentView[]> {
        return (await this.repository.versions(kind, scope, key)).map(documentView);
    }

    async put(kind: string, scope: string, key: string, data: Record<string, unknown>): Promise<DocumentView> {
        const bytes = Buffer.byteLength(JSON.stringify(data), 'utf8');
        if (bytes > MAX_BYTES) throw new BadRequestException(`The document is ${bytes} bytes; the limit is ${MAX_BYTES}`);
        const version = await this.repository.nextVersion(kind, scope, key);
        return documentView(await this.repository.insert({ kind, scope, key, version, data, createdBy: actorLabel() }));
    }

    async remove(kind: string, scope: string, key: string): Promise<number> {
        return await this.repository.remove(kind, scope, key);
    }
}
