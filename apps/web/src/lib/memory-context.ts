/**
 * Context transparency helpers: which memories a project draws from, a labelled estimate of the prompt budget, and a
 * linter for project instructions. Pure: no React, no network, no retrieval claims.
 *
 * Project instructions, standard files and skills live in the repository. This module never fetches them: it explains
 * what the worker would load. Only `instructions` (stored with the project policy) is real content here.
 */
import { GUIDELINE_FILES, GUIDELINES_MAX_CHARS, SKILL_ROOTS } from '@/components/projects/capabilities-model';
import { matchedTerms, searchTerms, expiryOf, type MemoryRecord } from '@/lib/memory';

/** Rough English estimate, always labelled as one in the UI. */
export const CHARS_PER_TOKEN = 4;
/** A listed skill is a name and a description; the index line is short. */
export const SKILL_INDEX_TOKENS = 25;

export function estimateTokens(chars: number): number {
    return Math.max(0, Math.ceil(chars / CHARS_PER_TOKEN));
}

export function estimateTextTokens(text: string): number {
    return estimateTokens(text.length);
}

/* ── Citations ──────────────────────────────────────────────────────────────────────────────── */

export interface CitedMemory {
    memory: MemoryRecord;
    /** Query words this memory contains. Empty when the person has not typed a task yet. */
    matched: string[];
}

export interface MemoryCitations {
    /** Every memory in the project's scopes, pinned first then most recently updated. */
    inScope: CitedMemory[];
    /** Those sharing at least one word with the query, most shared words first. Not a similarity score. */
    matching: CitedMemory[];
    queryTerms: string[];
}

/** Which memories a run of this project could be given, and which ones share words with the task. Expired memories are not offered. */
export function citationsFor(memories: readonly MemoryRecord[], scopes: readonly string[], query: string, now = Date.now()): MemoryCitations {
    const allowed = new Set(scopes);
    const inScope = memories
        .filter((memory) => allowed.has(memory.scope) && expiryOf(memory, now).state !== 'expired')
        .map((memory) => ({ memory, matched: matchedTerms(memory, query) }))
        .sort((a, b) => Number(b.memory.pinned) - Number(a.memory.pinned) || b.memory.updatedAt.localeCompare(a.memory.updatedAt));
    const matching = inScope
        .filter((entry) => entry.matched.length > 0)
        .sort((a, b) => b.matched.length - a.matched.length || Number(b.memory.pinned) - Number(a.memory.pinned));
    return { inScope, matching, queryTerms: searchTerms(query) };
}

/** The repository files and skill folders a run would look for. Read-only explanations, never retrieved content. */
export const CONTEXT_SOURCES = {
    standards: GUIDELINE_FILES.map((file) => ({
        file,
        note: file === '.github/CONTRIBUTING.md' ? 'Fallback for projects that keep contribution notes under .github.' : 'Repository guidance: how to build, test and what to avoid.',
    })),
    standardsMaxChars: GUIDELINES_MAX_CHARS,
    skillRoots: [...SKILL_ROOTS],
    skillMaxListed: 40,
} as const;

/* ── Budget ────────────────────────────────────────────────────────────────────────────────── */

export interface BudgetHints {
    /** The runtime's own prompt: not visible from the dashboard. */
    systemPrompt: number;
    /** The ceiling the worker keeps from standard files. */
    standardsChars: number;
    /** How many skills the index lists. */
    skillsCount: number;
    /** The most memory the retrieval step may spend. */
    memoryTokens: number;
    /** Recent turns replayed to the agent. */
    recentHistory: number;
    /** The model's context window. */
    window: number;
}

export const DEFAULT_BUDGET_HINTS: BudgetHints = {
    systemPrompt: 2500,
    standardsChars: GUIDELINES_MAX_CHARS,
    skillsCount: 40,
    memoryTokens: 1200,
    recentHistory: 4000,
    window: 200_000,
};

