import { describe, expect, it } from 'vitest';
import { selectNextActions } from './assistant-suggestions';

const kinds = (input: Parameters<typeof selectNextActions>[0]) => selectNextActions(input).map((action) => action.kind);

describe('selectNextActions', () => {
    it('offers a job page and a playbook when the answer touched a job', () => {
        const actions = selectNextActions({ content: 'I started a review.', jobs: [{ id: 'j-1', title: 'Review #12' }] });
        expect(kinds({ content: 'I started a review.', jobs: [{ id: 'j-1' }] })).toEqual(['open_job', 'run_playbook']);
        expect(actions.find((action) => action.kind === 'open_job')?.href).toBe('/jobs/j-1');
        expect(actions.find((action) => action.kind === 'run_playbook')?.prompt).toContain('review playbook');
    });

    it('adds triage for a failure and compare for several jobs', () => {
        expect(kinds({ content: 'The job failed on the checkout test.', jobs: [{ id: 'a' }, { id: 'b' }] })).toEqual(['triage_issue', 'compare_jobs', 'open_job', 'run_playbook']);
        expect(selectNextActions({ content: 'It failed.', jobs: [{ id: 'a' }] })[0]?.prompt).toContain('failed');
    });

    it('learns the repository only when there is one', () => {
        expect(kinds({ content: 'Here is the summary.', repository: 'acme/shop' })).toEqual(['learn_repository', 'run_playbook']);
        expect(kinds({ content: 'Here is the summary.', repository: 'not a repo' })).toEqual([]);
    });

    it('uses the test playbook when the answer is about an environment', () => {
        const action = selectNextActions({ content: 'The staging deploy looks healthy.', repository: 'acme/shop' }).find((entry) => entry.kind === 'run_playbook');
        expect(action?.prompt).toContain('test playbook');
    });

    it('never repeats a kind, never exceeds the limit, and has nothing to offer without context', () => {
        const actions = selectNextActions({ content: 'failed review test deploy', repository: 'a/b', jobs: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] });
        expect(new Set(actions.map((action) => action.kind)).size).toBe(actions.length);
        expect(actions.length).toBeLessThanOrEqual(4);
        expect(selectNextActions({ content: '' })).toEqual([]);
        expect(selectNextActions({ content: 'ok', hasPlaybook: false, repository: null })).toEqual([]);
    });
});
