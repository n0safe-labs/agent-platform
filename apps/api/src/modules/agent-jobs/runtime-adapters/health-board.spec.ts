import { describe, expect, it } from 'vitest';
import { buildHealthBoard } from './health-board';

describe('buildHealthBoard', () => {
    it('keeps unavailable details, latest failure per adapter, and deterministic order', () => {
        const board = buildHealthBoard({
            generatedAt: 10_000,
            adapters: [
                { adapterId: 'kubernetes', ok: false, detail: 'No Kubernetes connector is configured', checkedAt: 9_000 },
                { adapterId: 'docker', ok: true, detail: 'Docker is reachable', checkedAt: 9_500 },
            ],
            images: [
                { adapterId: 'docker', image: 'agent:canary', version: '2' },
                { adapterId: 'docker', image: 'agent:stable', version: '1' },
            ],
            probes: [
                { adapterId: 'kubernetes', capability: 'git', supported: false, reason: 'no connector', at: 9_000 },
                { adapterId: 'docker', capability: 'shell', supported: true, at: 9_500 },
            ],
            failures: [
                { adapterId: 'docker', operation: 'probe', reason: 'timeout', at: 8_000 },
                { adapterId: 'docker', operation: 'exec', reason: 'socket closed', at: 9_100 },
            ],
        });

        expect(board.adapters.map((adapter) => adapter.adapterId)).toEqual(['docker', 'kubernetes']);
        expect(board.adapters[0]?.lastFailure?.reason).toBe('socket closed');
        expect(board.adapters[1]?.lastFailure).toBeNull();
        expect(board.images.map((image) => image.version)).toEqual(['2', '1']);
        expect(board.summary).toEqual({
            adapters: 2,
            healthy: 1,
            unhealthy: 1,
            images: 2,
            probes: 2,
            unsupportedProbes: 1,
        });
    });
});
