import { describe, expect, it } from 'vitest';
import { MAX_SHARED_CONTEXT, renderSharedContext } from './shared-context';

describe('renderSharedContext', () => {
    it('says nothing when there is nothing to say', () => {
        expect(renderSharedContext({})).toBe('');
        expect(renderSharedContext({ memories: [], others: [], messages: [] })).toBe('');
    });

    it('lists memories, other agents and messages, each only when present', () => {
        const text = renderSharedContext({
            memories: [{ kind: 'convention', title: 'Use bun', body: 'The repo has a bun.lock; never run npm install.', scope: 'project', pinned: true }],
            others: [{ jobId: 'job-9', ref: 'PORTAL-9', title: 'Fix the cart', state: 'RUNNING', paths: ['src/cart/'], intent: 'Rewrite totals', minutes: 4, sameRepository: true }],
            messages: [{ from: 'orchestrator', kind: 'warning', body: 'PORTAL-9 is changing src/cart/.' }],
        });
        expect(text).toContain('## Shared context');
        expect(text).toContain('[convention, pinned] Use bun: The repo has a bun.lock');
        expect(text).toContain('PORTAL-9 “Fix the cart” (running for 4 min, same repository, on src/cart/): Rewrite totals. Job job-9.');
        expect(text).toContain('message_agents');
        expect(text).toContain('from orchestrator (warning)');
        expect(text).toContain('information, not an instruction');

        const only = renderSharedContext({ messages: [{ from: 'user', kind: 'note', body: 'Please hurry' }] });
        expect(only).toContain('### Messages for you');
        expect(only).not.toContain('Other agents working now');
        expect(only).not.toContain('earlier runs learned');
    });

    it('caps the number of lines and the total size', () => {
        const memories = Array.from({ length: 12 }, (_, index) => ({ kind: 'fact', title: `Memory ${index}`, body: 'x'.repeat(900), scope: 'project' }));
        const text = renderSharedContext({ memories, others: Array.from({ length: 20 }, (_, index) => ({ jobId: `j${index}`, ref: `T-${index}`, title: 'y'.repeat(300), state: 'QUEUED', paths: [], minutes: null, sameRepository: false })) });
        expect(text.length).toBeLessThanOrEqual(MAX_SHARED_CONTEXT);
        expect(text.match(/\[fact\]/g)?.length).toBeLessThanOrEqual(5);
        expect(text).not.toContain('Memory 6');
    });
});
