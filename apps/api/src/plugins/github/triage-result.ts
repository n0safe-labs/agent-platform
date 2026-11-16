/** A triage decision an `issue_triage` job wrote in its strict block. */
export interface TriageSuggestion {
    priority: 'P0' | 'P1' | 'P2' | 'P3';
    labels: string[];
    assignee: string | null;
    rationale: string;
}

const PRIORITIES = new Set(['P0', 'P1', 'P2', 'P3']);
const BLOCK = /<triage>([\s\S]*?)<\/triage>/gi;
/** What the prompt asks for: one value per line. Anything else is not a usable decision. */
const LINE = /^\s*(priority|labels|assignee|rationale)\s*:\s*(.*)$/i;
const NONE = /^(none|nobody|no one|-|—)$/i;

/**
 * Read the strict `<triage>…</triage>` block out of a finished triage job's result. Null when there is not exactly one
 * complete block: half an answer, or two answers, is never applied to an issue.
 */
export function parseTriageBlock(text: string | null | undefined): TriageSuggestion | null {
    const source = text ?? '';
    const blocks = [...source.matchAll(BLOCK)];
    if (blocks.length !== 1) return null;
    const openings = source.match(/<triage>/gi)?.length ?? 0;
    if (openings !== 1) return null;
    const fields: Partial<Record<'priority' | 'labels' | 'assignee' | 'rationale', string>> = {};
    for (const line of blocks[0][1].split(/\r?\n/)) {
        const found = LINE.exec(line);
        if (!found) continue;
        const key = found[1].toLowerCase() as keyof typeof fields;
        // A repeated key is ambiguous: refuse the whole block instead of guessing.
        if (fields[key] !== undefined) return null;
        fields[key] = found[2].trim();
    }
    const priority = fields.priority?.toUpperCase();
    const rationale = fields.rationale?.trim();
    if (!priority || !PRIORITIES.has(priority) || !rationale || fields.labels === undefined) return null;

    const labels = (fields.labels ?? '')
        .split(',')
        .map((label) => label.trim())
        .filter((label) => label.length > 0 && !NONE.test(label));
    const assignee = fields.assignee && !NONE.test(fields.assignee) ? fields.assignee.replace(/^@/, '') : null;
    return { priority: priority as TriageSuggestion['priority'], labels: [...new Set(labels)], assignee, rationale };
}
