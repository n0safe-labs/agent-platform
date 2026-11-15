import { describe, expect, it } from 'vitest';
import { applyMention } from './assistant';
import { detectJobMention, jobMentionInsert, matchJobs } from './job-mentions';

describe('detectJobMention', () => {
    it('finds an empty or partial `!query` at a word start', () => {
        expect(detectJobMention('!', 1)).toEqual({ query: '', start: 0, end: 1 });
        expect(detectJobMention('look at !nic', 12)).toEqual({ query: 'nic', start: 8, end: 12 });
        expect(detectJobMention('look at !', 9)).toEqual({ query: '', start: 8, end: 9 });
    });
    it('ignores exclamations inside a word, after the caret, and entities', () => {
        expect(detectJobMention('wow!', 4)).toBeNull();
        expect(detectJobMention('look at !job', 5)).toBeNull();
        expect(detectJobMention('plain text', 10)).toBeNull();
        expect(detectJobMention('!job', 99)).toEqual({ query: 'job', start: 0, end: 4 });
    });
});

describe('matchJobs', () => {
    const jobs = [
        { id: 'j1', title: 'Fix nightly build', sourceRef: 'PROJ-1' },
        { id: 'j2', title: 'Nightly flake', sourceRef: 'PROJ-2' },
        { id: 'j3', title: 'Deploy checkout', sourceRef: 'PROJ-3' },
    ];
    it('puts prefix matches first, then contains, over title, id and reference', () => {
        expect(matchJobs(jobs, 'night').map((job) => job.id)).toEqual(['j2', 'j1']);
        expect(matchJobs(jobs, 'PROJ-3').map((job) => job.id)).toEqual(['j3']);
        expect(matchJobs(jobs, 'j1').map((job) => job.id)).toEqual(['j1']);
        expect(matchJobs(jobs, '').map((job) => job.id)).toEqual(['j1', 'j2', 'j3']);
        expect(matchJobs(jobs, 'zzz')).toEqual([]);
    });
});

describe('jobMentionInsert', () => {
    it('writes the job id into the message', () => {
        expect(jobMentionInsert({ id: 'abc-123' })).toBe('job abc-123');
    });
    it('replaces the typed `!query` through the shared mention helper', () => {
        const mention = detectJobMention('please look at !ni', 18);
        expect(mention).not.toBeNull();
        if (!mention) return;
        const next = applyMention('please look at !ni', mention, jobMentionInsert({ id: 'abc-123' }));
        expect(next.text).toBe('please look at job abc-123 ');
        expect(next.caret).toBe(27);
    });
});
