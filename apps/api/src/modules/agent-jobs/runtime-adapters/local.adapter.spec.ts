import { describe, expect, it } from 'vitest';
import { LocalRuntimeAdapter } from './local.adapter';
import { verifySnapshot } from './snapshot';

const nodeCommand = (source: string): string[] => [process.execPath, '-e', source];

describe('LocalRuntimeAdapter', () => {
    it('reports real shell and git capabilities without inventing docker or browser support', async () => {
        const adapter = new LocalRuntimeAdapter({ id: 'local-test', now: () => 1_000 });
        const report = await adapter.probeCapabilities();

        expect(report.adapterId).toBe('local-test');
        expect(report.kind).toBe('local');
        expect(report.available).toBe(true);
        expect(report.capabilities.shell.supported).toBe(true);
        expect(report.capabilities.docker.supported).toBe(false);
        expect(report.capabilities.browser.supported).toBe(false);
        expect(report.capabilities.browser.reason).toContain('No browser automation');
        expect(report.capabilities.mcp.reason).toContain('No MCP connector');
    });

    it('runs a harmless command in a started worker and bounds its output', async () => {
        const adapter = new LocalRuntimeAdapter({ now: () => 1_000 });
        const created = await adapter.createWorker({
            jobId: 'job-1',
            command: nodeCommand('setInterval(() => {}, 1000)'),
        });
        expect(created.ok).toBe(true);
        if (!created.ok) return;

        expect(await adapter.startWorker(created.value)).toEqual({ ok: true, value: undefined });

        const result = await adapter.exec(created.value, nodeCommand('process.stdout.write("hello")'), {
            timeoutMs: 5_000,
            maxOutputBytes: 1024,
        });
        expect(result).toEqual({
            ok: true,
            value: { exitCode: 0, stdout: 'hello', stderr: '', durationMs: expect.any(Number) },
        });

        const limited = await adapter.exec(created.value, nodeCommand('process.stdout.write("x".repeat(5000))'), {
            timeoutMs: 5_000,
            maxOutputBytes: 32,
        });
        expect(limited.ok).toBe(false);
        if (!limited.ok) expect(limited.error.code).toBe('output-limit');

        const timedOut = await adapter.exec(created.value, nodeCommand('setTimeout(() => {}, 5000)'), {
            timeoutMs: 50,
            maxOutputBytes: 1024,
        });
        expect(timedOut.ok).toBe(false);
        if (!timedOut.ok) expect(timedOut.error.code).toBe('timeout');

        expect(await adapter.stopWorker(created.value, { timeoutSeconds: 1 })).toEqual({ ok: true, value: undefined });
        expect(await adapter.exec(created.value, nodeCommand('1'))).toMatchObject({
            ok: false,
            error: { code: 'unavailable' },
        });
    });

    it('returns a checksummed tool-state snapshot and unsupported for restore and rotation', async () => {
        const adapter = new LocalRuntimeAdapter({ now: () => 2_000 });
        const created = await adapter.createWorker({ jobId: 'job-2', command: nodeCommand('setInterval(() => {}, 1000)') });
        expect(created.ok).toBe(true);
        if (!created.ok) return;

        const snapshot = await adapter.snapshot(created.value, { toolState: { git: { head: 'abc123' } } });
        expect(snapshot.ok).toBe(true);
        if (snapshot.ok) {
            expect(snapshot.value.metadata.jobId).toBe('job-2');
            expect(snapshot.value.checksum.startsWith('sha256:')).toBe(true);
            expect(verifySnapshot(snapshot.value)).toBe(true);
            expect(await adapter.restore(snapshot.value)).toMatchObject({ ok: false, error: { code: 'unsupported' } });
        }

        expect(await adapter.rotate({ keys: ['git-token'] })).toMatchObject({
            ok: false,
            error: { code: 'unsupported' },
        });
    });

    it('rejects a local worker without a command and reports health', async () => {
        const adapter = new LocalRuntimeAdapter({ now: () => 3_000 });
        expect(await adapter.createWorker({ jobId: 'job-3' })).toMatchObject({
            ok: false,
            error: { code: 'invalid' },
        });
        expect(await adapter.health()).toMatchObject({ adapterId: 'local', ok: true, checkedAt: 3_000 });
    });
});
