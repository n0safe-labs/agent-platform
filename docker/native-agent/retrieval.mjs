// Semantic file retrieval without embeddings: BM25 over line chunks of the checkout, used to seed the prompt with the
// files a task is about. Citations are `path:start-end`; the selection is bounded by a token budget, so retrieval can
// never crowd out the task. Pure scoring plus one bounded directory walk; the loop decides when to call it.
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

export const DEFAULT_RETRIEVAL_TOKENS = 0; // off unless the deployment opts in
const MAX_QUERY_TERMS = 24;
const MAX_SECTION_BYTES = 200_000;
const SKIP_DIRS = new Set(['.git', 'node_modules', 'vendor', 'dist', 'build', 'coverage', '.next', '.turbo', '.cache', '.agent-artifacts', '.scope', '.repos', 'out', 'target']);
const SKIP_EXT = /\.(png|jpe?g|gif|webp|ico|pdf|zip|gz|tgz|bz2|xz|7z|woff2?|ttf|eot|mp[34]|mov|avi|wasm|so|dll|exe|class|jar|lock)$/i;

const int = (value, min, max, fallback) => {
    const parsed = Number.parseInt(value ?? '', 10);
    return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
};

/** `AGENT_RETRIEVAL_TOKENS` enables the feature (0 = off); the rest bound the walk and the selection. */
export function readRetrievalConfig(env = process.env) {
    return {
        tokens: int(env.AGENT_RETRIEVAL_TOKENS, 0, 40_000, DEFAULT_RETRIEVAL_TOKENS),
        topK: int(env.AGENT_RETRIEVAL_TOP_K, 1, 20, 6),
        maxFiles: int(env.AGENT_RETRIEVAL_MAX_FILES, 1, 5_000, 800),
        chunkLines: 60,
        overlap: 10,
    };
}

/** Lowercased alphanumeric terms; short tokens and pure punctuation carry no meaning in code search. */
export function tokenize(text) {
    return String(text ?? '').toLowerCase().match(/[a-z0-9_]{2,}/g) ?? [];
}

const unique = (terms) => [...new Set(terms)];

/** One file as overlapping line chunks: small enough to cite, large enough to carry a function. */
export function chunkFile(relative, text, { chunkLines = 60, overlap = 10 } = {}) {
    const lines = String(text ?? '').split('\n');
    const step = Math.max(1, chunkLines - overlap);
    const chunks = [];
    for (let start = 0; start < lines.length; start += step) {
        const end = Math.min(lines.length, start + chunkLines);
        const body = lines.slice(start, end).join('\n');
        if (body.trim()) chunks.push({ path: relative, startLine: start + 1, endLine: end, text: body });
        if (end >= lines.length) break;
    }
    return chunks;
}

/** The BM25 index: per-chunk term counts, document frequencies, the average length. Deterministic order. */
export function indexOf(chunks) {
    const docs = chunks.map((chunk) => {
        const terms = tokenize(chunk.text);
        const counts = new Map();
        for (const term of terms) counts.set(term, (counts.get(term) ?? 0) + 1);
        return { chunk, length: terms.length, counts };
    });
    const df = new Map();
    let total = 0;
    for (const doc of docs) {
        total += doc.length;
        for (const term of doc.counts.keys()) df.set(term, (df.get(term) ?? 0) + 1);
    }
    return { docs, df, n: docs.length, avgLen: docs.length ? total / docs.length : 0 };
}

/**
 * The text files under `root`, breadth-first and sorted so the index is reproducible. Bounded by file count; oversized,
 * binary and generated files are skipped rather than paid for.
 */
export async function buildFileIndex(root, { maxFiles = 800, chunkLines = 60, overlap = 10, maxFileBytes = 120_000 } = {}) {
    const chunks = [];
    const queue = [''];
    let files = 0;
    while (queue.length && files < maxFiles) {
        const relativeDir = queue.shift();
        let entries;
        try {
            entries = await readdir(path.join(root, relativeDir), { withFileTypes: true });
        } catch {
            continue;
        }
        for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
            if (files >= maxFiles) break;
            const relative = path.posix.join(relativeDir, entry.name);
            if (entry.isDirectory()) {
                if (!SKIP_DIRS.has(entry.name)) queue.push(relative);
                continue;
            }
            if (!entry.isFile() || SKIP_EXT.test(entry.name)) continue;
            const resolved = path.join(root, relative);
            let info;
            try {
                info = await stat(resolved);
            } catch {
                continue;
            }
            if (!info.isFile() || info.size === 0 || info.size > maxFileBytes) continue;
            let text;
            try {
                text = await readFile(resolved, 'utf8');
            } catch {
                continue;
            }
            if (text.includes('\0')) continue;
            files += 1;
            chunks.push(...chunkFile(relative, text, { chunkLines, overlap }));
        }
    }
    return indexOf(chunks);
}

