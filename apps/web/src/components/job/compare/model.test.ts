import { describe, expect, it } from 'vitest';
import { checkOutcomes, differences, differencesAcross, roleNotes, type CompareJob } from './model';

const job = (over: Partial<CompareJob> = {}): CompareJob =>
    ({
        id: 'job',
        state: 'SUCCEEDED',
        role: 'issue_solver',
        agentProvider: null,
        agentModel: null,
        durationMs: null,
        validation: null,
        pullRequestUrl: null,
        branchName: null,
        failureKind: null,
        failureMessage: null,
        issueTitle: null,
        sourceRef: '#1',
        startedAt: null,
        finishedAt: null,
        ...over,
    }) as CompareJob;

describe('job comparison differences', () => {
    it('calls out a success next to a failure once', () => {
        const found = differences(job({ id: 'a' }), job({ id: 'b', state: 'FAILED' }));
        expect(found.map((entry) => entry.label)).toEqual(['One succeeded, the other failed']);
        expect(found[0]?.detail).toContain('succeeded');
        expect(found[0]?.detail).toContain('failed');
    });

    it('reports a state change without inventing an outcome', () => {
        const found = differences(job({ state: 'RUNNING' }), job({ state: 'WAITING_FOR_INPUT', waitingFor: 'answer' }));
        expect(found.map((entry) => entry.label)).toEqual(['State differs']);
        expect(found[0]?.detail).toContain('waiting for answer');
    });

    it('only flags a duration gap above 25%', () => {
        expect(differences(job({ durationMs: 60_000 }), job({ durationMs: 74_000 }))).toEqual([]);
        const found = differences(job({ durationMs: 60_000 }), job({ durationMs: 90_000 }));
        expect(found.map((entry) => entry.label)).toEqual(['Duration differs by 50%']);
    });

    it('compares changed-file counts and provider/model, and ignores unknown values', () => {
        const found = differences(
            job({ validation: { changedFiles: 3 }, agentProvider: 'codex', agentModel: 'gpt-5' }),
            job({ validation: { changedFiles: 8 }, agentProvider: 'claude', agentModel: 'sonnet' }),
        );
        expect(found.map((entry) => entry.label)).toEqual(['Changed-file count differs', 'Provider or model differs']);
        expect(differences(job(), job({ validation: { changedFiles: 2 } }))).toEqual([]);
    });
});

describe('three-way comparison', () => {
    it('calls out a field once when three columns disagree', () => {
        const found = differencesAcross([
            job({ id: 'a', durationMs: 60_000, validation: { changedFiles: 2 } }),
            job({ id: 'b', state: 'FAILED', durationMs: 120_000, validation: { changedFiles: 5 } }),
            job({ id: 'c', state: 'RUNNING', durationMs: 90_000, validation: { changedFiles: 2 } }),
        ]);
        expect(found.map((entry) => entry.label)).toEqual([
            'One succeeded where another failed',
            'Durations differ by 100%',
            'Changed-file counts differ',
        ]);
        expect(found[0]?.detail).toContain('Job 2 failed');
        expect(found[2]?.detail).toContain('Job 2 changed 5 files');
    });

    it('stays quiet when all three agree and needs at least two jobs', () => {
        const same = job({ durationMs: 60_000, validation: { changedFiles: 2, publication: 'published' } });
        expect(differencesAcross([same, same, same])).toEqual([]);
        expect(differencesAcross([same])).toEqual([]);
    });

    it('reads structured check outcomes and the publication outcome', () => {
        const checks = checkOutcomes(job({ validation: { checks: [{ name: 'Tests', passed: true }, { label: 'Lint', status: 'failed' }], publication: 'skipped', publicationReason: 'read-only' } }));
        expect(checks).toEqual([
            { name: 'Tests', status: 'passed' },
            { name: 'Lint', status: 'failed' },
            { name: 'Publication', status: 'skipped', detail: 'read-only' },
        ]);
    });
});

describe('role notes', () => {
    it('explains why a review publishes nothing, and repeats a skipped publication', () => {
        const notes = roleNotes(job({ role: 'code_reviewer', validation: { publication: 'skipped', publicationReason: 'read-only role' } }));
        expect(notes[0]).toBe('Nothing was published: read-only role');
        expect(notes.some((note) => note.includes('publish no branch'))).toBe(true);
    });

    it('says what a solver did with its result', () => {
        expect(roleNotes(job({ pullRequestUrl: 'https://example.test/pr/1' }))).toContain('Published a branch and a pull request.');
        expect(roleNotes(job())).toContain('No branch or pull request was published.');
    });
});
