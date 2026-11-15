import { describe, expect, it, vi } from 'vitest';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { BUILTIN_PLAYBOOKS } from './utils/builtin-playbooks';
import { PlaybooksService } from './playbooks.service';
import { playbookView } from './playbooks.controller';

const ID = '11111111-1111-1111-1111-111111111111';

function build(rows: any[] = []) {
    const store = [...rows];
    const repository = {
        list: vi.fn(async (scopes?: string[]) => store.filter((r) => !scopes || scopes.includes(r.scope))),
        find: vi.fn(async (id: string) => store.find((r) => r.id === id) ?? null),
        findBySlug: vi.fn(async (slug: string) => store.find((r) => r.slug === slug) ?? null),
        insert: vi.fn(async (values: any) => {
            const row = { id: `${store.length + 2}`.padStart(36, '0'), createdAt: new Date(), updatedAt: new Date(), ...values };
            store.push(row);
            return row;
        }),
        update: vi.fn(async (id: string, values: any) => {
            const row = store.find((r) => r.id === id);
            Object.assign(row, values);
            return row;
        }),
        updateBySlug: vi.fn(async (slug: string, values: any) => {
            Object.assign(store.find((r) => r.slug === slug), values);
        }),
        remove: vi.fn(async () => undefined),
    };
    const reviews = { request: vi.fn(async () => ({ job: { id: 'job-1' }, created: true })) };
    return { service: new PlaybooksService(repository as any, reviews as any), repository, reviews, store };
}

const custom = (over: any = {}) => ({
    id: ID,
    slug: 'mine',
    name: 'Mine',
    description: '',
    category: 'General',
    icon: null,
    mode: 'review',
    instruction: 'Review {{pr}} {{note|default:none}}',
    variables: [
        { key: 'pr', label: 'PR', type: 'pull_request', required: true, default: null, options: [], help: '' },
        { key: 'note', label: 'Note', type: 'text', required: false, default: null, options: [], help: '' },
    ],
    targetVariable: 'pr',
    environmentVariable: null,
    scope: 'global',
    builtin: false,
    enabled: true,
    version: 0,
    createdBy: 'sam',
    createdAt: new Date(),
    updatedAt: new Date(),
    ...over,
});

describe('seeding', () => {
    it('inserts the built-ins once and is idempotent', async () => {
        const b = build();
        expect(await b.service.seed()).toEqual({ inserted: BUILTIN_PLAYBOOKS.length, updated: 0 });
        expect(await b.service.seed()).toEqual({ inserted: 0, updated: 0 });
        expect(b.store).toHaveLength(BUILTIN_PLAYBOOKS.length);
    });
});

describe('run', () => {
    it('renders, maps to a ReviewRequest and returns the job', async () => {
        const b = build([custom()]);
        const out = await b.service.run({ playbookId: ID, variables: { pr: 'acme/shop#9', note: 'auth' }, actor: 'sam' });
        expect(out).toEqual({ jobId: 'job-1', created: true });
        expect(b.reviews.request).toHaveBeenCalledWith({ repository: 'acme/shop', target: { type: 'pull_request', number: 9 }, mode: 'review', instruction: 'Review acme/shop#9 auth' }, 'sam');
    });
    it('names the missing variables and starts nothing', async () => {
        const b = build([custom()]);
        await expect(b.service.run({ playbookId: ID, variables: {}, actor: 'sam' })).rejects.toThrow('Missing: PR');
        expect(b.reviews.request).not.toHaveBeenCalled();
    });
    it('refuses a disabled or unknown playbook', async () => {
        await expect(build([custom({ enabled: false })]).service.run({ playbookId: ID, variables: {}, actor: 's' })).rejects.toBeInstanceOf(BadRequestException);
        await expect(build().service.run({ playbookId: ID, variables: {}, actor: 's' })).rejects.toThrow('does not exist');
    });
    it('previews the same text', async () => {
        const b = build([custom()]);
        expect(await b.service.render(ID, { pr: 'a/b#1' })).toEqual({ instruction: 'Review a/b#1 none', missing: [] });
        expect((await b.service.render(ID, {})).missing).toEqual(['pr']);
    });
});

describe('management', () => {
    const input = {
        name: 'Check',
        description: '',
        category: 'General',
        icon: null,
        mode: 'review' as const,
        instruction: 'Look at {{pr}}',
        variables: [{ key: 'pr', label: 'PR', type: 'pull_request' as const, required: true, default: null, options: [], help: '' }],
        targetVariable: 'pr',
        environmentVariable: null,
        scope: 'global',
        enabled: true,
    };
    it('creates with a unique slug and refuses unknown template keys', async () => {
        const b = build();
        expect((await b.service.create(input, 'sam')).slug).toBe('check');
        expect((await b.service.create(input, 'sam')).slug).toBe('check-2');
        await expect(b.service.create({ ...input, instruction: 'Look at {{nope}}' }, 'sam')).rejects.toThrow('Unknown variable');
        await expect(b.service.create({ ...input, slug: 'check' }, 'sam')).rejects.toBeInstanceOf(ConflictException);
    });
    it('does not edit or delete built-ins but duplicates them', async () => {
        const b = build([custom({ builtin: true, version: 1 })]);
        await expect(b.service.update(ID, { name: 'x' })).rejects.toThrow('duplicate');
        await expect(b.service.remove(ID)).rejects.toThrow('turn it off');
        expect((await b.service.update(ID, { enabled: false })).enabled).toBe(false);
        const copy = await b.service.duplicate(ID, 'sam');
        expect(copy).toMatchObject({ builtin: false, slug: 'mine-copy', createdBy: 'sam' });
    });
    it("lists global ones plus the project's", async () => {
        const b = build([custom(), custom({ id: '2', slug: 'p', scope: 'github:acme/shop' }), custom({ id: '3', slug: 'q', scope: 'github:other/x' })]);
        expect((await b.service.list('github:acme/shop')).map((r) => r.slug)).toEqual(['mine', 'p']);
        expect((await b.service.list()).map((r) => r.slug)).toEqual(['mine']);
    });
});

describe('playbookView', () => {
    it('shapes dates and an unknown mode', () => {
        const view = playbookView(custom({ mode: 'weird', createdAt: new Date('2026-11-01T00:00:00Z') }));
        expect(view).toMatchObject({ mode: 'investigate', createdAt: '2026-11-01T00:00:00.000Z', slug: 'mine' });
        expect(view).not.toHaveProperty('version');
    });
});