export interface BudgetRow {
    key: 'system' | 'instructions' | 'standards' | 'skills' | 'memory' | 'history';
    label: string;
    tokens: number;
    /** Whether the number is a hint a person can change instead of content measured here. */
    editable: boolean;
    detail: string;
}

export interface ContextBudget {
    rows: BudgetRow[];
    total: number;
    window: number;
    remaining: number;
    over: boolean;
    /** The memories in scope before the memory hint caps them. */
    memoryAvailable: number;
}

/** A static, clearly-labelled breakdown. Instructions are measured; everything else is a hint or a ceiling. */
export function contextBudget(input: { instructions: string; memories: readonly MemoryRecord[]; scopes: readonly string[]; hints: BudgetHints }): ContextBudget {
    const { instructions, memories, scopes, hints } = input;
    const allowed = new Set(scopes);
    const usable = memories.filter((memory) => allowed.has(memory.scope) && expiryOf(memory).state !== 'expired');
    const memoryAvailable = usable.reduce((sum, memory) => sum + estimateTextTokens(`${memory.title}\n${memory.body}`), 0);
    const memoryCount = usable.length;
    const memoryTokens = Math.min(memoryAvailable, Math.max(0, hints.memoryTokens));
    const rows: BudgetRow[] = [
        {
            key: 'system',
            label: 'System prompt',
            tokens: Math.max(0, hints.systemPrompt),
            editable: true,
            detail: 'The runtime’s own instructions and tool definitions. The dashboard cannot read them.',
        },
        {
            key: 'instructions',
            label: 'Project instructions',
            tokens: estimateTextTokens(instructions),
            editable: false,
            detail: instructions.trim() ? `Measured from ${instructions.length.toLocaleString()} characters stored with the project.` : 'This project has no instructions.',
        },
        {
            key: 'standards',
            label: 'Standard files',
            tokens: estimateTokens(hints.standardsChars),
            editable: true,
            detail: `Ceiling of ${Math.max(0, hints.standardsChars).toLocaleString()} characters from the repository’s guidance files.`,
        },
        {
            key: 'skills',
            label: 'Skills index',
            tokens: Math.max(0, hints.skillsCount) * SKILL_INDEX_TOKENS,
            editable: true,
            detail: `${Math.max(0, hints.skillsCount)} listed skills × ~${SKILL_INDEX_TOKENS} tokens. The skill bodies load only when one is read.`,
        },
        {
            key: 'memory',
            label: 'Memory',
            tokens: memoryTokens,
            editable: true,
            detail: `${memoryCount} ${memoryCount === 1 ? 'memory' : 'memories'} in scope${memoryAvailable > memoryTokens ? '; capped at the hint' : ''}.`,
        },
        {
            key: 'history',
            label: 'Recent history',
            tokens: Math.max(0, hints.recentHistory),
            editable: true,
            detail: 'Earlier turns and tool results replayed to the agent.',
        },
    ];
    const total = rows.reduce((sum, row) => sum + row.tokens, 0);
    const window = Math.max(1, hints.window);
    return { rows, total, window, remaining: window - total, over: total > window, memoryAvailable };
}

/* ── Instructions linter ───────────────────────────────────────────────────────────────────── */

export type LintRule = 'empty' | 'vague' | 'contradiction' | 'missing-build' | 'missing-test' | 'long';
export type LintSeverity = 'info' | 'warning' | 'error';

export interface LintFinding {
    rule: LintRule;
    severity: LintSeverity;
    message: string;
    /** 1-based line, when the finding is about a passage. */
    line?: number;
    excerpt?: string;
}

const TEST_COMMAND = /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\b|\bmake\s+(?:test|check)\b|\bpytest\b|\bgo\s+test\b|\bcargo\s+test\b|\bvitest\b|\bjest\b|\bmvn\s+(?:test|verify)\b|\bgradlew?\s+test\b|\bdotnet\s+test\b|\bphpunit\b|\brspec\b|\bmix\s+test\b/iu;
const BUILD_COMMAND = /\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?build\b|\bmake\b|\bcargo\s+build\b|\bgo\s+build\b|\bmvn\s+(?:package|install)\b|\bgradlew?\s+build\b|\bdotnet\s+build\b|\btsc\b|\bvite\s+build\b|\bwebpack\b|\bcmake\b/iu;

