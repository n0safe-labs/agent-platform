import { appContract } from '@agent-platform/api-contracts';
import { describe, expect, it } from 'vitest';
import { walkContract, isSafeToCall, SAMPLES, requiredKeys } from './index';

describe('real appContract', () => {
    const procs = walkContract(appContract);
    it('walks procedures with prefixed paths', () => {
        expect(procs.find((p) => p.name === 'agentJobs.list')).toMatchObject({ method: 'GET', path: '/agent-jobs/list' });
        expect(procs.length).toBeGreaterThan(100);
    });
    it('every GET needing input either has a sample rule or is deliberately unsampled', () => {
        const unsampled = procs.filter((p) => isSafeToCall(p) && requiredKeys(p).length > 0 && !SAMPLES[p.name]).map((p) => p.name);
        expect(unsampled).toEqual([]);
    });
    it('sample rules name real procedures', () => {
        const names = new Set(procs.map((p) => p.name));
        for (const [name, rule] of Object.entries(SAMPLES)) {
            expect(names.has(name), name).toBe(true);
            for (const dep of rule.from) expect(names.has(dep), `${name} <- ${dep}`).toBe(true);
        }
    });
});
