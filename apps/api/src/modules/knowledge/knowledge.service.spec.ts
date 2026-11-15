import { BadRequestException, NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { KnowledgeService } from './knowledge.service';

/** Just the repository surface the notes paths use. */
class FakeRepository {
    source: Record<string, any> | null = null;
    docs: Array<Record<string, any>> = [];
    private next = 0;

    async findSourceByName(scope: string, name: string): Promise<Record<string, any> | null> {
        return this.source && this.source.scope === scope && this.source.name === name ? this.source : null;
    }
    async createSource(input: Record<string, any>): Promise<Record<string, any>> {
        this.source = { id: 'source-notes', createdAt: new Date(), updatedAt: new Date(), ...input };
        return this.source;
    }
    async listDocs(sourceId: string, limit: number) {
        return this.docs.filter((doc) => doc.sourceId === sourceId).slice(0, limit);
    }
    async listNoteDocs(sourceId: string, options: { query?: string; limit: number; offset: number }) {
        const wanted = (options.query ?? '').toLowerCase();
        const matches = this.docs.filter((doc) => doc.sourceId === sourceId && (!wanted || `${doc.title}\n${doc.body}`.toLowerCase().includes(wanted)));
        return matches.slice(options.offset, options.offset + options.limit).map((doc) => ({ id: doc.id, title: doc.title, author: doc.author ?? null, updatedAt: doc.updatedAt, chars: doc.chars, preview: doc.body }));
    }
    async countNoteDocs(sourceId: string, query?: string) {
        const wanted = (query ?? '').toLowerCase();
        return this.docs.filter((doc) => doc.sourceId === sourceId && (!wanted || `${doc.title}\n${doc.body}`.toLowerCase().includes(wanted))).length;
    }
    async findDoc(id: string) {
        return this.docs.find((doc) => doc.id === id) ?? null;
    }
    async findDocByTitle(sourceId: string, title: string) {
        const wanted = title.trim().toLowerCase();
        return this.docs.find((doc) => doc.sourceId === sourceId && doc.title.toLowerCase() === wanted) ?? null;
    }
    async findDocByUri(sourceIds: string[], uri: string) {
        return this.docs.find((doc) => sourceIds.includes(doc.sourceId) && doc.uri === uri) ?? null;
    }
    async upsertDoc(sourceId: string, doc: Record<string, any>) {
        const found = this.docs.find((row) => row.sourceId === sourceId && row.uri === doc.uri);
        if (found) {
            Object.assign(found, { title: doc.title, body: doc.body, chars: doc.body.length, updatedAt: new Date() });
            return found;
        }
        const row = { id: `doc-${++this.next}`, sourceId, author: doc.author ?? null, chars: doc.body.length, updatedAt: new Date(), ...doc };
        this.docs.push(row);
        return row;
    }
    async deleteDoc(id: string) {
        const before = this.docs.length;
        this.docs = this.docs.filter((doc) => doc.id !== id);
        return before !== this.docs.length;
    }
}

const scope = 'github:acme/api';
const service = (repo: FakeRepository) => new KnowledgeService(repo as never, {} as never);
const page = (overrides: Record<string, any>) => ({ id: 'doc-agent', sourceId: 'source-notes', uri: 'text:agent', title: 'Setup', url: null, body: 'Original', hash: 'h', chars: 8, author: 'agent:job-1', updatedAt: new Date('2026-01-01T00:00:00Z'), ...overrides });

describe('project notes', () => {
    it('records a page written by a person as a person, not an agent', async () => {
        const repo = new FakeRepository();
        const result = await service(repo).notesWrite({ scope, mode: 'create', title: 'Deploying', body: 'Run make deploy', actor: 'alice' });
        expect(result).toMatchObject({ title: 'Deploying', action: 'created' });
        expect(repo.docs[0]).toMatchObject({ author: 'user', body: 'Run make deploy' });
    });

    it('refuses a duplicate title and a replace of a page that does not exist', async () => {
        const repo = new FakeRepository();
        const notes = service(repo);
        await notes.notesWrite({ scope, mode: 'create', title: 'Setup', body: 'One', actor: 'alice' });
        await expect(notes.notesWrite({ scope, mode: 'create', title: 'Setup', body: 'Two', actor: 'alice' })).rejects.toBeInstanceOf(BadRequestException);
        await expect(notes.notesWrite({ scope, mode: 'replace', page: 'Missing', body: 'Two', actor: 'alice' })).rejects.toBeInstanceOf(BadRequestException);
        await expect(notes.notesWrite({ scope: 'global', mode: 'create', title: 'Setup', body: 'Two', actor: 'alice' })).rejects.toBeInstanceOf(BadRequestException);
    });

    it('lets a person append to and replace a page an agent wrote, without an Agent note header', async () => {
        const repo = new FakeRepository();
        repo.source = { id: 'source-notes', scope, name: 'Project notes', kind: 'text', enabled: true };
        repo.docs = [page({})];
        const notes = service(repo);
        await notes.notesWrite({ scope, mode: 'append', page: 'Setup', body: 'More', actor: 'alice' });
        expect(repo.docs[0]!.body).toBe('Original\n\nMore');
        await notes.notesWrite({ scope, mode: 'replace', page: 'Setup', body: 'Rewritten', actor: 'alice' });
        expect(repo.docs[0]).toMatchObject({ body: 'Rewritten', author: 'agent:job-1' });
    });

    it('lists previews and refuses to remove a page of another source', async () => {
        const repo = new FakeRepository();
        repo.source = { id: 'source-notes', scope, name: 'Project notes', kind: 'text', enabled: true };
        repo.docs = [page({ body: 'Line one\n\n  line two' }), page({ id: 'doc-other', sourceId: 'source-wiki', uri: 'text:other' })];
        const notes = service(repo);
        const overview = await notes.notesOverview({ scope, limit: 50, offset: 0 });
        expect(overview.source).toMatchObject({ id: 'source-notes', name: 'Project notes', scope });
        expect(overview.pages[0]).toMatchObject({ preview: 'Line one line two', author: 'agent:job-1' });
        expect(overview.total).toBe(1);
        await expect(notes.notesRemove({ scope, id: 'doc-other' })).rejects.toBeInstanceOf(NotFoundException);
        await expect(notes.notesRemove({ scope, id: 'doc-agent' })).resolves.toBe(true);
        expect(repo.docs).toHaveLength(1);
    });

    it('renames a page, refusing a title another page already uses', async () => {
        const repo = new FakeRepository();
        repo.source = { id: 'source-notes', scope, name: 'Project notes', kind: 'text', enabled: true };
        repo.docs = [page({}), page({ id: 'doc-two', uri: 'text:two', title: 'Deploy' })];
        const notes = service(repo);
        await expect(notes.notesRename({ scope, id: 'doc-agent', title: 'deploy' })).rejects.toBeInstanceOf(BadRequestException);
        await expect(notes.notesRename({ scope, id: 'missing', title: 'Fresh' })).rejects.toBeInstanceOf(NotFoundException);
        await expect(notes.notesRename({ scope, id: 'doc-agent', title: 'Setup guide' })).resolves.toMatchObject({ id: 'doc-agent', title: 'Setup guide' });
        expect(repo.docs.find((doc) => doc.id === 'doc-agent')).toMatchObject({ title: 'Setup guide', body: 'Original', author: 'agent:job-1' });
    });

    it('searches the notes and pages them, never reading past the 200-page cap', async () => {
        const repo = new FakeRepository();
        repo.source = { id: 'source-notes', scope, name: 'Project notes', kind: 'text', enabled: true };
        repo.docs = [
            page({ id: 'doc-1', uri: 'text:1', title: 'Deploying', body: 'staging deploy steps' }),
            page({ id: 'doc-2', uri: 'text:2', title: 'Rollback', body: 'undo a deploy' }),
            page({ id: 'doc-3', uri: 'text:3', title: 'DNS', body: 'names and records' }),
        ];
        const notes = service(repo);
        const first = await notes.notesOverview({ scope, query: 'deploy', limit: 1, offset: 0 });
        expect(first.total).toBe(2);
        expect(first.pages.map((entry) => entry.id)).toEqual(['doc-1']);
        const second = await notes.notesOverview({ scope, query: 'deploy', limit: 1, offset: 1 });
        expect(second.pages.map((entry) => entry.id)).toEqual(['doc-2']);
        const past = await notes.notesOverview({ scope, limit: 50, offset: 200 });
        expect(past.pages).toEqual([]);
        expect((await notes.notesOverview({ scope, query: 'nothing', limit: 50, offset: 0 })).total).toBe(0);
    });
});
