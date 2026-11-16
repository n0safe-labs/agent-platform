import { describe, expect, it } from 'vitest';
import { SLASH_COMMANDS, commandArguments, commandPlaceholders, commandPreview, jobFollowUpQuestion, pinnedJobLabel, slashCommand, slashMatches, withPinnedJob } from './assistant';

describe('slash commands', () => {
    it('offers the five commands the assistant panel documents', () => {
        const names = SLASH_COMMANDS.map((command) => command.name);
        for (const name of ['job', 'learn', 'triage', 'compare', 'review']) expect(names).toContain(name);
    });

    it('autocompletes by prefix and only while the draft is `/word`', () => {
        expect(slashMatches('/rev')?.map((command) => command.name)).toEqual(['review']);
        expect(slashMatches('/')?.length).toBe(SLASH_COMMANDS.length);
        expect(slashMatches('/compare jobs')).toBeNull();
        expect(slashCommand('/compare a b')?.name).toBe('compare');
        expect(slashCommand('/nope')).toBeNull();
    });

    it('reads the typed arguments and the placeholders of a template', () => {
        expect(commandArguments('/compare job-a job-b')).toEqual(['job-a', 'job-b']);
        expect(commandArguments('/triage')).toEqual([]);
        expect(commandPlaceholders('Compare jobs <job-a> and <job-b>')).toEqual(['job-a', 'job-b']);
    });

    it('previews exactly what will be sent, and what is still missing', () => {
        const review = commandPreview('/review 103 N0SAFE/deployer');
        expect(review).toMatchObject({ ready: true, missing: [], text: 'Review pull request 103 of N0SAFE/deployer' });

        const compare = commandPreview('/compare job-a');
        expect(compare).toMatchObject({ ready: false, missing: ['job-b'], text: 'Compare jobs job-a and <job-b>: what differed in the result and why' });

        expect(commandPreview('/triage')).toMatchObject({ ready: true, missing: [], args: [] });
        expect(commandPreview('/learn use squash merges')).toMatchObject({ ready: true, text: 'Remember that use squash merges' });
        expect(commandPreview('a normal message')).toBeNull();
    });
});

describe('pinned job context', () => {
    it('names the exact id in the question and the prefix', () => {
        const job = { id: '11111111-1111-1111-1111-111111111111', title: 'Nightly checkout', sourceRef: '#42' };
        expect(jobFollowUpQuestion(job)).toContain(job.id);
        expect(pinnedJobLabel(job)).toBe('Nightly checkout');
        expect(withPinnedJob('what changed?', job)).toBe(`[Job context: Nightly checkout · ${job.id}]\n\nwhat changed?`);
        expect(withPinnedJob('what changed?', null)).toBe('what changed?');
        expect(pinnedJobLabel({ id: job.id, title: '  ' })).toBe('Job 11111111');
    });
});
