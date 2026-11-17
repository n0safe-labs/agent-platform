import { describe, expect, it } from 'vitest';
import { eventLabel } from './event-label';

describe('eventLabel', () => {
    it('uses the shared readable labels', () => {
        expect(eventLabel('job.queued')).toBe('Queued');
        expect(eventLabel('agent.tool.started')).toBe('Tool call');
        expect(eventLabel('job.failed')).toBe('Failed');
    });

    it('humanises an unknown type instead of showing the raw id', () => {
        expect(eventLabel('job.retry')).toBe('Job retry');
        expect(eventLabel('effort.assessed')).toBe('Effort assessed');
        expect(eventLabel('custom.some_event')).toBe('Custom some event');
    });

    it('falls back to the raw type only when there is nothing to humanise', () => {
        expect(eventLabel('')).toBe('');
    });
});
