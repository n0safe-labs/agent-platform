import { describe, expect, it } from 'vitest';
import { assistantJobDraftSchema, jobDraftErrors, validateJobDraft } from '@agent-platform/api-contracts';

const good = { repository: 'N0SAFE/deployer', title: 'Nightly checkout test', prompt: 'Run the checkout on staging and report failures.', harness: 'test' as const };

describe('job draft validation', () => {
    it('accepts a complete draft and trims every field', () => {
        const checked = validateJobDraft({ ...good, repository: '  N0SAFE/deployer  ', title: '  Nightly checkout test ', prompt: '  Run it  ', harness: 'review' });
        expect(checked).toEqual({ ok: true, draft: { repository: 'N0SAFE/deployer', title: 'Nightly checkout test', prompt: 'Run it', harness: 'review' } });
    });

    it('accepts a platform-prefixed repository', () => {
        expect(validateJobDraft({ ...good, repository: 'github:N0SAFE/deployer' }).ok).toBe(true);
    });

    it('names the fields that are not usable, without inventing others', () => {
        expect(jobDraftErrors({ ...good, repository: 'deployer', title: 'x', prompt: '  ', harness: 'deploy' })).toEqual({
            repository: 'Use owner/name, or a platform:owner/name',
            title: 'Too small: expected string to have >=3 characters',
            prompt: 'Too small: expected string to have >=1 characters',
            harness: 'Invalid option: expected one of "review"|"test"|"investigate"',
        });
        expect(jobDraftErrors(good)).toEqual({});
        expect(validateJobDraft({ ...good, harness: 'deploy' })).toMatchObject({ ok: false });
    });

    it('matches the card contract the server stores', () => {
        expect(assistantJobDraftSchema.safeParse(good).success).toBe(true);
        expect(assistantJobDraftSchema.safeParse({ ...good, harness: 'look' }).success).toBe(false);
    });
});
