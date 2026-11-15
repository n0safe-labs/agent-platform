import { describe, expect, it } from 'vitest';
import { parseAgentNotice } from './agent-notice';

describe('parseAgentNotice', () => {
    it('keeps a known notice and caps its text', () => {
        const notice = parseAgentNotice({ kind: 'budget_wrap_up', text: 'x'.repeat(900), step: 48 });
        expect(notice?.kind).toBe('budget_wrap_up');
        expect(notice?.text).toHaveLength(400);
        expect(notice?.step).toBe(48);
    });

    it('describes a compaction even when the agent sent no text, and clamps the numbers', () => {
        const notice = parseAgentNotice({ kind: 'context_compacted', stubbed: 12.7, summarised: true, tokensBefore: 61000, tokensAfter: 22000, summary: 'Changed a.ts; b.ts remains.' });
        expect(notice).toMatchObject({ stubbed: 12, summarised: true, tokensBefore: 61000, tokensAfter: 22000 });
        expect(notice?.text).toContain('61000');
        expect(parseAgentNotice({ kind: 'context_compacted', stubbed: -3 })?.stubbed).toBe(0);
    });

    it('lists at most 20 changed files for a self-check', () => {
        const notice = parseAgentNotice({ kind: 'self_check', text: 'ran nothing', files: Array.from({ length: 40 }, (_, i) => `f${i}.ts`) });
        expect(notice?.files).toHaveLength(20);
    });

    it('refuses anything that is not a known notice', () => {
        expect(parseAgentNotice(null)).toBeNull();
        expect(parseAgentNotice({ kind: 'drop_tables' })).toBeNull();
        expect(parseAgentNotice('context_compacted')).toBeNull();
    });
});
