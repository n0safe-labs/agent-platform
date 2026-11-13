import { describe, expect, it } from 'vitest';
import { normalizeLink, parseSitemap, parseWebConfig, shouldFollow } from './web-source';

describe('parseWebConfig', () => {
    it('applies the defaults and de-duplicates urls', () => {
        expect(parseWebConfig({ urls: ['https://docs.example.com/a#x', 'https://docs.example.com/a'] })).toEqual({
            urls: ['https://docs.example.com/a'],
            sitemap: null,
            maxPages: 50,
            sameHostOnly: true,
        });
    });
    it('clamps maxPages and reads a sitemap', () => {
        const config = parseWebConfig({ urls: 'https://a.example.com, https://b.example.com', sitemap: 'https://a.example.com/sitemap.xml', maxPages: 9999, sameHostOnly: false });
        expect(config.urls).toHaveLength(2);
        expect(config.maxPages).toBe(300);
        expect(config.sameHostOnly).toBe(false);
        expect(config.sitemap).toBe('https://a.example.com/sitemap.xml');
        expect(parseWebConfig({ urls: ['https://a.example.com'], maxPages: 0 }).maxPages).toBe(1);
    });
    it('reads sameHost (the dashboard key) and the sameHostOnly alias', () => {
        expect(parseWebConfig({ urls: ['https://a.example.com'], sameHost: false }).sameHostOnly).toBe(false);
        expect(parseWebConfig({ urls: ['https://a.example.com'], sameHostOnly: false }).sameHostOnly).toBe(false);
        expect(parseWebConfig({ urls: ['https://a.example.com'], sameHost: true, sameHostOnly: false }).sameHostOnly).toBe(true);
        expect(parseWebConfig({ urls: ['https://a.example.com'] }).sameHostOnly).toBe(true);
    });
    it('needs at least one valid, safe URL', () => {
        expect(() => parseWebConfig({})).toThrow(/at least one/);
        expect(() => parseWebConfig({ urls: [] })).toThrow(/at least one/);
        expect(() => parseWebConfig({ urls: ['not a url'] })).toThrow();
        expect(() => parseWebConfig({ urls: ['http://169.254.169.254/'] })).toThrow(/private/);
        expect(() => parseWebConfig({ urls: ['https://u:p@example.com'] })).toThrow(/credentials/);
        expect(() => parseWebConfig({ urls: ['https://example.com'], sitemap: 'ftp://example.com/s.xml' })).toThrow(/Sitemap/);
    });
});

describe('normalizeLink', () => {
    it('resolves, drops fragments and refuses non-pages', () => {
        expect(normalizeLink('../guide#top', 'https://example.com/docs/intro')).toBe('https://example.com/guide');
        expect(normalizeLink('/a.png', 'https://example.com/')).toBeNull();
        expect(normalizeLink('mailto:x@example.com', 'https://example.com/')).toBeNull();
        expect(normalizeLink('javascript:void(0)', 'https://example.com/')).toBeNull();
        expect(normalizeLink('', 'https://example.com/')).toBeNull();
    });
});

describe('shouldFollow', () => {
    it('keeps to the seed hosts unless told otherwise', () => {
        expect(shouldFollow('https://docs.example.com/x', ['https://docs.example.com/'], true)).toBe(true);
        expect(shouldFollow('https://other.com/x', ['https://docs.example.com/'], true)).toBe(false);
        expect(shouldFollow('https://other.com/x', ['https://docs.example.com/'], false)).toBe(true);
    });
});

describe('parseSitemap', () => {
    it('reads page urls, with entities and CDATA', () => {
        const xml = `<?xml version="1.0"?><urlset><url><loc>https://example.com/a?x=1&amp;y=2</loc></url><url><loc> <![CDATA[https://example.com/b]]> </loc></url></urlset>`;
        expect(parseSitemap(xml)).toEqual({ urls: ['https://example.com/a?x=1&y=2', 'https://example.com/b'], sitemaps: [] });
    });
    it('reads a sitemap index as sitemaps', () => {
        const xml = `<sitemapindex><sitemap><loc>https://example.com/s1.xml</loc></sitemap><sitemap><loc>https://example.com/s2.xml</loc></sitemap></sitemapindex>`;
        expect(parseSitemap(xml)).toEqual({ urls: [], sitemaps: ['https://example.com/s1.xml', 'https://example.com/s2.xml'] });
    });
});