const VAGUE_PHRASES: Array<{ pattern: RegExp; message: string }> = [
    { pattern: /\bbest practices?\b/iu, message: '“best practices” is not checkable: name the rule.' },
    { pattern: /\bas appropriate\b/iu, message: '“as appropriate” leaves the choice to the agent: say when.' },
    { pattern: /\bif (?:needed|necessary)\b/iu, message: '“if needed” leaves the condition to the agent: state it.' },
    { pattern: /\bwhen (?:needed|necessary|possible|relevant)\b/iu, message: '“when needed” leaves the condition to the agent: state it.' },
    { pattern: /\bcommon sense\b/iu, message: '“common sense” is not a rule the agent can verify.' },
    { pattern: /\bbe careful\b/iu, message: '“be careful” says a risk exists but not which: name the danger and the action.' },
    { pattern: /\bproperly\b/iu, message: '“properly” has no observable meaning here.' },
    { pattern: /\breasonable\b/iu, message: '“reasonable” is a judgement call: give the limit or example.' },
    { pattern: /\btry to\b/iu, message: '“try to” makes the rule optional: use “must” or drop it.' },
    { pattern: /\betc\.?(?=\s|$)/iu, message: 'A list ending in “etc.” hides the rest: list the rules that matter.' },
];

const DIRECTION_NOISE = new Set([
    'a', 'an', 'the', 'all', 'any', 'every', 'of', 'to', 'for', 'in', 'on', 'at', 'by', 'with', 'from', 'and', 'or',
    'please', 'always', 'never', 'must', 'should', 'will', 'can',
]);
const NEGATIVE_LEAD = /^(?:never|do not|don't|must not|mustn't|avoid|no)\s+/iu;
const POSITIVE_LEAD = /^(?:always|must|should|please|ensure|make sure to|make sure)\s+/iu;

interface Directive {
    polarity: -1 | 0 | 1;
    key: string;
    line: number;
    excerpt: string;
}

/** One sentence-ish clause per line, with its line number. */
function clausesOf(text: string): Array<{ text: string; line: number }> {
    const clauses: Array<{ text: string; line: number }> = [];
    for (const match of text.matchAll(/[^.!?\n;]+/gu)) {
        const clause = (match[0] ?? '').trim();
        if (!clause) continue;
        clauses.push({ text: clause, line: lineOf(text, match.index ?? 0) });
    }
    return clauses;
}

function lineOf(text: string, index: number): number {
    return text.slice(0, index).split('\n').length;
}

