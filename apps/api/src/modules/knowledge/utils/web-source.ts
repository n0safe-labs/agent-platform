import { decodeEntities } from './html-to-text';
import { UnsafeUrlError, parseSafeUrl } from './safe-fetch';

/** The settings of a `web` source, validated. */
export interface WebConfig {
    urls: string[];
    sitemap: string | null;
    maxPages: number;
    sameHostOnly: boolean;
}

export const DEFAULT_MAX_PAGES = 50;
export const MAX_PAGES_LIMIT = 300;

type ConfigValue = string | number | boolean | string[];

/** Reads the settings of a web source. Throws a message a person can act on. Hosts are checked later, when fetched. */
export function parseWebConfig(config: Record<string, ConfigValue | undefined>): WebConfig {
    const rawUrls = config.urls;
    const list = Array.isArray(rawUrls) ? rawUrls : typeof rawUrls === 'string' ? rawUrls.split(/[\s,]+/) : [];
    const urls: string[] = [];
    for (const entry of list) {
        const value = entry.trim();
        if (!value) continue;
        let url: URL;
        try {
            url = parseSafeUrl(value);
        } catch (error) {
            throw new Error(error instanceof UnsafeUrlError ? error.message : `"${value.slice(0, 80)}" is not a valid URL`);
        }
        url.hash = '';
        if (!urls.includes(url.toString())) urls.push(url.toString());
    }
    if (!urls.length) throw new Error('A web source needs at least one URL');
    if (urls.length > 50) throw new Error('A web source takes at most 50 starting URLs (use a sitemap for more)');

    let sitemap: string | null = null;
    if (typeof config.sitemap === 'string' && config.sitemap.trim()) {
        try {
            sitemap = parseSafeUrl(config.sitemap).toString();
        } catch (error) {
            throw new Error(error instanceof UnsafeUrlError ? `Sitemap: ${error.message}` : 'The sitemap is not a valid URL');
        }
    }
    const pages = typeof config.maxPages === 'number' ? config.maxPages : typeof config.maxPages === 'string' ? Number(config.maxPages) : DEFAULT_MAX_PAGES;
    const maxPages = Number.isFinite(pages) ? Math.min(MAX_PAGES_LIMIT, Math.max(1, Math.floor(pages))) : DEFAULT_MAX_PAGES;
    // The dashboard writes `sameHost`; `sameHostOnly` is accepted as an alias. Default: stay on the starting hosts.
    const same = config.sameHost ?? config.sameHostOnly;
    const sameHostOnly = same === undefined ? true : same === true || same === 'true';
    return { urls, sitemap, maxPages, sameHostOnly };
}

const SKIPPED_EXTENSIONS = /\.(?:png|jpe?g|gif|svg|webp|ico|bmp|pdf|zip|gz|tgz|tar|rar|7z|mp3|mp4|mov|avi|webm|css|js|mjs|json|xml|woff2?|ttf|eot|exe|dmg|iso|csv|xlsx?|docx?|pptx?)$/i;

/** An absolute http(s) URL without a fragment, or null when the link is not a page worth indexing (`anyExtension`: a sitemap entry, which may be an .xml). */
export function normalizeLink(href: string, base: string, options: { anyExtension?: boolean } = {}): string | null {
    const trimmed = href.trim();
    if (!trimmed || /^(?:mailto|tel|javascript|data|ftp|file):/i.test(trimmed)) return null;
    let url: URL;
    try {
        url = new URL(trimmed, base);
    } catch {
        return null;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.username || url.password) return null;
    if (!options.anyExtension && SKIPPED_EXTENSIONS.test(url.pathname)) return null;
    url.hash = '';
    return url.toString();
}

/** Whether to follow `link` from a crawl that started at `seeds`. */
export function shouldFollow(link: string, seeds: readonly string[], sameHostOnly: boolean): boolean {
    if (!sameHostOnly) return true;
    try {
        const host = new URL(link).hostname;
        return seeds.some((seed) => new URL(seed).hostname === host);
    } catch {
        return false;
    }
}

export interface Sitemap {
    /** Page URLs. */
    urls: string[];
    /** A sitemap index points at other sitemaps. */
    sitemaps: string[];
}

/** `<loc>` entries of a sitemap or sitemap index. */
export function parseSitemap(xml: string): Sitemap {
    const index = /<sitemapindex[\s>]/i.test(xml);
    const found: string[] = [];
    const pattern = /<loc>\s*(?:<!\[CDATA\[([^\]]*)\]\]>|([^<]*?))\s*<\/loc>/gi;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(xml)) !== null && found.length < 5000) {
        const value = decodeEntities((match[1] ?? match[2] ?? '').trim());
        if (value) found.push(value);
    }
    return index ? { urls: [], sitemaps: found } : { urls: found, sitemaps: [] };
}
