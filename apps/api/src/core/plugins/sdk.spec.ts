import { describe, expect, it } from 'vitest';
import { PluginManifestError, parseManifest, validateConfig, defineAgentProvider, definePlatform, provides, type ConfigField } from '@agent-platform/plugin-sdk';

const base = { id: 'demo', kind: 'agent-provider', name: 'Demo', description: 'd', version: '1.0.0', sdk: 2, config: [] };

describe('parseManifest', () => {
    it('accepts a valid manifest and applies the config default', () => {
        const { config, ...rest } = base;
        expect(parseManifest(rest).config).toEqual([]);
        expect(parseManifest(base).id).toBe('demo');
        expect(parseManifest({ ...base, id: '9router' }).id).toBe('9router');
        expect(parseManifest({ ...base, id: 'reviewer', kind: 'harness' }).kind).toBe('harness');
    });

    it.each([
        [{ ...base, id: 'Bad Id' }, 'id'],
        [{ ...base, id: '-router' }, 'id'], // must start with a letter or digit (used in URLs and settings)
        [{ ...base, id: 'a/../b' }, 'id'],
        [{ ...base, kind: 'weird' }, 'kind'],
        [{ ...base, sdk: 1 }, 'sdk'], // plugins built for an older SDK are refused with the field named
        [{ ...base, kind: 'platform' }, 'provides'], // a platform must say what it is for
        [{ ...base, provides: ['work-source'] }, 'provides'], // only platforms declare capabilities
        [{ ...base, kind: 'platform', provides: ['work-source', 'work-source'] }, 'duplicate'],
        [{ ...base, kind: 'platform', provides: ['teleporter'] }, 'provides'],
        [{ ...base, name: '' }, 'name'],
        [{ ...base, config: [{ type: 'secret', key: 'bad key', label: 'x' }] }, 'config'],
        [{ ...base, config: [{ type: 'select', key: 'a', label: 'x', options: [] }] }, 'config'],
    ])('rejects %j', (manifest, where) => {
        expect(() => parseManifest(manifest)).toThrow(PluginManifestError);
        expect(() => parseManifest(manifest)).toThrow(where);
    });

    it('rejects duplicate setting keys', () => {
        const config = [
            { type: 'toggle', key: 'a', label: 'A' },
            { type: 'toggle', key: 'a', label: 'A again' },
        ];
        expect(() => parseManifest({ ...base, config })).toThrow('duplicate config key');
    });

    it('accepts platforms with one or both capabilities', () => {
        expect(parseManifest({ ...base, kind: 'platform', provides: ['work-source'] }).provides).toEqual(['work-source']);
        expect(parseManifest({ ...base, kind: 'platform', provides: ['work-source', 'code-host'] }).provides).toHaveLength(2);
    });

    it('define helpers enforce the kind', () => {
        const provider = { manifest: base } as never;
        expect(() => definePlatform(provider)).toThrow('must have kind "platform"');
        expect(() => defineAgentProvider({ manifest: { ...base, kind: 'notifier' } } as never)).toThrow('must have kind "agent-provider"');
        expect(defineAgentProvider(provider)).toBe(provider);
    });

    it('definePlatform checks that the facets match the declared capabilities, in both directions', () => {
        const manifest = (provided: string[]) => ({ ...base, kind: 'platform', provides: provided });
        const facets = { workSource: {}, codeHost: {} };
        expect(() => definePlatform({ manifest: manifest(['work-source']) } as never)).toThrow('provides work-source but has no workSource facet');
        expect(() => definePlatform({ manifest: manifest(['code-host']) } as never)).toThrow('provides code-host but has no codeHost facet');
        expect(() => definePlatform({ manifest: manifest(['work-source']), workSource: facets.workSource, codeHost: facets.codeHost } as never)).toThrow('has a codeHost facet');
        const both = { manifest: manifest(['work-source', 'code-host']), ...facets } as never;
        expect(definePlatform(both)).toBe(both);
        expect(provides(both, 'code-host')).toBe(true);
        expect(provides({ manifest: base } as never, 'code-host')).toBe(false);
    });
});

describe('validateConfig', () => {
    const fields: ConfigField[] = [
        { type: 'secret', key: 'apiKey', label: 'Key', required: true },
        { type: 'url', key: 'baseUrl', label: 'URL', default: 'http://localhost:20128' },
        { type: 'select', key: 'mode', label: 'Mode', default: 'a', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] },
        { type: 'toggle', key: 'verbose', label: 'Verbose', default: false },
        { type: 'text', key: 'note', label: 'Note', maxLength: 10 },
    ];

    it('applies defaults and normalizes urls', () => {
        const result = validateConfig(fields, { apiKey: 'sk-abcdef' });
        expect(result).toEqual({ ok: true, values: { apiKey: 'sk-abcdef', baseUrl: 'http://localhost:20128', mode: 'a', verbose: false } });
        const custom = validateConfig(fields, { apiKey: 'sk-abcdef', baseUrl: 'https://router.example.com/' });
        expect(custom.ok && custom.values.baseUrl).toBe('https://router.example.com');
    });

    it('requires secrets only when none is stored yet; empty means unchanged', () => {
        expect(validateConfig(fields, {})).toMatchObject({ ok: false });
        expect(validateConfig(fields, {}, { secretsSet: ['apiKey'] })).toMatchObject({ ok: true });
        const unchanged = validateConfig(fields, { apiKey: '' }, { secretsSet: ['apiKey'] });
        expect(unchanged.ok && 'apiKey' in unchanged.values).toBe(false);
    });

    it('rejects unknown keys (a typo must not silently save nothing), bad urls, bad selects, bad types', () => {
        const bad = (input: Record<string, unknown>) => {
            const result = validateConfig(fields, { apiKey: 'sk-abcdef', ...input });
            return result.ok ? [] : result.issues.map((issue) => issue.key);
        };
        expect(bad({ nope: 1 })).toEqual(['nope']);
        expect(bad({ baseUrl: 'ftp://x' })).toEqual(['baseUrl']);
        expect(bad({ baseUrl: 'javascript:alert(1)' })).toEqual(['baseUrl']);
        expect(bad({ mode: 'c' })).toEqual(['mode']);
        expect(bad({ verbose: 'yes' })).toEqual(['verbose']);
        expect(bad({ note: 'x'.repeat(11) })).toEqual(['note']);
        expect(bad({ apiKey: 'a b c d' })).toEqual(['apiKey']); // secrets cannot contain whitespace
        expect(bad({ apiKey: 'abc' })).toEqual(['apiKey']); // too short to be a real key
    });
});
