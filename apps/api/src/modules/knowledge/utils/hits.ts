import { tokens } from '../../agent-jobs/utils/retrieval';

export interface KnowledgeHitView {
    sourceId: string;
    sourceName: string;
    uri: string;
    title: string;
    url: string | null;
    snippet: string;
    score: number;
}

export const MAX_SNIPPET = 400;

/**
 * About `max` characters of `text` around the first place the query's words appear, so a hit shows why it matched.
 */
export function makeSnippet(text: string, query: string, max = MAX_SNIPPET): string {
    const flat = text.replace(/\s+/g, ' ').trim();
    if (flat.length <= max) return flat;
    const lower = flat.toLowerCase();
    let at = -1;
    for (const word of tokens(query)) {
        const found = lower.indexOf(word);
        if (found >= 0 && (at < 0 || found < at)) at = found;
    }
    let start = at <= 60 ? 0 : at - 60;
    if (start > 0) {
        const space = flat.indexOf(' ', start);
        if (space >= 0 && space - start < 30) start = space + 1;
    }
    const budget = max - (start > 0 ? 1 : 0) - 1;
    let slice = flat.slice(start, start + budget);
    const reachesEnd = start + budget >= flat.length;
    if (!reachesEnd) {
        const space = slice.lastIndexOf(' ');
        if (space > budget * 0.6) slice = slice.slice(0, space);
    }
    return `${start > 0 ? '…' : ''}${slice.trimEnd()}${reachesEnd ? '' : '…'}`.slice(0, max);
}

/**
 * Combines result lists from several sources into one. Scores of different sources are not comparable (BM25 over chunks,
 * a plugin's own ranking, or none at all), so each list is scaled to its own best hit before they are interleaved by score.
 * The same page (uri) found twice keeps its better hit.
 */
export function mergeHits(groups: readonly KnowledgeHitView[][], limit: number): KnowledgeHitView[] {
    const scaled: Array<{ hit: KnowledgeHitView; score: number; order: number }> = [];
    let order = 0;
    for (const group of groups) {
        const best = Math.max(0, ...group.map((hit) => hit.score));
        group.forEach((hit, position) => {
            // Without any score (best is 0) fall back to the order the source gave.
            const score = best > 0 ? hit.score / best : 1 / (position + 1);
            scaled.push({ hit: { ...hit, score: Math.round(score * 1000) / 1000 }, score, order: order++ });
        });
    }
    scaled.sort((a, b) => b.score - a.score || a.order - b.order);
    const seen = new Set<string>();
    const out: KnowledgeHitView[] = [];
    for (const entry of scaled) {
        if (seen.has(entry.hit.uri)) continue;
        seen.add(entry.hit.uri);
        out.push(entry.hit);
        if (out.length >= limit) break;
    }
    return out;
}
