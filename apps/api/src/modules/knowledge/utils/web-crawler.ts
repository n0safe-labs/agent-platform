import { htmlToText } from './html-to-text';
import type { SafeFetchResult } from './safe-fetch';
import { normalizeLink, parseSitemap, shouldFollow, type WebConfig } from './web-source';

export interface CrawledPage {
    /** The address after redirects, without a fragment: the page's identity. */
    uri: string;
    title: string;
    body: string;
}

export interface CrawlResult {
    pages: CrawledPage[];
    failures: Array<{ url: string; error: string }>;
}

export type PageFetcher = (url: string, accept?: readonly string[]) => Promise<SafeFetchResult>;

const SITEMAP_TYPES = ['application/xml', 'text/xml', 'text/plain'] as const;
const MAX_SITEMAPS = 5;
const MIN_BODY = 20;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function titleOfText(body: string, url: string): string {
    const heading = /^#{1,3}\s+(.+)$/m.exec(body);
    if (heading) return heading[1].trim().slice(0, 200);
    try {
        const parsed = new URL(url);
        return `${parsed.hostname}${parsed.pathname}`.replace(/\/$/, '').slice(0, 200);
    } catch {
        return url.slice(0, 200);
    }
}

/**
 * Collects the pages of a web source: the starting URLs, the URLs of its sitemap, and (within the page budget) the links
 * they lead to. At most `concurrency` requests at a time. A page that fails is reported, never fatal.
 */
export async function crawlWeb(config: WebConfig, fetchPage: PageFetcher, options: { concurrency?: number } = {}): Promise<CrawlResult> {
    const concurrency = options.concurrency ?? 3;
    const seeds = [...config.urls, ...(config.sitemap ? [config.sitemap] : [])];
    const queue: string[] = [];
    const queued = new Set<string>();
    const failures: CrawlResult['failures'] = [];
    const pages = new Map<string, CrawledPage>();
    const enqueue = (url: string | null) => {
        if (!url || queued.has(url) || queued.size >= config.maxPages * 5) return;
        queued.add(url);
        queue.push(url);
    };

    for (const url of config.urls) enqueue(url);
    if (config.sitemap) {
        const pending = [config.sitemap];
        const read = new Set<string>();
        while (pending.length && read.size < MAX_SITEMAPS) {
            const sitemapUrl = pending.shift() as string;
            if (read.has(sitemapUrl)) continue;
            read.add(sitemapUrl);
            try {
                const xml = await fetchPage(sitemapUrl, SITEMAP_TYPES);
                const parsed = parseSitemap(xml.body);
                for (const entry of parsed.urls) {
                    const link = normalizeLink(entry, xml.url);
                    if (link && shouldFollow(link, seeds, config.sameHostOnly)) enqueue(link);
                }
                for (const entry of parsed.sitemaps) {
                    const link = normalizeLink(entry, xml.url, { anyExtension: true });
                    if (link && shouldFollow(link, seeds, config.sameHostOnly)) pending.push(link);
                }
            } catch (error) {
                failures.push({ url: sitemapUrl, error: error instanceof Error ? error.message : String(error) });
            }
        }
    }

    let attempts = 0;
    let active = 0;
    const worker = async (): Promise<void> => {
        for (;;) {
            if (attempts >= config.maxPages) return;
            const url = queue.shift();
            if (!url) {
                if (active === 0) return;
                await sleep(15);
                continue;
            }
            attempts++;
            active++;
            try {
                const result = await fetchPage(url);
                const html = result.contentType === 'text/html' || result.contentType === 'application/xhtml+xml';
                let title: string;
                let body: string;
                if (html) {
                    const converted = htmlToText(result.body);
                    title = converted.title || titleOfText(converted.text, result.url);
                    body = converted.text;
                    for (const href of converted.links) {
                        const link = normalizeLink(href, result.url);
                        if (link && shouldFollow(link, seeds, config.sameHostOnly)) enqueue(link);
                    }
                } else {
                    body = result.body.trim();
                    title = titleOfText(body, result.url);
                }
                const uri = normalizeLink(result.url, result.url) ?? result.url;
                if (body.length >= MIN_BODY && !pages.has(uri)) pages.set(uri, { uri, title, body });
            } catch (error) {
                failures.push({ url, error: error instanceof Error ? error.message : String(error) });
            } finally {
                active--;
            }
        }
    };
    await Promise.all(Array.from({ length: Math.max(1, concurrency) }, () => worker()));
    return { pages: [...pages.values()], failures };
}
