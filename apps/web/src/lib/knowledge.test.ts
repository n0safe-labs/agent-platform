import { describe, expect, it } from 'vitest';
import { groupByScope, intervalLabel, isWebUrl, parseUrlList, scopeLabel, scopePlatform, sizeLabel, sourceKindLabel, webConfig } from './knowledge';

describe('sourceKindLabel', () => {
    it('names each kind', () => {
        expect(sourceKindLabel('text')).toBe('Pages written by hand');
        expect(sourceKindLabel('web')).toBe('Website');
        expect(sourceKindLabel('plugin', 'Confluence')).toBe('Confluence');
        expect(sourceKindLabel('plugin', null)).toBe('Plugin');
    });
});

describe('scopes', () => {
    it('calls the global scope the organisation', () => {
        expect(scopeLabel('global')).toBe('Organisation');
        expect(scopeLabel('github:acme/web')).toBe('acme/web');
        expect(scopePlatform('github:acme/web')).toBe('github');
        expect(scopePlatform('global')).toBeNull();
    });
    it('groups the organisation first, then projects alphabetically', () => {
        const groups = groupByScope([{ scope: 'github:b/b', n: 1 }, { scope: 'global', n: 2 }, { scope: 'github:a/a', n: 3 }, { scope: 'github:b/b', n: 4 }]);
        expect(groups.map((group) => group.scope)).toEqual(['global', 'github:a/a', 'github:b/b']);
        expect(groups[2]?.sources.map((source) => source.n)).toEqual([1, 4]);
    });
});

describe('labels', () => {
    it('words the interval', () => {
        expect(intervalLabel(0)).toBe('Only by hand');
        expect(intervalLabel(1)).toBe('Every hour');
        expect(intervalLabel(24)).toBe('Daily');
        expect(intervalLabel(168)).toBe('Weekly');
        expect(intervalLabel(48)).toBe('Every 2 days');
        expect(intervalLabel(6)).toBe('Every 6 hours');
    });
    it('words a size', () => {
        expect(sizeLabel(120)).toBe('120 characters');
        expect(sizeLabel(2500)).toBe('2.5k characters');
        expect(sizeLabel(48_000)).toBe('48k characters');
        expect(sizeLabel(2_400_000)).toBe('2.4M characters');
    });
});

describe('parseUrlList', () => {
    it('splits on lines, commas and spaces, and drops repeats', () => {
        expect(parseUrlList('https://a.dev/docs\n\nhttps://b.dev, https://a.dev/docs').urls).toEqual(['https://a.dev/docs', 'https://b.dev']);
    });
    it('reports what is not a web address', () => {
        const result = parseUrlList('https://a.dev\nftp://x.dev\nnot a url');
        expect(result.urls).toEqual(['https://a.dev']);
        expect(result.invalid).toEqual(['ftp://x.dev', 'not', 'a', 'url']);
    });
    it('is empty for blank input', () => {
        expect(parseUrlList('  \n ')).toEqual({ urls: [], invalid: [] });
    });
    it('accepts only http and https', () => {
        expect(isWebUrl('http://localhost:3000')).toBe(true);
        expect(isWebUrl('javascript:alert(1)')).toBe(false);
    });
});

describe('webConfig', () => {
    it('leaves out an empty sitemap', () => {
        expect(webConfig({ urls: ['https://a.dev'], sitemap: ' ', maxPages: 50, sameHost: true })).toEqual({ urls: ['https://a.dev'], maxPages: 50, sameHost: true });
        expect(webConfig({ urls: [], sitemap: 'https://a.dev/sitemap.xml', maxPages: 5, sameHost: false }).sitemap).toBe('https://a.dev/sitemap.xml');
    });
});
