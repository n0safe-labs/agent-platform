import { describe, expect, it } from 'vitest';
import { SpanRecorder } from './span';
import {
    applyVersionTags,
    diffVersionTags,
    extractVersionTags,
    normalizeVersionTags,
    VERSION_ATTRIBUTE_KEYS,
} from './versions';

describe('version tags', () => {
    it('normalizes whitespace and omits empty values', () => {
        expect(normalizeVersionTags({ prompt: ' p1 ', harness: '  ', model: 'm1' })).toEqual({ prompt: 'p1', model: 'm1' });
        expect(normalizeVersionTags()).toEqual({});
        expect(normalizeVersionTags(null)).toEqual({});
    });

    it('writes tags onto span attributes and extracts them back', () => {
        const recorder = new SpanRecorder({ now: () => 1, random: () => 0.5 });
        const span = recorder.startSpan({ name: 'run', kind: 'phase', attributes: { existing: 1 } })!;
        const tagged = applyVersionTags(span, { prompt: 'p1', harness: 'h1', model: '' });
        expect(tagged).toBe(span);
        expect(span.attributes[VERSION_ATTRIBUTE_KEYS.prompt]).toBe('p1');
        expect(span.attributes[VERSION_ATTRIBUTE_KEYS.harness]).toBe('h1');
        expect(span.attributes[VERSION_ATTRIBUTE_KEYS.model]).toBeUndefined();
        expect(span.attributes.existing).toBe(1);
        expect(extractVersionTags(span)).toEqual({ prompt: 'p1', harness: 'h1' });
    });

    it('ignores non-string attributes when extracting', () => {
        const recorder = new SpanRecorder({ now: () => 1, random: () => 0.5 });
        const span = recorder.startSpan({
            name: 'run',
            kind: 'phase',
            attributes: { [VERSION_ATTRIBUTE_KEYS.prompt]: 7, [VERSION_ATTRIBUTE_KEYS.harness]: 'h1' },
        })!;
        expect(extractVersionTags(span)).toEqual({ harness: 'h1' });
    });

    it('diffs changed, added and removed tags', () => {
        const diff = diffVersionTags(
            { prompt: 'p1', harness: 'h1', model: 'm1' },
            { prompt: 'p2', harness: 'h1' },
        );
        expect(diff.changed).toEqual(['prompt']);
        expect(diff.added).toEqual([]);
        expect(diff.removed).toEqual(['model']);
        expect(diff.same).toBe(false);
        expect(diff.a).toEqual({ prompt: 'p1', harness: 'h1', model: 'm1' });
        expect(diff.b).toEqual({ prompt: 'p2', harness: 'h1' });
    });

    it('detects added tags and identical tags', () => {
        expect(diffVersionTags(undefined, { prompt: 'p1' })).toMatchObject({
            changed: [],
            added: ['prompt'],
            removed: [],
            same: false,
        });
        expect(diffVersionTags({ prompt: 'p1' }, { prompt: ' p1 ' }).same).toBe(true);
        expect(diffVersionTags(undefined, undefined).same).toBe(true);
    });

    it('rejects non-string tag values', () => {
        expect(() => normalizeVersionTags({ prompt: 1 as never })).toThrow(TypeError);
    });
});
