import { describe, expect, it } from 'vitest';
import { isMentioned, matchedHandles, normalizeHandle, parseMentions } from './mention';

describe('mention parsing', () => {
    it('parses and normalizes handles', () => {
        expect(parseMentions('Hey @My-Agent please fix this')).toEqual(['@my-agent']);
        expect(normalizeHandle('Agent')).toBe('@agent');
        expect(normalizeHandle('@Agent')).toBe('@agent');
    });

    it('finds multiple unique mentions', () => {
        expect(parseMentions('@a @b @a')).toEqual(['@a', '@b']);
    });

    it('ignores emails and plain text', () => {
        expect(parseMentions('mail me at bob@example.com')).toEqual(['@example']);
        expect(parseMentions('no mention here')).toEqual([]);
        expect(parseMentions(null)).toEqual([]);
    });

    it('detects configured handles only', () => {
        expect(isMentioned('thanks @my-agent', ['my-agent'])).toBe(true);
        expect(isMentioned('thanks @someone', ['my-agent'])).toBe(false);
        expect(isMentioned('nothing', [])).toBe(false);
    });

    it('returns the matched handles', () => {
        expect(matchedHandles('@my-agent and @other', ['my-agent', 'missing'])).toEqual(['@my-agent']);
    });
});