function directiveOf(clause: { text: string; line: number }): Directive {
    let body = clause.text
        .toLowerCase()
        .replace(/[`*_"'()[\]{}]/gu, ' ')
        .replace(/\s+/gu, ' ')
        .trim();
    let polarity: -1 | 0 | 1 = 0;
    if (NEGATIVE_LEAD.test(body)) {
        polarity = -1;
        body = body.replace(NEGATIVE_LEAD, '');
    } else if (/\b(?:never|do not|don't|must not|mustn't|avoid)\b/u.test(body)) {
        polarity = -1;
    } else if (POSITIVE_LEAD.test(body)) {
        polarity = 1;
        body = body.replace(POSITIVE_LEAD, '');
    } else if (/\b(?:always|must|should)\b/u.test(body)) {
        polarity = 1;
    }
    const key = body
        .replace(/[^a-z0-9 ]/gu, ' ')
        .split(/\s+/u)
        .filter((word) => word && !DIRECTION_NOISE.has(word))
        .join(' ');
    return { polarity, key, line: clause.line, excerpt: clause.text };
}

const EXCLUSIVE_PAIRS: Array<{ left: RegExp; right: RegExp; message: string }> = [
    { left: /\buse tabs?\b/iu, right: /\buse spaces?\b/iu, message: 'The instructions ask for both tabs and spaces.' },
    { left: /\buse single quotes?\b/iu, right: /\buse double quotes?\b/iu, message: 'The instructions ask for both single and double quotes.' },
];

/**
 * What is wrong with a project's instructions: missing commands, passages the agent cannot act on, and rules that
 * contradict each other. Deterministic and offline, so the same text always gets the same findings.
 */
export function lintInstructions(text: string): LintFinding[] {
    const trimmed = text.trim();
    if (!trimmed) {
        return [{ rule: 'empty', severity: 'info', message: 'No project instructions: the agent gets no project-specific build, test or convention guidance.' }];
    }
    const findings: LintFinding[] = [];
    const seen = new Set<string>();
    const add = (finding: LintFinding) => {
        const key = `${finding.rule}:${finding.line ?? 0}:${finding.message}`;
        if (seen.has(key)) return;
        seen.add(key);
        findings.push(finding);
    };

    // Contradicting directives: the same command with opposite polarity.
    const clauses = clausesOf(trimmed);
    const byKey = new Map<string, Directive[]>();
    for (const clause of clauses) {
        const directive = directiveOf(clause);
        if (directive.polarity === 0 || directive.key.split(' ').length === 0) continue;
        const list = byKey.get(directive.key);
        if (list) list.push(directive);
        else byKey.set(directive.key, [directive]);
    }
    for (const [key, directives] of byKey) {
        const positive = directives.find((directive) => directive.polarity === 1);
        const negative = directives.find((directive) => directive.polarity === -1);
        if (!positive || !negative) continue;
        add({
            rule: 'contradiction',
            severity: 'error',
            message: `Contradicting rules about “${key}”: one says always, another never.`,
            line: negative.line,
            excerpt: `${positive.excerpt} / ${negative.excerpt}`,
        });
    }
    for (const pair of EXCLUSIVE_PAIRS) {
        const left = clauses.find((clause) => pair.left.test(clause.text));
        const right = clauses.find((clause) => pair.right.test(clause.text));
        if (!left || !right) continue;
        // "Do not use tabs. Use spaces." agrees with itself: only flag two affirmative choices.
        if (directiveOf(left).polarity === -1 || directiveOf(right).polarity === -1) continue;
        add({ rule: 'contradiction', severity: 'error', message: pair.message, line: right.line, excerpt: `${left.text} / ${right.text}` });
    }

    // Vague rules, one finding per line and phrase.
    trimmed.split('\n').forEach((line, index) => {
        for (const vague of VAGUE_PHRASES) {
            if (!vague.pattern.test(line)) continue;
            add({ rule: 'vague', severity: 'warning', message: vague.message, line: index + 1, excerpt: line.trim().slice(0, 160) });
        }
    });

    // Build and test commands are what a run needs before it can verify its own work.
    if (!BUILD_COMMAND.test(trimmed)) {
        add({ rule: 'missing-build', severity: 'warning', message: 'No build command found. Add how to compile or bundle the project.' });
    }
    if (!TEST_COMMAND.test(trimmed)) {
        add({ rule: 'missing-test', severity: 'warning', message: 'No test command found. Add how to run the tests that cover a change.' });
    }

    if (trimmed.length > GUIDELINES_MAX_CHARS) {
        add({
            rule: 'long',
            severity: 'warning',
            message: `The instructions are ${trimmed.length.toLocaleString()} characters: long rules crowd out the code, the task and the agent's recent history.`,
        });
    }

    return findings;
}

/** The worst severity in a list, for a one-word badge. */
export function lintSeverity(findings: readonly LintFinding[]): LintSeverity | null {
    if (findings.some((finding) => finding.severity === 'error')) return 'error';
    if (findings.some((finding) => finding.severity === 'warning')) return 'warning';
    if (findings.length) return 'info';
    return null;
}
