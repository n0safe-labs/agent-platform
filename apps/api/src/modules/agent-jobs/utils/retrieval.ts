/**
 * Finding the memories that matter for a task. Lexical BM25, in process, dependency free.
 *
 * ponytail: no embeddings. A memory about "login throttling" will not be found by a query that says "rate limiting the
 * sign-in" unless they share words (tags help: ask agents to tag memories with the words people use). Ceiling: paraphrase.
 * Upgrade path: embed memories and queries with the provider's /embeddings endpoint and blend the two scores behind the same
 * `rank` signature; nothing outside this file would change.
 */
export interface Doc {
    id: string;
    title: string;
    body: string;
    tags?: readonly string[];
    /** Multiplies the score (a pinned memory counts more). */
    boost?: number;
    /** When it was written: a newer memory is slightly preferred. */
    at?: Date | string | number | null;
}

const STOP = new Set([
    'the', 'and', 'for', 'with', 'this', 'that', 'from', 'have', 'has', 'are', 'was', 'were', 'not', 'but', 'you', 'your', 'when', 'what', 'how', 'why',
    'can', 'should', 'would', 'could', 'into', 'out', 'about', 'after', 'before', 'over', 'under', 'then', 'than', 'them', 'they', 'its', 'our', 'any', 'all',
    'use', 'used', 'using', 'make', 'need', 'needs', 'will', 'just', 'also', 'there', 'here', 'been', 'being', 'does', 'did', 'doing',
]);

/** Lower-case word tokens, with a light plural/ing stem so "payments" finds "payment". */
export function tokens(text: string | null | undefined): string[] {
    if (!text) return [];
    return text
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((token) => token.length >= 2 && !STOP.has(token))
        .map((token) => (token.length > 4 && token.endsWith('ies') ? `${token.slice(0, -3)}y` : token.length > 4 && token.endsWith('s') && !token.endsWith('ss') ? token.slice(0, -1) : token));
}

const K1 = 1.5;
const B = 0.75;
const TITLE_WEIGHT = 3;
const TAG_WEIGHT = 2;

function bag(doc: Doc): Map<string, number> {
    const counts = new Map<string, number>();
    const add = (list: string[], weight: number) => {
        for (const token of list) counts.set(token, (counts.get(token) ?? 0) + weight);
    };
    add(tokens(doc.title), TITLE_WEIGHT);
    add((doc.tags ?? []).flatMap((tag) => tokens(tag)), TAG_WEIGHT);
    add(tokens(doc.body), 1);
    return counts;
}

const ageDays = (at: Doc['at'], now: number): number | null => {
    if (at === null || at === undefined) return null;
    const time = at instanceof Date ? at.getTime() : new Date(at).getTime();
    return Number.isFinite(time) ? Math.max(0, (now - time) / 86_400_000) : null;
};

/**
 * The documents that best answer `query`, best first. A document with no word in common with the query is never returned, so
 * an unrelated memory is never offered just to fill the list.
 */
export function rank<T extends Doc>(query: string, docs: readonly T[], options: { limit?: number; now?: number } = {}): Array<{ doc: T; score: number }> {
    const queryTokens = [...new Set(tokens(query))];
    if (!queryTokens.length || !docs.length) return [];
    const bags = docs.map(bag);
    const lengths = bags.map((counts) => [...counts.values()].reduce((sum, value) => sum + value, 0));
    const average = lengths.reduce((sum, value) => sum + value, 0) / docs.length || 1;
    const frequency = new Map<string, number>();
    for (const counts of bags) for (const token of counts.keys()) frequency.set(token, (frequency.get(token) ?? 0) + 1);
    const now = options.now ?? Date.now();

    const scored = docs.map((doc, index) => {
        let score = 0;
        for (const token of queryTokens) {
            const tf = bags[index].get(token) ?? 0;
            if (!tf) continue;
            const df = frequency.get(token) ?? 0;
            const idf = Math.log(1 + (docs.length - df + 0.5) / (df + 0.5));
            score += idf * ((tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * lengths[index]) / average)));
        }
        if (score <= 0) return { doc, score: 0 };
        const days = ageDays(doc.at, now);
        const recent = days === null ? 1 : 1 + 0.2 * Math.exp(-days / 90);
        return { doc, score: score * (doc.boost ?? 1) * recent };
    });
    return scored
        .filter((entry) => entry.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, options.limit ?? 5);
}
