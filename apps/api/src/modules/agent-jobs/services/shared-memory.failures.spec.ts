import { describe, expect, it } from 'vitest';
import { SharedMemoryService, isFailureMemory, projectScope } from './shared-memory.service';

const job = { sourcePlugin: 'github', sourceScope: 'acme/app', repositoryFullName: 'acme/app', codePlugin: 'github' };

const memory = (over: Record<string, unknown>) => ({
    id: 'm',
    kind: 'fact',
    title: 'A memory',
    body: 'Something learned.',
    tags: [],
    scope: projectScope(job),
    pinned: false,
    author: 'agent',
    sourceJobId: null,
    promotedDocId: null,
    expiresAt: null,
    updatedAt: new Date('2026-11-01T00:00:00Z'),
    createdAt: new Date('2026-11-01T00:00:00Z'),
    ...over,
});

const setup = (rows: ReturnType<typeof memory>[]) => new SharedMemoryService({ forScopes: async () => rows } as never);

describe('failure memory retrieval', () => {
    it('recognises pitfalls and plainly worded failures only', () => {
        expect(isFailureMemory(memory({ kind: 'pitfall', title: 'Migrations', body: 'Always add a rollback' }))).toBe(true);
        expect(isFailureMemory(memory({ title: 'Lockfile', body: 'Deleting package-lock.json broke installs' }))).toBe(true);
        expect(isFailureMemory(memory({ title: 'Style', body: 'Use two spaces' }))).toBe(false);
    });

    it('returns the past failures that match the action about to run', async () => {
        const service = setup([
            memory({ id: 'lock', kind: 'pitfall', title: 'Deleting the lockfile breaks installs', body: 'Regenerate package-lock.json instead' }),
            memory({ id: 'migrate', kind: 'pitfall', title: 'A migration without a rollback blocked deploys', body: 'Write the down migration first' }),
            memory({ id: 'style', title: 'Use two spaces', body: 'Indentation convention' }),
        ]);
        const rows = await service.retrieveFailures(job, 'delete package-lock.json and reinstall dependencies');
        expect(rows.map((row) => row.id)).toEqual(['lock']);
        expect(rows.some((row) => row.id === 'style')).toBe(false);
    });

    it('is bounded and does not count a use for a pre-emptive warning', async () => {
        const used: string[][] = [];
        const service = new SharedMemoryService({
            forScopes: async () => [
                memory({ id: 'a', kind: 'pitfall', title: 'Migration rollback missing', body: 'deploy failed' }),
                memory({ id: 'b', kind: 'pitfall', title: 'Migration ran twice', body: 'deploy failed' }),
                memory({ id: 'c', kind: 'pitfall', title: 'Migration timed out', body: 'deploy blocked' }),
            ],
            bumpUses: async (ids: string[]) => {
                used.push(ids);
            },
        } as never);
        const rows = await service.retrieveFailures(job, 'run the migration deploy', 1);
        expect(rows).toHaveLength(1);
        expect(used).toEqual([]);
        expect(await service.retrieveFailures(job, '')).toEqual([]);
        expect((await service.retrieveFailures(job, 'run the migration deploy', 100)).length).toBeLessThanOrEqual(10);
    });

    it('returns nothing when the scope has no failure memory', async () => {
        const service = setup([memory({ id: 'style', title: 'Use two spaces', body: 'Indentation convention' })]);
        expect(await service.retrieveFailures(job, 'format the file')).toEqual([]);
    });
});
