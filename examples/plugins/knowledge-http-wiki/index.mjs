// Example knowledge plugin (live mode): searches a wiki through a generic JSON HTTP API. Nothing is stored.
//
// Contract expected from the wiki (adapt `parseHits` / `parsePage` for a real system):
//   GET <Search URL>?q=<text>&limit=<n>[&space=<key>]  ->  { "results": [ { "id", "title", "snippet", "url", "score" } ] }
//   GET <Page URL with {id}>                           ->  { "id", "title", "body", "url", "updatedAt" }
// An optional bearer token (a secret setting) is sent as `Authorization: Bearer ...`.
//
// Only `search` and `read` are offered (no `sync`), so the platform queries the wiki live. Plain ES module, no imports.
export const MAX_BODY_CHARS = 200_000;
export const MAX_SNIPPET_CHARS = 600;
const TIMEOUT_MS = 8000;

const str = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');

/** The search URL with the query, limit and optional space filter. Query values are always URL-encoded. */
export function buildSearchUrl(base, query, limit, space) {
    const url = new URL(base);
    url.searchParams.set('q', query);
    url.searchParams.set('limit', String(Math.max(1, Math.min(50, Math.trunc(limit) || 5))));
    if (space) url.searchParams.set('space', space);
    return url.toString();
}

/** The page URL: `{id}` in the template is replaced by the URL-encoded id (an id from a result is untrusted). */
export function buildPageUrl(template, id) {
    if (typeof id !== 'string' || !id || id.length > 300) return null;
    return template.replace('{id}', encodeURIComponent(id));
}

/** Accepts `{results: []}`, `{items: []}`, `{hits: []}` or a bare array; drops entries without an id and a title. */
export function parseHits(json) {
    const list = Array.isArray(json) ? json : Array.isArray(json?.results) ? json.results : Array.isArray(json?.items) ? json.items : Array.isArray(json?.hits) ? json.hits : [];
    const hits = [];
    for (const item of list) {
        const uri = typeof item?.id === 'string' || typeof item?.id === 'number' ? String(item.id) : '';
        const title = str(item?.title, 200);
        if (!uri || !title) continue;
        hits.push({
            uri,
            title,
            snippet: str(item.snippet ?? item.excerpt, MAX_SNIPPET_CHARS),
            url: typeof item.url === 'string' && /^https?:\/\//.test(item.url) ? item.url : undefined,
            score: typeof item.score === 'number' ? item.score : undefined,
        });
    }
    return hits;
}

export function parsePage(json, uri) {
    if (!json || typeof json !== 'object' || typeof json.body !== 'string') return null;
    return {
        uri,
        title: str(json.title, 200) || uri,
        body: json.body.slice(0, MAX_BODY_CHARS),
        url: typeof json.url === 'string' && /^https?:\/\//.test(json.url) ? json.url : undefined,
        updatedAt: typeof json.updatedAt === 'string' ? json.updatedAt : undefined,
    };
}

function headers(ctx) {
    const token = ctx.secret('token');
    return { accept: 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) };
}

async function getJson(ctx, url) {
    const response = await ctx.fetch(url, { headers: headers(ctx), signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`The wiki answered ${response.status}`);
    return response.json();
}

export default {
    manifest: {
        id: 'http-wiki',
        kind: 'knowledge',
        name: 'HTTP wiki (live)',
        description: 'Searches a wiki through a JSON search endpoint, live. Nothing is copied into the platform.',
        version: '1.0.0',
        sdk: 2,
        config: [
            { type: 'url', key: 'searchUrl', label: 'Search URL', required: true, httpsOnly: true, help: 'Called with ?q=<text>&limit=<n>.', group: 'Connection' },
            { type: 'url', key: 'pageUrl', label: 'Page URL', required: true, httpsOnly: true, help: 'Must contain {id}, e.g. https://wiki.example.com/api/pages/{id}.', group: 'Connection' },
            { type: 'secret', key: 'token', label: 'API token', help: 'Optional. Sent as a bearer token.', group: 'Connection' },
        ],
        sourceConfig: [{ type: 'text', key: 'space', label: 'Space', maxLength: 80, help: 'Optional: only search this space.' }],
    },

    async check(ctx) {
        const { searchUrl, pageUrl } = ctx.config;
        if (typeof searchUrl !== 'string' || typeof pageUrl !== 'string') return { ready: false, detail: 'Set the search and page URLs' };
        if (!pageUrl.includes('{id}')) return { ready: false, detail: 'The page URL must contain {id}' };
        try {
            await getJson(ctx, buildSearchUrl(searchUrl, 'test', 1));
            return { ready: true };
        } catch (error) {
            return { ready: false, detail: error instanceof Error ? error.message : String(error) };
        }
    },

    async search(ctx, source, query, options) {
        const json = await getJson(ctx, buildSearchUrl(String(ctx.config.searchUrl), query, options.limit, typeof source?.space === 'string' ? source.space : ''));
        return parseHits(json).slice(0, options.limit);
    },

    async read(ctx, source, uri) {
        const url = buildPageUrl(String(ctx.config.pageUrl), uri);
        if (!url) return null;
        return parsePage(await getJson(ctx, url), uri);
    },
};
