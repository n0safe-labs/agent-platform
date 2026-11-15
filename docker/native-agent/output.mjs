// Shaping of tool output before the model sees it: head+tail truncation with an explicit marker, and `search` hits
// grouped with counts per file. Pure functions, no I/O.

/** Keeps the start and the end of `text` (the end often holds the verdict: a summary line, an error) and says what was cut. */
export function headTail(text, limit = 20_000, headShare = 0.6) {
    const value = String(text ?? '');
    if (value.length <= limit) return value;
    const head = Math.max(0, Math.floor(limit * headShare));
    const tail = Math.max(0, limit - head);
    return `${value.slice(0, head)}\n[… ${value.length - head - tail} chars omitted …]\n${tail ? value.slice(value.length - tail) : ''}`;
}

const HIT = /^(.+?):(\d+):/;

/**
 * `path:line:text` hits (ripgrep/grep -n) reduced to what a model can use: a header with the total and a count per file,
 * then at most `perFile` hits of each file and `maxLines` overall. Small results and anything that is not a hit list are
 * returned unchanged. A count equal to `capPerFile` is shown as "N+" because the search itself stops there.
 */
export function summarizeSearch(raw, { maxLines = 100, perFile = 12, smallResult = 20, capPerFile = 50 } = {}) {
    const text = String(raw ?? '').trim();
    const lines = text.split('\n');
    const hits = lines.map((line) => HIT.exec(line));
    if (lines.length <= smallResult || hits.filter(Boolean).length < lines.length * 0.8) return text;
    const files = new Map();
    for (const [index, line] of lines.entries()) {
        const match = hits[index];
        if (!match) continue;
        const file = match[1].replace(/^\.\//, '');
        const entry = files.get(file) ?? { count: 0, lines: [] };
        entry.count += 1;
        entry.lines.push(line.replace(/^\.\//, ''));
        files.set(file, entry);
    }
    const total = [...files.values()].reduce((sum, entry) => sum + entry.count, 0);
    const label = (entry) => (entry.count >= capPerFile ? `${entry.count}+` : String(entry.count));
    const ranked = [...files.entries()].sort((a, b) => b[1].count - a[1].count);
    const out = [`${total} matches in ${files.size} file${files.size === 1 ? '' : 's'}. Per file: ${ranked.slice(0, 15).map(([file, entry]) => `${file} (${label(entry)})`).join(', ')}${ranked.length > 15 ? `, … ${ranked.length - 15} more files` : ''}`];
    let shown = 0;
    let hidden = 0;
    for (const [file, entry] of files) {
        const room = Math.max(0, Math.min(perFile, maxLines - shown));
        out.push(...entry.lines.slice(0, room));
        shown += Math.min(room, entry.lines.length);
        if (entry.count > room) {
            hidden += entry.count - room;
            out.push(`${file}: … ${entry.count - room} more match${entry.count - room === 1 ? '' : 'es'} not shown`);
        }
    }
    if (hidden) out.push(`(${hidden} matches not shown: narrow the pattern or the path)`);
    return out.join('\n');
}
