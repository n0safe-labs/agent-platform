import { describe, expect, it } from 'vitest';
import { parseManifest, validateConfig, type ConfigField, SDK_VERSION } from '@agent-platform/plugin-sdk';

const check = (fields: ConfigField[], input: Record<string, unknown>) => validateConfig(fields, input);
const issues = (fields: ConfigField[], input: Record<string, unknown>) => {
    const result = check(fields, input);
    return result.ok ? [] : result.issues.map((issue) => `${issue.key}: ${issue.message}`);
};

describe('number settings', () => {
    const field: ConfigField = { type: 'number', key: 'timeout', label: 'Timeout', min: 10, max: 900, step: 10, unit: 'seconds', default: 180 };

    it('accepts numbers and numeric text within the range, and applies the default', () => {
        expect(check([field], { timeout: 60 })).toEqual({ ok: true, values: { timeout: 60 } });
        expect(check([field], { timeout: '60' })).toEqual({ ok: true, values: { timeout: 60 } });
        expect(check([field], {})).toEqual({ ok: true, values: { timeout: 180 } });
    });

    it('refuses what is not a number, out of range, or fractional when whole numbers are meant', () => {
        expect(issues([field], { timeout: 'soon' })).toEqual(['timeout: Must be a number']);
        expect(issues([field], { timeout: 5 })).toEqual(['timeout: Must be between 10 and 900 seconds']);
        expect(issues([field], { timeout: 901 })).toEqual(['timeout: Must be between 10 and 900 seconds']);
        expect(issues([field], { timeout: 12.5 })).toEqual(['timeout: Must be a whole number']);
        expect(issues([field], { timeout: Number.NaN })).toEqual(['timeout: Must be a number']);
    });

    it('allows fractions only when asked for, and an unset optional number stays unset', () => {
        const fraction: ConfigField = { type: 'number', key: 't', label: 'T', min: 0, max: 2, step: 0.1, integer: false };
        expect(check([fraction], { t: 0.3 })).toEqual({ ok: true, values: { t: 0.3 } });
        expect(check([fraction], {})).toEqual({ ok: true, values: {} });
        expect(issues([fraction], { t: 2.5 })).toHaveLength(1);
        expect(issues([{ ...fraction, required: true }], {})).toEqual(['t: Required']);
    });
});

describe('multiselect settings', () => {
    const field: ConfigField = { type: 'multiselect', key: 'events', label: 'Events', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }, { value: 'c', label: 'C' }], required: true, maxItems: 2, default: ['a'] };

    it('takes a list of the offered options, drops duplicates, and defaults', () => {
        expect(check([field], { events: ['a', 'b', 'a'] })).toEqual({ ok: true, values: { events: ['a', 'b'] } });
        expect(check([field], {})).toEqual({ ok: true, values: { events: ['a'] } });
    });

    it('refuses a stranger, a non-list, an empty required list and too many', () => {
        expect(issues([field], { events: ['z'] })).toEqual(['events: “z” is not one of the allowed options']);
        expect(issues([field], { events: 'a' })).toEqual(['events: Must be a list of options']);
        expect(issues([field], { events: [] })).toEqual(['events: Choose at least one']);
        expect(issues([field], { events: ['a', 'b', 'c'] })).toEqual(['events: Choose at most 2']);
    });
});

describe('list settings', () => {
    const field: ConfigField = { type: 'list', key: 'projects', label: 'Projects', itemPattern: '[A-Za-z0-9_./*-]+', itemHint: 'Letters, digits and ./_-* only', itemMaxLength: 20, maxItems: 3 };

    it('trims, drops blanks and case-insensitive duplicates', () => {
        expect(check([field], { projects: [' acme/* ', '', 'ACME/*', 'PORTAL'] })).toEqual({ ok: true, values: { projects: ['acme/*', 'PORTAL'] } });
        expect(check([field], { projects: [] })).toEqual({ ok: true, values: { projects: [] } });
    });

    it('refuses a bad item with the hint, a too long one, and too many', () => {
        expect(issues([field], { projects: ['ok', 'no spaces here'] })).toEqual(['projects: “no spaces here”: Letters, digits and ./_-* only']);
        expect(issues([field], { projects: ['x'.repeat(21)] })[0]).toContain('too long');
        expect(issues([field], { projects: ['a', 'b', 'c', 'd'] })).toEqual(['projects: At most 3 entries']);
        expect(issues([field], { projects: 'a' })).toEqual(['projects: Must be a list']);
    });

    it('a required list needs one entry', () => {
        expect(issues([{ ...field, required: true }], { projects: [] })).toEqual(['projects: Add at least one']);
    });
});

describe('text and url settings', () => {
    it('checks length and pattern, with the manifest\'s own hint', () => {
        const field: ConfigField = { type: 'text', key: 'model', label: 'Model', minLength: 2, maxLength: 10, pattern: '[a-z0-9-]+', patternHint: 'Lower-case letters, digits and -' };
        expect(check([field], { model: 'gpt-4o' })).toEqual({ ok: true, values: { model: 'gpt-4o' } });
        expect(issues([field], { model: 'G' })).toEqual(['model: Too short (at least 2 characters)']);
        expect(issues([field], { model: 'GPT 4o' })).toEqual(['model: Lower-case letters, digits and -']);
        expect(issues([field], { model: 'x'.repeat(11) })).toEqual(['model: Too long (at most 10 characters)']);
    });

    it('an invalid pattern in a manifest never blocks the form', () => {
        expect(check([{ type: 'text', key: 'k', label: 'K', pattern: '([' }], { k: 'anything' })).toEqual({ ok: true, values: { k: 'anything' } });
    });

    it('httpsOnly refuses plain http except on this machine', () => {
        const field: ConfigField = { type: 'url', key: 'u', label: 'U', httpsOnly: true };
        expect(check([field], { u: 'https://h.example/x/' })).toEqual({ ok: true, values: { u: 'https://h.example/x' } });
        expect(issues([field], { u: 'http://h.example/x' })).toEqual(['u: Must be an https URL']);
        expect(check([field], { u: 'http://localhost:3000' }).ok).toBe(true);
    });
});

describe('unknown settings and the manifest', () => {
    it('still rejects a setting that does not exist', () => {
        expect(issues([{ type: 'toggle', key: 'on', label: 'On' }], { off: true })).toEqual(['off: Unknown setting']);
    });

    it('accepts the new kinds and groups in a manifest', () => {
        const manifest = parseManifest({
            id: 'demo',
            kind: 'harness',
            name: 'Demo',
            description: 'x',
            version: '1.0.0',
            sdk: SDK_VERSION,
            config: [
                { type: 'number', key: 'n', label: 'N', min: 1, max: 5, group: 'Limits' },
                { type: 'list', key: 'l', label: 'L', group: 'Limits' },
                { type: 'multiselect', key: 'm', label: 'M', options: [{ value: 'a', label: 'A', hint: 'first' }] },
            ],
        });
        expect(manifest.config.map((field) => field.type)).toEqual(['number', 'list', 'multiselect']);
        expect(() => parseManifest({ ...manifest, config: [{ type: 'number', key: 'n', label: 'N', min: 1 }] })).toThrow();
    });
});
