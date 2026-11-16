import { describe, expect, it } from 'vitest';
import { feedbackReason, feedbackSubmission, nextFeedback, withFeedback } from './assistant';

describe('answer feedback state', () => {
    it('toggles and switches a thumb', () => {
        expect(nextFeedback(null, 'up')).toBe('up');
        expect(nextFeedback('up', 'up')).toBeNull();
        expect(nextFeedback('up', 'down')).toBe('down');
        expect(nextFeedback('down', 'down')).toBeNull();
    });

    it('keeps an optional reason, trimmed and bounded, and none when clearing', () => {
        expect(feedbackReason('  wrong file  ')).toBe('wrong file');
        expect(feedbackReason('   ')).toBeNull();
        expect(feedbackReason('x'.repeat(900))).toHaveLength(500);
        expect(feedbackSubmission('down', ' missed the failing test ')).toEqual({ value: 'down', reason: 'missed the failing test' });
        expect(feedbackSubmission('down')).toEqual({ value: 'down', reason: null });
        expect(feedbackSubmission(null, 'ignored')).toEqual({ value: null, reason: null });
    });

    it('updates only the rated message', () => {
        const messages = [{ id: 'a', feedback: null }, { id: 'b', feedback: 'up' as const }];
        expect(withFeedback(messages, 'a', 'down')).toEqual([{ id: 'a', feedback: 'down' }, { id: 'b', feedback: 'up' }]);
        expect(messages[0]!.feedback).toBeNull();
    });
});
