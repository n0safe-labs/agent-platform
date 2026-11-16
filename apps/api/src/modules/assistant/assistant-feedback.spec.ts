import { describe, expect, it } from 'vitest';
import { assistantCardSchema } from '@agent-platform/api-contracts';
import { jobDraftCard } from './assistant-cards';
import { parseFeedback } from './assistant.service';

describe('stored feedback', () => {
    it('reads a bare thumb from rows written before reasons existed', () => {
        expect(parseFeedback('up')).toEqual({ value: 'up', reason: null });
        expect(parseFeedback('down')).toEqual({ value: 'down', reason: null });
        expect(parseFeedback(null)).toEqual({ value: null, reason: null });
    });

    it('reads a thumb with its optional reason, trimmed and bounded', () => {
        expect(parseFeedback(JSON.stringify({ value: 'down', reason: '  missed a file  ' }))).toEqual({ value: 'down', reason: 'missed a file' });
        expect(parseFeedback(JSON.stringify({ value: 'up', reason: '   ' }))).toEqual({ value: 'up', reason: null });
    });

    it('ignores anything it did not write', () => {
        expect(parseFeedback('{"value":"sideways"}')).toEqual({ value: null, reason: null });
        expect(parseFeedback('not json')).toEqual({ value: null, reason: null });
    });
});

describe('job draft card', () => {
    it('matches the contract and keeps the person editable fields', () => {
        const card = assistantCardSchema.parse(jobDraftCard({ repository: 'github:N0SAFE/deployer', title: ' Nightly test ', prompt: 'Run it', harness: 'test' }));
        expect(card).toMatchObject({ type: 'job_draft', repository: 'github:N0SAFE/deployer', title: 'Nightly test', prompt: 'Run it', harness: 'test', status: 'pending', jobId: null, error: null });
    });
});
