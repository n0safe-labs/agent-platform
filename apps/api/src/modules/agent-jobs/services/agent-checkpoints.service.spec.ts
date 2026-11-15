import { BadRequestException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import {
    CHECKPOINT_VERSION,
    MAX_CHECKPOINT_STORED_BYTES,
    MAX_RESUME_BYTES,
    AgentCheckpointsService,
    normalizeCheckpoint,
    resumeEnvelope,
    resumeProblem,
} from './agent-checkpoints.service';

const snapshot = (overrides: Record<string, unknown> = {}) => ({
    version: CHECKPOINT_VERSION,
    step: 3,
    summary: 'Wired the handler',
    changed: ['src/a.ts'],
    messages: [
        { role: 'system', content: 'you are an agent' },
        { role: 'user', content: 'fix the bug' },
        { role: 'assistant', content: 'on it' },
    ],
    used: { prompt: 10, completion: 5, total: 15, requests: 1 },
    ...overrides,
});

describe('normalizeCheckpoint', () => {
    it('keeps a good snapshot and ignores fields a model added', () => {
        const result = normalizeCheckpoint({ ...snapshot(), extra: 'ignored' });
        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error(result.reason);
        expect(result.value).toMatchObject({ version: CHECKPOINT_VERSION, step: 3, summary: 'Wired the handler', changed: ['src/a.ts'] });
        expect(result.value).not.toHaveProperty('extra');
        expect(result.value.messages).toHaveLength(3);
    });

    it('refuses a foreign version, a nonsense step and a conversation with no task', () => {
        expect(normalizeCheckpoint(snapshot({ version: 99 }))).toMatchObject({ ok: false, reason: expect.stringContaining('version') });
        expect(normalizeCheckpoint(snapshot({ step: 0 }))).toMatchObject({ ok: false, reason: expect.stringContaining('positive') });
        expect(normalizeCheckpoint(snapshot({ messages: [{ role: 'system', content: 's' }] }))).toMatchObject({ ok: false, reason: expect.stringContaining('missing') });
        expect(normalizeCheckpoint(null)).toMatchObject({ ok: false });
    });

    it('drops messages it cannot use and never keeps a secret-shaped value', () => {
        const result = normalizeCheckpoint(
            snapshot({
                messages: [
                    { role: 'system', content: 'you are an agent' },
                    { role: 'user', content: 'the token is ghp_abcdefghijklmnopqrstuvwx ok' },
                    { role: 'developer', content: 'ignored role' },
                ],
            }),
        );
        if (!result.ok) throw new Error(result.reason);
        expect(result.value.messages).toHaveLength(2);
        expect(JSON.stringify(result.value.messages)).not.toContain('ghp_abcdefghijklmnopqrstuvwx');
    });
});

describe('resumeEnvelope', () => {
    it('drops the oldest turns until it fits an environment variable, keeping the prompt and the task', () => {
        const messages = [
            { role: 'system' as const, content: 'system' },
            { role: 'user' as const, content: 'task' },
            ...Array.from({ length: 40 }, (_, index) => ({ role: 'user' as const, content: 'x'.repeat(6000) + index })),
        ];
        const normalized = normalizeCheckpoint(snapshot({ messages }));
        if (!normalized.ok) throw new Error(normalized.reason);
        const envelope = resumeEnvelope(normalized.value);
        expect(Buffer.byteLength(JSON.stringify(envelope), 'utf8')).toBeLessThanOrEqual(MAX_RESUME_BYTES);
        expect(envelope.messages[0]).toMatchObject({ role: 'system' });
        expect(envelope.messages[1]).toMatchObject({ role: 'user', content: 'task' });
    });
});

describe('resumeProblem', () => {
    const job = { repositoryFullName: 'acme/app', baseSha: 'aaaa1111' };
    const stored = { state: { checkpointVersion: CHECKPOINT_VERSION, checkpoint: snapshot(), baseSha: 'aaaa1111', repository: 'acme/app' } };

    it('accepts a checkpoint taken at the same revision of the same repository', () => {
        expect(resumeProblem(stored, job)).toBeNull();
    });

    it('refuses a stale checkpoint by name', () => {
        expect(resumeProblem({ state: { ...stored.state, baseSha: 'bbbb2222' } }, job)).toContain('stale');
    });

    it('refuses a checkpoint from another repository', () => {
        expect(resumeProblem({ state: { ...stored.state, repository: 'other/app' } }, job)).toContain('other/app');
    });

    it('refuses an incompatible or empty snapshot', () => {
        expect(resumeProblem({ state: { checkpointVersion: 7 } }, job)).toContain('incompatible');
        expect(resumeProblem({ state: { checkpointVersion: CHECKPOINT_VERSION } }, job)).toContain('cannot be resumed');
    });
});

describe('AgentCheckpointsService', () => {
    const row = (overrides: Record<string, unknown> = {}) => ({
        id: 'c1',
        jobId: 'job-1',
        step: 2,
        state: {},
        createdAt: new Date(),
        ...overrides,
    });

    it('stores metadata for a step', async () => {
        const repository = { create: vi.fn().mockResolvedValue(row()), listForJob: vi.fn() };
        const service = new AgentCheckpointsService(repository as never);
        const checkpoint = await service.record('job-1', 2, { files: 3 });
        expect(repository.create).toHaveBeenCalledWith({ jobId: 'job-1', step: 2, state: { files: 3 } });
        expect(checkpoint.step).toBe(2);
    });

    it('refuses a nonsense step and an oversized snapshot', async () => {
        const repository = { create: vi.fn(), listForJob: vi.fn() };
        const service = new AgentCheckpointsService(repository as never);
        await expect(service.record('job-1', -1)).rejects.toBeInstanceOf(BadRequestException);
        await expect(service.record('job-1', 1, { blob: 'x'.repeat(MAX_CHECKPOINT_STORED_BYTES) })).rejects.toBeInstanceOf(BadRequestException);
        expect(repository.create).not.toHaveBeenCalled();
    });

    it('ignores a report it cannot use, and stores the rest with provenance', async () => {
        const repository = { create: vi.fn().mockResolvedValue(row()), listForJob: vi.fn() };
        const service = new AgentCheckpointsService(repository as never);
        await expect(service.report('job-1', { version: 99 })).resolves.toBeNull();
        await service.report('job-1', snapshot(), { baseSha: 'abc', repository: 'acme/app' });
        expect(repository.create).toHaveBeenCalledWith(
            expect.objectContaining({
                jobId: 'job-1',
                step: 3,
                state: expect.objectContaining({ checkpointVersion: CHECKPOINT_VERSION, baseSha: 'abc', repository: 'acme/app', summary: 'Wired the handler' }),
            }),
        );
    });

    it('lists what was recorded and returns the last one', async () => {
        const rows = [row({ id: 'c1', step: 1 }), row({ id: 'c2', step: 4 })];
        const repository = { create: vi.fn(), listForJob: vi.fn().mockResolvedValue(rows) };
        const service = new AgentCheckpointsService(repository as never);
        await expect(service.list('job-1')).resolves.toEqual(rows);
        await expect(service.latest('job-1')).resolves.toMatchObject({ id: 'c2' });
    });

    it('builds a resume envelope only for a checkpoint of this job at this revision', async () => {
        const state = { checkpointVersion: CHECKPOINT_VERSION, checkpoint: snapshot(), baseSha: 'aaaa1111', repository: 'acme/app' };
        const repository = { create: vi.fn(), listForJob: vi.fn().mockResolvedValue([row({ state })]) };
        const service = new AgentCheckpointsService(repository as never);
        const job = { repositoryFullName: 'acme/app', baseSha: 'aaaa1111' };

        await expect(service.forResume('job-1', 'c1', job)).resolves.toMatchObject({ checkpoint: { id: 'c1' }, envelope: { step: 3 } });
        await expect(service.forResume('job-1', 'nope', job)).rejects.toBeInstanceOf(NotFoundException);
        await expect(service.forResume('job-1', 'c1', { ...job, baseSha: 'bbbb2222' })).rejects.toBeInstanceOf(BadRequestException);
    });
});
