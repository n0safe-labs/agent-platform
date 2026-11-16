/**
 * Prompt preview and budgeting: pure rules over the prompt text, the section toggles a project sets, and the token
 * estimate used to warn before a job runs. Nothing here reads a database or a worker.
 */
import type { PromptSection, PromptSectionToggles, PromptWarning } from '@agent-platform/api-contracts';
import type { PromptContext } from '@/modules/agent-jobs/services/agent-prompt.service';

export const PROMPT_SECTIONS = ['memory', 'knowledge', 'environments', 'extensions'] as const;
export type PromptSectionName = (typeof PROMPT_SECTIONS)[number];

/** Everything is on unless a project says otherwise: a toggle only ever removes context, never adds it. */
export const DEFAULT_PROMPT_SECTIONS: PromptSectionToggles = { memory: true, knowledge: true, environments: true, extensions: true };

export const isPromptSection = (value: unknown): value is PromptSectionName => typeof value === 'string' && (PROMPT_SECTIONS as readonly string[]).includes(value);

/** Coerce stored/partial values: unknown keys are dropped, missing ones default on. */
export function normalizeToggles(value: unknown): PromptSectionToggles {
    const source = (value ?? {}) as Partial<Record<PromptSectionName, unknown>>;
    const toggles = { ...DEFAULT_PROMPT_SECTIONS };
    for (const name of PROMPT_SECTIONS) if (typeof source[name] === 'boolean') toggles[name] = source[name] as boolean;
    return toggles;
}

export const disabledSections = (toggles: PromptSectionToggles): PromptSectionName[] => PROMPT_SECTIONS.filter((name) => !toggles[name]);

export const SECTION_LABEL: Record<PromptSectionName, string> = {
    memory: 'What earlier runs learned',
    knowledge: 'Knowledge and extra tools',
    environments: 'Test environments',
    extensions: 'Installed extensions',
};

/** A memory or knowledge match offered under a budget. */
export const MEMORY_TOKEN_BUDGET = 1200;
export const KNOWLEDGE_TOKEN_BUDGET = 1200;
/** A single section this large is a warning even when the whole prompt is fine. */
export const SECTION_TOKEN_WARN = 1500;
/** Beyond this the header-heavy part of the prompt competes with the task for the model's context. */
export const TOTAL_TOKEN_WARN = 24_000;

/**
 * Cheap, deterministic token estimate: ~4 characters per token. Good enough to warn before a run without a tokenizer
 * dependency. ponytail: no real BPE. Ceiling: languages with long words and mostly code undercount slightly.
 */
export function estimateTokens(text: string | null | undefined): number {
    const length = text?.trim().length ?? 0;
    return length === 0 ? 0 : Math.ceil(length / 4);
}

const slug = (heading: string): string =>
    heading
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 60) || 'section';

/**
 * Split a prompt into the parts it really has, by its `## ` headings. Fenced blocks (diffs, documents, JSON contracts) are
 * left alone: a `## ` inside one is content, not a heading.
 */
export function splitPromptSections(prompt: string): PromptSection[] {
    const lines = prompt.split('\n');
    const groups: Array<{ label: string; lines: string[] }> = [{ label: 'Preamble', lines: [] }];
    let fence: string | null = null;
    for (const line of lines) {
        const marker = /^(`{3,}|~{3,})/.exec(line.trim());
        if (marker) {
            if (!fence) fence = marker[1][0];
            else if (fence === marker[1][0]) fence = null;
        }
        if (!fence && line.startsWith('## ')) groups.push({ label: line.slice(3).trim(), lines: [] });
        else groups[groups.length - 1].lines.push(line);
    }
    const seen = new Map<string, number>();
    return groups.map((group) => {
        const base = group.label === 'Preamble' ? 'preamble' : slug(group.label);
        const count = seen.get(base) ?? 0;
        seen.set(base, count + 1);
        const text = group.lines.join('\n').trim();
        return { id: count ? `${base}-${count + 1}` : base, label: group.label, included: true, reason: null, chars: text.length, tokens: estimateTokens(text), text };
    });
}

/** The sections worth warning about: one oversized block, and a prompt that is large overall. */
export function promptWarnings(sections: readonly PromptSection[], totalTokens: number, limits: { section?: number; total?: number } = {}): PromptWarning[] {
    const sectionLimit = limits.section ?? SECTION_TOKEN_WARN;
    const totalLimit = limits.total ?? TOTAL_TOKEN_WARN;
    const warnings: PromptWarning[] = sections
        .filter((section) => section.included && section.tokens > sectionLimit)
        .map((section) => ({ section: section.label, tokens: section.tokens, message: `“${section.label}” is about ${section.tokens} tokens (over ${sectionLimit}); the agent may lose room for the task.` }));
    if (totalTokens > totalLimit) warnings.push({ section: 'prompt', tokens: totalTokens, message: `The prompt is about ${totalTokens} tokens (over ${totalLimit}); trim a section or switch one off before running.` });
    return warnings;
}

/** What a toggled-off section leaves behind: the context without that part, and the names to say so in the prompt. */
export function applySectionToggles(context: PromptContext, toggles: PromptSectionToggles): { context: PromptContext; disabled: string[] } {
    const next: PromptContext = { ...context };
    if (!toggles.memory) next.shared = undefined;
    if (!toggles.knowledge) next.platformTools = false;
    if (!toggles.environments) next.testing = null;
    if (!toggles.extensions) next.extensions = [];
    const disabled = disabledSections(toggles).map((name) => SECTION_LABEL[name]);
    return { context: { ...next, disabledSections: disabled }, disabled };
}

/** Keep the best-ranked items that fit, dropping the lowest value. Input order is the ranking. */
export function selectWithinBudget<T>(items: readonly T[], options: { budgetTokens: number; tokensOf: (item: T) => number }): { kept: T[]; omitted: T[] } {
    const kept: T[] = [];
    const omitted: T[] = [];
    let used = 0;
    for (const item of items) {
        const cost = Math.max(1, options.tokensOf(item));
        if (used + cost > options.budgetTokens && kept.length > 0) {
            omitted.push(item);
            continue;
        }
        kept.push(item);
        used += cost;
    }
    return { kept, omitted };
}

/** One line the prompt (or the preview) carries when a budget dropped something. */
export function omittedNote(count: number, what: string, plural = what.endsWith('y') ? `${what.slice(0, -1)}ies` : `${what}s`): string {
    if (count <= 0) return '';
    return `_${count} more ${count === 1 ? what : plural} ${count === 1 ? 'was' : 'were'} omitted to keep this within its token budget._`;
}
