/**
 * Command palette ranking: one pure scorer for every entity group, so the order is testable without rendering.
 * A word must match somewhere (label, keyword or hint); better matches come first, then newest, then label.
 */

export interface PaletteCandidate {
    id: string;
    label: string;
    /** Section heading the entry renders under. */
    group: string;
    keywords?: readonly string[];
    /** Secondary line: platform, role, repository. */
    hint?: string;
    updatedAt?: string | null;
}

const SCORE = {
    labelExact: 1000,
    labelPrefix: 700,
    labelWord: 500,
    labelIncludes: 300,
    keywordExact: 260,
    keywordPrefix: 200,
    keywordIncludes: 120,
    hintIncludes: 60,
} as const;

const words = (text: string): string[] => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

function scoreWord(candidate: PaletteCandidate, word: string): number {
    const label = candidate.label.toLowerCase();
    const labelWords = words(candidate.label);
    if (label === word) return SCORE.labelExact;
    if (label.startsWith(word)) return SCORE.labelPrefix;
    if (labelWords.some((part) => part.startsWith(word))) return SCORE.labelWord;
    if (label.includes(word)) return SCORE.labelIncludes;
    let best = 0;
    for (const keyword of candidate.keywords ?? []) {
        const lowered = keyword.toLowerCase();
        if (lowered === word) best = Math.max(best, SCORE.keywordExact);
        else if (lowered.startsWith(word)) best = Math.max(best, SCORE.keywordPrefix);
        else if (lowered.includes(word)) best = Math.max(best, SCORE.keywordIncludes);
    }
    if (best) return best;
    return (candidate.hint ?? '').toLowerCase().includes(word) ? SCORE.hintIncludes : 0;
}

/** 0 when any word is missing; order-independent sum otherwise. */
export function scoreCandidate(candidate: PaletteCandidate, term: string): number {
    const query = words(term);
    if (!query.length) return 0;
    let total = 0;
    for (const word of query) {
        const score = scoreWord(candidate, word);
        if (!score) return 0;
        total += score;
    }
    return total;
}

const newest = (candidate: PaletteCandidate): number => {
    const at = candidate.updatedAt ? Date.parse(candidate.updatedAt) : Number.NaN;
    return Number.isNaN(at) ? 0 : at;
};

/** Matching entries, best first; an empty term keeps the caller's order (recency/label as a tie-break). */
export function rankPalette<T extends PaletteCandidate>(entries: readonly T[], term: string, limit = 8): T[] {
    const query = term.trim();
    const scored = entries
        .map((entry) => ({ entry, score: query ? scoreCandidate(entry, query) : 1 }))
        .filter(({ score }) => score > 0)
        .sort((left, right) => right.score - left.score || newest(right.entry) - newest(left.entry) || left.entry.label.localeCompare(right.entry.label));
    return scored.slice(0, limit).map(({ entry }) => entry);
}
