import { describe, expect, it } from 'vitest';
import type { SafeFetchResult } from './safe-fetch';
import { crawlWeb, type PageFetcher } from './web-crawler';
import type { WebConfig } from './web-source';

const config = (extra: Partial<WebConfig> = {}): WebConfig => ({ urls: ['https://docs.example.com/'], sitemap: null, maxPages: 50, sameHostOnly: true, ...extra });
const html = (body: string): SafeFetchResult => ({ url: '', status: 200, contentType: 'text/html', body });

function site(pages: Record<string, string>, track?: { max: number; now: number }): PageFetcher {
    return async (url) => {
        if (track) {
            track.now++;
            track.max = Math.max(track.max, track.now);
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
        if (track) track.now--;
        const key = url.replace(/#.*/, '');
        if (!(key in pages)) throw new Error('HTTP 404');
        const isXml = key.endsWith('.xml');
        return { ...html(pages[key]), url: key, contentType: isXml ? 'application/xml' : 'text/html' };
    };
}

const body = (title: string, links: string[]) => `<html><head><title>${title}</title></head><body><main><h1>${title}</h1><p>${'Some documentation text. '.repeat(3)}</p>${links.map((l) => `<a href="${l}">x</a>`).join('')}</main></body></html>`;

describe('crawlWeb', () => {
    it('follows same-host links once and ignores other hosts', async () => {
        const fetcher = site({
            'https://docs.example.com/': body('Home', ['/a', '/b#frag', 'https://other.com/x']),
            'https://docs.example.com/a': body('A', ['/', '/b']),
            'https://docs.example.com/b': body('B', []),
        });
        const result = await crawlWeb(config(), fetcher);
        expect(result.pages.map((p) => p.title).sort()).toEqual(['A', 'B', 'Home']);
        expect(result.failures).toEqual([]);
    });

    it('stops at maxPages', async () => {
        const many: Record<string, string> = { 'https://docs.example.com/': body('Home', Array.from({ length: 20 }, (_, i) => `/p${i}`)) };
        for (let i = 0; i < 20; i++) many[`https://docs.example.com/p${i}`] = body(`P${i}`, []);
        const result = await crawlWeb(config({ maxPages: 5 }), site(many));
        expect(result.pages).toHaveLength(5);
    });

    it('never runs more than three requests at once', async () => {
        const many: Record<string, string> = { 'https://docs.example.com/': body('Home', Array.from({ length: 15 }, (_, i) => `/p${i}`)) };
        for (let i = 0; i < 15; i++) many[`https://docs.example.com/p${i}`] = body(`P${i}`, []);
        const track = { max: 0, now: 0 };
        await crawlWeb(config(), site(many, track));
        expect(track.max).toBeLessThanOrEqual(3);
        expect(track.max).toBeGreaterThan(1);
    });

    it('reads the sitemap, including an index, and reports failures without stopping', async () => {
        const fetcher = site({
            'https://docs.example.com/': body('Home', []),
            'https://docs.example.com/sitemap.xml': '<sitemapindex><sitemap><loc>https://docs.example.com/s1.xml</loc></sitemap></sitemapindex>',
            'https://docs.example.com/s1.xml': '<urlset><url><loc>https://docs.example.com/one</loc></url><url><loc>https://docs.example.com/missing</loc></url></urlset>',
            'https://docs.example.com/one': body('One', []),
        });
        const result = await crawlWeb(config({ sitemap: 'https://docs.example.com/sitemap.xml' }), fetcher);
        expect(result.pages.map((p) => p.title).sort()).toEqual(['Home', 'One']);
        expect(result.failures).toEqual([{ url: 'https://docs.example.com/missing', error: 'HTTP 404' }]);
    });

    it('skips pages with no text', async () => {
        const result = await crawlWeb(config(), site({ 'https://docs.example.com/': '<html><body><p>hi</p></body></html>' }));
        expect(result.pages).toEqual([]);
    });
});
