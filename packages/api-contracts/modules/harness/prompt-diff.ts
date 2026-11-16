import { z } from 'zod';

/** A rendered prompt or a stored phase prompt, diffed line by line and word by word. */

export const harnessPromptSideSchema = z.object({
    /** The document and phase that produced the text, when the source was a stored harness. */
    document: z.object({ scope: z.string(), key: z.string(), version: z.number() }).nullable(),
    phaseId: z.string().nullable(),
    text: z.string(),
    lines: z.number().int(),
    words: z.number().int(),
    /** Placeholders the render could not fill. */
    missing: z.array(z.string()),
});

export const harnessPromptDiffLineSchema = z.object({
    kind: z.enum(['equal', 'add', 'remove']),
    text: z.string(),
    beforeLine: z.number().int().nullable(),
    afterLine: z.number().int().nullable(),
});

export const harnessPromptDiffSchema = z.object({
    identical: z.boolean(),
    before: harnessPromptSideSchema,
    after: harnessPromptSideSchema,
    lines: z.array(harnessPromptDiffLineSchema),
    stats: z.object({
        linesAdded: z.number().int(),
        linesRemoved: z.number().int(),
        wordsAdded: z.number().int(),
        wordsRemoved: z.number().int(),
    }),
    summary: z.array(z.string()),
});
export type HarnessPromptDiff = z.infer<typeof harnessPromptDiffSchema>;

type DiffOp = { kind: 'equal' | 'add' | 'remove'; beforeIndex: number | null; afterIndex: number | null };

/** Longest-common-subsequence diff; O(n*m) memory, so callers cap the input. */
function lcsDiff<T>(before: readonly T[], after: readonly T[], equal: (left: T, right: T) => boolean): DiffOp[] {
    const rows = before.length;
    const columns = after.length;
    const table: number[][] = Array.from({ length: rows + 1 }, () => new Array<number>(columns + 1).fill(0));
    for (let row = rows - 1; row >= 0; row -= 1) {
        for (let column = columns - 1; column >= 0; column -= 1) {
            table[row]![column] = equal(before[row]!, after[column]!)
                ? table[row + 1]![column + 1]! + 1
                : Math.max(table[row + 1]![column]!, table[row]![column + 1]!);
        }
    }
    const ops: DiffOp[] = [];
    let row = 0;
    let column = 0;
    while (row < rows && column < columns) {
        if (equal(before[row]!, after[column]!)) {
            ops.push({ kind: 'equal', beforeIndex: row, afterIndex: column });
            row += 1;
            column += 1;
        } else if (table[row + 1]![column]! >= table[row]![column + 1]!) {
            ops.push({ kind: 'remove', beforeIndex: row, afterIndex: null });
            row += 1;
        } else {
            ops.push({ kind: 'add', beforeIndex: null, afterIndex: column });
            column += 1;
        }
    }
    while (row < rows) {
        ops.push({ kind: 'remove', beforeIndex: row, afterIndex: null });
        row += 1;
    }
    while (column < columns) {
        ops.push({ kind: 'add', beforeIndex: null, afterIndex: column });
        column += 1;
    }
    return ops;
}

const words = (text: string): string[] => text.match(/\S+/g) ?? [];

/** Above this many word pairs the word diff is skipped: prompts are long and the line diff still explains the change. */
const WORD_DIFF_CELL_LIMIT = 1_000_000;

function wordStats(before: string, after: string): { added: number; removed: number } {
    const left = words(before);
    const right = words(after);
    if (left.length * right.length > WORD_DIFF_CELL_LIMIT) return { added: 0, removed: 0 };
    const ops = lcsDiff(left, right, (a, b) => a === b);
    return {
        added: ops.filter((op) => op.kind === 'add').length,
        removed: ops.filter((op) => op.kind === 'remove').length,
    };
}

export interface HarnessPromptSide {
    document: { scope: string; key: string; version: number } | null;
    phaseId: string | null;
    text: string;
    lines: number;
    words: number;
    missing: string[];
}

export function promptSide(text: string, missing: readonly string[] = [], source: { document: HarnessPromptSide['document']; phaseId: string | null } = { document: null, phaseId: null }): HarnessPromptSide {
    return {
        document: source.document,
        phaseId: source.phaseId,
        text,
        lines: text === '' ? 0 : text.split('\n').length,
        words: words(text).length,
        missing: [...missing],
    };
}

/** Line and word diff between two rendered prompts. Identical texts short-circuit to one equal line. */
export function diffHarnessPrompts(before: HarnessPromptSide, after: HarnessPromptSide): HarnessPromptDiff {
    const beforeLines = before.text === '' ? [] : before.text.split('\n');
    const afterLines = after.text === '' ? [] : after.text.split('\n');
    const ops = lcsDiff(beforeLines, afterLines, (left, right) => left === right);

    const lines = ops.map((op): HarnessPromptDiff['lines'][number] => ({
        kind: op.kind,
        text: op.kind === 'remove' ? beforeLines[op.beforeIndex!]! : afterLines[op.afterIndex!]!,
        beforeLine: op.beforeIndex === null ? null : op.beforeIndex + 1,
        afterLine: op.afterIndex === null ? null : op.afterIndex + 1,
    }));
    const linesAdded = ops.filter((op) => op.kind === 'add').length;
    const linesRemoved = ops.filter((op) => op.kind === 'remove').length;
    const { added: wordsAdded, removed: wordsRemoved } = before.text === after.text ? { added: 0, removed: 0 } : wordStats(before.text, after.text);
    const identical = before.text === after.text;
    const missingNames = [...new Set([...before.missing, ...after.missing])];
    const summary = identical
        ? [
              'The rendered prompts are identical.',
              ...(missingNames.length > 0 ? [`Unresolved placeholders: ${missingNames.join(', ')}.`] : []),
          ]
        : [
              `${linesAdded} line${linesAdded === 1 ? '' : 's'} added, ${linesRemoved} removed.`,
              `${wordsAdded} word${wordsAdded === 1 ? '' : 's'} added, ${wordsRemoved} removed.`,
              missingNames.length > 0 ? `Unresolved placeholders: ${missingNames.join(', ')}.` : 'Every placeholder was filled.',
          ];

    return {
        identical,
        before,
        after,
        lines,
        stats: { linesAdded, linesRemoved, wordsAdded, wordsRemoved },
        summary,
    };
}
