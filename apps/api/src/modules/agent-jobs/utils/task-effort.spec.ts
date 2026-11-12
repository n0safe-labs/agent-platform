import { describe, expect, it } from 'vitest';
import { assessTask, effortSettingOf, phasesFor, resolveEffort } from './task-effort';

const lorem = (words: number) => Array.from({ length: words }, (_, index) => `word${index}`).join(' ');

describe('assessTask', () => {
    it('treats an ordinary ticket as standard', () => {
        const result = assessTask({ title: 'Login button does not react', body: lorem(60) });
        expect(result.tier).toBe('standard');
        expect(result.score).toBe(1);
    });

    it('lets a one-line wording fix be quick', () => {
        const result = assessTask({ title: 'Fix typo in README', body: 'There is a typo in the readme title.' });
        expect(result.tier).toBe('quick');
        expect(result.reasons.join(' ')).toContain('small change');
    });

    it('sends a migration of payment data to thorough, with the reasons', () => {
        const result = assessTask({
            title: 'Migrate the payment tables to the new schema',
            body: `${lorem(200)}\n- add the new columns\n- backfill the data\n- switch the readers\n- drop the old columns`,
            labels: ['migration'],
        });
        expect(result.tier).toBe('thorough');
        expect(result.reasons.some((reason) => reason.includes('risky'))).toBe(true);
        expect(result.reasons.some((reason) => reason.includes('listed requirements'))).toBe(true);
    });

    it('counts repositories, epics and nearby agents', () => {
        const base = assessTask({ title: 'Update the client', body: lorem(60) });
        const spread = assessTask({ title: 'Update the client', body: lorem(60), writeRepositories: 3, underEpic: true, relatedActive: 1 });
        expect(spread.score).toBeGreaterThan(base.score);
        expect(spread.tier).toBe('thorough');
    });

    it('a small label and an easy word pull a ticket down, but a risky word cancels the easy ones', () => {
        expect(assessTask({ title: 'Docs wording', body: lorem(40), labels: ['good first issue'] }).tier).toBe('quick');
        expect(assessTask({ title: 'Rename the auth docs', body: lorem(40) }).reasons.join(' ')).not.toContain('small change');
    });

    it('reviews and triage only read: no extra phase ever', () => {
        expect(assessTask({ role: 'code_reviewer', title: 'Big refactor of the security layer', body: lorem(500) }).tier).toBe('quick');
        expect(phasesFor('thorough', 'issue_triage')).toEqual([]);
    });
});

describe('phasesFor and resolveEffort', () => {
    it('maps tiers to phases', () => {
        expect(phasesFor('quick')).toEqual([]);
        expect(phasesFor('standard')).toEqual(['verifier']);
        expect(phasesFor('thorough')).toEqual(['advisor', 'verifier']);
    });

    it('a pinned tier wins over the assessment', () => {
        const pinned = resolveEffort('quick', { title: 'Migrate everything', body: lorem(500) });
        expect(pinned).toMatchObject({ tier: 'quick', phases: [], pinned: true });
        const auto = resolveEffort('auto', { title: 'Migrate the database schema', body: lorem(500), labels: ['security'] });
        expect(auto.pinned).toBe(false);
        expect(auto.phases).toEqual(['advisor', 'verifier']);
    });

    it('reads a stored setting and treats anything unknown as auto', () => {
        expect(effortSettingOf({ effort: 'thorough' })).toBe('thorough');
        expect(effortSettingOf({ effort: 'nonsense' })).toBe('auto');
        expect(effortSettingOf(null)).toBe('auto');
    });
});
