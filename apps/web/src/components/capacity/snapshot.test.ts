import { describe, expect, it } from 'vitest';
import { capacitySnapshot, snapshotCsv, snapshotFilename, type CapacitySnapshot } from './snapshot';

const loads = [
    { project: 'acme/api', active: 2, queued: 1, waiting: 1, total: 4 },
    { project: 'acme, "web"', active: 0, queued: 1, waiting: 0, total: 2 },
];

describe('capacity snapshot', () => {
    it('totals demand and shares it across projects', () => {
        const snapshot = capacitySnapshot(loads);
        expect(snapshot.totals).toEqual({ active: 2, queued: 2, waiting: 1, demand: 4 });
        expect(snapshot.rows.map((row) => row.demand)).toEqual([3, 1]);
        expect(snapshot.rows[0]?.share).toBeCloseTo(0.75);
        expect(snapshot.rows[1]?.share).toBeCloseTo(0.25);
    });

    it('has no share when nothing is running or queued', () => {
        const snapshot = capacitySnapshot([{ project: 'idle', active: 0, queued: 0, waiting: 0, total: 1 }]);
        expect(snapshot.rows[0]?.share).toBe(0);
        expect(snapshot.totals.demand).toBe(0);
    });

    it('writes a header, escaped rows and a totals line', () => {
        const snapshot = capacitySnapshot(loads);
        expect(snapshotCsv(snapshot)).toBe(
            [
                'project,active,queued,waiting,demand,share_percent',
                'acme/api,2,1,1,3,75.0',
                '"acme, ""web""",0,1,0,1,25.0',
                'Total (all projects),2,2,1,4,100.0',
                '',
            ].join('\n'),
        );
    });

    it('still writes a header and totals for an empty snapshot', () => {
        const empty: CapacitySnapshot = { rows: [], totals: { active: 0, queued: 0, waiting: 0, demand: 0 } };
        expect(snapshotCsv(empty).split('\n')).toEqual(['project,active,queued,waiting,demand,share_percent', 'Total (all projects),0,0,0,0,0.0', '']);
    });

    it('names the file by UTC day', () => {
        expect(snapshotFilename(new Date('2026-11-15T23:30:00Z'))).toBe('capacity-snapshot-2026-11-15.csv');
    });
});
