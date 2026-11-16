import { describe, expect, it } from 'vitest';
import { assessTask, planEffort } from '../utils/task-effort';
import { buildEffortDecision, effortDecisionPayload } from './effort-decision';

const lorem = (words: number) => Array.from({ length: words }, () => 'change').join(' ');

describe('adaptive effort', () => {
    it('picks a cheap run for a small docs ticket and a thorough one for a risky migration', () => {
        const quick = planEffort('auto', { title: 'Fix typo in README', body: 'There is a typo in the readme.' }, { maxSteps: 120 });
        expect(quick).toMatchObject({ tier: 'quick', temperature: 0.2, stepBudget: 20, phases: [] });

        const thorough = planEffort('auto', { title: 'Migrate billing schema', body: `This changes the payment database.\n${lorem(60)}`, filesTouched: 30, uncertainty: 0.8 }, { maxSteps: 120 });
        expect(thorough.tier).toBe('thorough');
        expect(thorough.phases).toEqual(['advisor', 'verifier']);
        expect(thorough.stepBudget).toBe(110);
        expect(thorough.reasons.join(' ')).toContain('files to touch');
        expect(thorough.reasons.join(' ')).toContain('uncertainty');
    });

    it('lets files and uncertainty push an ordinary ticket to thorough', () => {
        const base = assessTask({ title: 'Update the client', body: lorem(60) });
        const wide = assessTask({ title: 'Update the client', body: lorem(60), filesTouched: 20, uncertainty: 0.7 });
        expect(base.tier).toBe('standard');
        expect(wide.tier).toBe('thorough');
        expect(wide.complexity).toEqual({ score: wide.score, files: 20, uncertainty: 0.7 });
    });

    it('estimates uncertainty from the wording when none is supplied', () => {
        const result = assessTask({ title: 'Unclear request', body: 'TBD: investigate how this works, maybe refactor?' });
        expect(result.complexity.uncertainty).toBeGreaterThan(0);
        expect(result.reasons.join(' ')).toMatch(/uncertainty/);
    });

    it('a pinned tier keeps its profile but not the automatic reasoning', () => {
        const pinned = planEffort('thorough', { title: 'Fix typo', body: 'readme' }, { maxSteps: 40 });
        expect(pinned).toMatchObject({ tier: 'thorough', pinned: true, stepBudget: 40, temperature: 0.2 });
        expect(pinned.reasons).toEqual(['Set to thorough for this project']);
    });

    it('records the decision and its reasons without the ticket text', () => {
        const decision = buildEffortDecision('auto', { title: 'Migrate billing', body: `${lorem(200)} database schema security`, filesTouched: 8 });
        expect(decision.type).toBe('effort.decided');
        expect(decision.message).toMatch(/Care: /);
        const payload = effortDecisionPayload(decision);
        expect(payload).toMatchObject({ tier: decision.tier, temperature: decision.temperature, stepBudget: decision.stepBudget });
        expect(JSON.stringify(payload)).not.toContain('Migrate billing');
        expect((payload.reasons as string[]).length).toBeGreaterThan(0);
    });
});