/** Ranked chunks for a query. `score` is BM25 (k1 1.4, b 0.75); only chunks that match at least one term are returned. */
export function rankChunks(index, query, { topK = 6 } = {}) {
    if (!index?.n) return [];
    const terms = unique(tokenize(query)).slice(0, MAX_QUERY_TERMS);
    if (!terms.length) return [];
    const k1 = 1.4;
    const b = 0.75;
    const scored = [];
    for (const doc of index.docs) {
        let score = 0;
        for (const term of terms) {
            const tf = doc.counts.get(term);
            if (!tf) continue;
            const df = index.df.get(term) ?? 0;
            const idf = Math.log(1 + (index.n - df + 0.5) / (df + 0.5));
            score += (idf * tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * doc.length) / (index.avgLen || 1)));
        }
        if (score > 0) scored.push({ ...doc.chunk, score });
    }
    return scored.sort((left, right) => right.score - left.score || left.path.localeCompare(right.path) || left.startLine - right.startLine).slice(0, Math.max(1, topK));
}

const estimate = (text) => Math.ceil(String(text ?? '').length / 4);

/** Greedy selection under the token budget: best-scoring chunks first, never exceeding the budget. */
export function selectWithinBudget(hits, budgetTokens) {
    const selected = [];
    let tokens = 0;
    let dropped = 0;
    for (const hit of hits) {
        const cost = estimate(hit.text);
        if (budgetTokens && tokens + cost > budgetTokens) {
            dropped += 1;
            continue;
        }
        selected.push(hit);
        tokens += cost;
    }
    return { hits: selected, tokens, dropped };
}

const citation = (hit) => `${hit.path}:${hit.startLine}-${hit.endLine}`;

/** The prompt section: what matched, where, and the one-line rule about citations. */
export function retrievalSection(query, hits) {
    if (!hits.length) return '';
    const parts = hits.map((hit) => {
        const body = hit.text.length > MAX_SECTION_BYTES ? `${hit.text.slice(0, MAX_SECTION_BYTES)}…` : hit.text;
        return `### ${citation(hit)}\n\`\`\`\n${body}\n\`\`\``;
    });
    return [
        '## Repository file retrieval',
        `BM25 over the checkout for: ${String(query ?? '').replace(/\s+/g, ' ').trim().slice(0, 300)}`,
        'These chunks were selected for the task. Cite `path:start-end` when you use them; read the file with read_file before editing it.',
        '',
        ...parts,
    ].join('\n');
}

/** The card people see: what retrieval put in the context, and what the token budget left out. */
export function retrievalCard({ query = '', hits = [], tokens = 0, budgetTokens = 0, dropped = 0, files = 0 } = {}) {
    const payload = { query: String(query ?? '').slice(0, 300), tokens, budgetTokens, dropped, chunks: files, citations: hits.map((hit) => ({ citation: citation(hit), score: Number(hit.score.toFixed(2)), path: hit.path, startLine: hit.startLine, endLine: hit.endLine })) };
    return {
        key: 'retrieval',
        title: 'Repository retrieval',
        tone: 'info',
        body: [`BM25 selected ${hits.length} chunk${hits.length === 1 ? '' : 's'} (~${tokens} tokens) for the task${dropped ? `; ${dropped} more did not fit the ${budgetTokens}-token budget` : ''}.`, '', '```agent-retrieval', JSON.stringify(payload), '```'].join('\n'),
        table: { columns: ['Citation', 'Score', 'Preview'], rows: hits.map((hit) => [citation(hit), hit.score.toFixed(2), String(hit.text).replace(/\s+/g, ' ').trim().slice(0, 100)]) },
        facts: [
            { label: 'Chunks', value: String(hits.length) },
            { label: 'Tokens', value: `${tokens}/${budgetTokens || '—'}` },
            { label: 'Chunks indexed', value: String(files) },
        ],
    };
}
