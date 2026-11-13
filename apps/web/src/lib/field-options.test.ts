import { describe, expect, it } from 'vitest';
import { applicability, counterText, factBadges, filterOptions, formatContext, groupOptions, limitEfforts, localIssue, placeholderFor, withStored } from './field-options';

const options = [
    { value: 'gpt-4o', label: 'GPT-4o', group: 'openai' },
    { value: 'combo-fast', label: 'combo-fast', hint: 'my combo' },
    { value: 'sonnet', label: 'Sonnet', group: 'anthropic' },
    { value: 'gpt-4o-mini', label: 'GPT-4o mini', group: 'openai' },
];

describe('withStored', () => {
    it('keeps a stored value that is not listed, marked custom, first', () => {
        const result = withStored(options, ['retired-model']);
        expect(result[0]).toEqual({ value: 'retired-model', label: 'retired-model', custom: true });
        expect(result).toHaveLength(5);
    });
    it('adds nothing for listed or empty values', () => {
        expect(withStored(options, ['sonnet', ''])).toEqual(options);
    });
});

describe('filterOptions and groupOptions', () => {
    it('searches value, label, hint and group', () => {
        expect(filterOptions(options, 'MINI').map((o) => o.value)).toEqual(['gpt-4o-mini']);
        expect(filterOptions(options, 'my combo').map((o) => o.value)).toEqual(['combo-fast']);
        expect(filterOptions(options, 'anthropic').map((o) => o.value)).toEqual(['sonnet']);
        expect(filterOptions(options, ' ')).toHaveLength(4);
    });
    it('groups in first-seen order with ungrouped first', () => {
        expect(groupOptions(options).map((g) => [g.title, g.options.length])).toEqual([[null, 1], ['openai', 2], ['anthropic', 1]]);
    });
});

describe('model facts', () => {
    it('formats context windows', () => {
        expect(formatContext(8192)).toBe('8k');
        expect(formatContext(128000)).toBe('128k');
        expect(formatContext(1_000_000)).toBe('1M');
        expect(formatContext(512)).toBe('512');
    });
    it('badges only what is known', () => {
        expect(factBadges({ reasoning: true, contextWindow: 200000 })).toEqual([
            { key: 'reasoning', label: 'Reasoning', tone: 'on' },
            { key: 'context', label: '200k context', tone: 'on' },
        ]);
        expect(factBadges({ vision: false }).map((b) => b.label)).toEqual(['No vision']);
        expect(factBadges(null)).toEqual([]);
        expect(factBadges({})).toEqual([]);
    });
    it('hides a setting only when the facts say the model lacks the capability', () => {
        expect(applicability('reasoning', { reasoning: false })).toBe('hidden');
        expect(applicability('reasoning', { reasoning: true })).toBe('applies');
        expect(applicability('reasoning', {})).toBe('unconfirmed');
        expect(applicability('reasoning', undefined)).toBe('unconfirmed');
        expect(applicability('tools', null)).toBe('unconfirmed');
    });
    it('limits efforts to the ones the model supports', () => {
        const efforts = [{ value: 'default' }, { value: 'low' }, { value: 'medium' }, { value: 'high' }];
        expect(limitEfforts(efforts, { reasoningEfforts: ['low', 'high'] }, 'default').map((o) => o.value)).toEqual(['default', 'low', 'high']);
        expect(limitEfforts(efforts, { reasoningEfforts: ['low'] }, 'default', 'high').map((o) => o.value)).toEqual(['default', 'low', 'high']);
        expect(limitEfforts(efforts, {}, 'default')).toHaveLength(4);
    });
});

describe('text affordances', () => {
    it('validates as the person types and never complains about empty', () => {
        expect(localIssue({ type: 'text', maxLength: 5 }, 'abcdef')).toBe('Too long (at most 5 characters)');
        expect(localIssue({ type: 'text', minLength: 3 }, 'ab')).toBe('Too short (at least 3 characters)');
        expect(localIssue({ type: 'text', pattern: '/.*', patternHint: 'An absolute path' }, 'srv')).toBe('An absolute path');
        expect(localIssue({ type: 'text', pattern: '/.*' }, '/srv')).toBeNull();
        expect(localIssue({ type: 'text', pattern: '(' }, 'x')).toBeNull();
        expect(localIssue({ type: 'text', pattern: '/.*' }, '')).toBeNull();
        expect(localIssue({ type: 'url' }, 'ftp://x')).toBe('Must be an http(s) URL');
        expect(localIssue({ type: 'url', httpsOnly: true }, 'http://example.com')).toBe('Must be an https URL');
        expect(localIssue({ type: 'url', httpsOnly: true }, 'http://localhost:3000')).toBeNull();
    });
    it('counts characters only when there is a limit', () => {
        expect(counterText(3, 40)).toBe('3 / 40');
        expect(counterText(3, undefined)).toBeNull();
    });
    it('takes the placeholder from the default or an example in the hints', () => {
        expect(placeholderFor({ type: 'text', default: 'main' })).toBe('main');
        expect(placeholderFor({ type: 'text', patternHint: 'An absolute path, e.g. /srv/runbooks' })).toBe('/srv/runbooks');
        expect(placeholderFor({ type: 'text', help: 'Put in front of every message, for example [agent-platform].' })).toBe('[agent-platform]');
        expect(placeholderFor({ type: 'url' })).toBe('https://…');
        expect(placeholderFor({ type: 'text' })).toBeUndefined();
    });
});
