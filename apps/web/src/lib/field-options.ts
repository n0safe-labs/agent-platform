/**
 * Pure helpers behind the settings form: dynamic option lists, what is known about a chosen model, which settings that
 * model makes irrelevant, and the small affordances of plain text inputs. Nothing here touches React, so it is tested directly.
 */

export interface ModelFacts {
    reasoning?: boolean;
    reasoningEfforts?: string[];
    contextWindow?: number;
    tools?: boolean;
    vision?: boolean;
    description?: string;
}

export interface PickerOption {
    value: string;
    label: string;
    hint?: string;
    group?: string;
    facts?: ModelFacts;
    /** The value is stored but the plugin does not list it (any more). */
    custom?: boolean;
}

export type Capability = 'reasoning' | 'tools' | 'vision';

/** The listed options, plus every chosen value the list does not have, kept visible and marked as custom. */
export function withStored(options: readonly PickerOption[], chosen: readonly string[]): PickerOption[] {
    const known = new Set(options.map((option) => option.value));
    const extra = chosen.filter((value) => value && !known.has(value)).map((value): PickerOption => ({ value, label: value, custom: true }));
    return [...extra, ...options];
}

/** Options narrowed by what the person typed (value, label, hint or group), in their original order. */
export function filterOptions(options: readonly PickerOption[], query: string): PickerOption[] {
    const needle = query.trim().toLowerCase();
    if (!needle) return [...options];
    return options.filter((option) => [option.value, option.label, option.hint ?? '', option.group ?? ''].some((text) => text.toLowerCase().includes(needle)));
}

/** Options by heading, headings in first-seen order; options without one come first. */
export function groupOptions(options: readonly PickerOption[]): Array<{ title: string | null; options: PickerOption[] }> {
    const groups: Array<{ title: string | null; options: PickerOption[] }> = [];
    for (const option of options) {
        const title = option.group ?? null;
        let group = groups.find((entry) => entry.title === title);
        if (!group) {
            group = { title, options: [] };
            if (title === null) groups.unshift(group);
            else groups.push(group);
        }
        group.options.push(option);
    }
    return groups;
}

/** 128000 -> "128k", 1048576 -> "1M", 8192 -> "8k". */
export function formatContext(tokens: number): string {
    if (tokens >= 1_000_000) return `${Number((tokens / 1_048_576 >= 1 && tokens % 1_048_576 === 0 ? tokens / 1_048_576 : tokens / 1_000_000).toFixed(1))}M`;
    if (tokens >= 1000) return `${Math.round(tokens / 1000)}k`;
    return String(tokens);
}

/** The badges that say what a model can do; a fact that is not known gets no badge (it is not "no"). */
export function factBadges(facts: ModelFacts | null | undefined): Array<{ key: string; label: string; tone: 'on' | 'off' }> {
    if (!facts) return [];
    const out: Array<{ key: string; label: string; tone: 'on' | 'off' }> = [];
    if (facts.reasoning !== undefined) out.push({ key: 'reasoning', label: facts.reasoning ? 'Reasoning' : 'No reasoning', tone: facts.reasoning ? 'on' : 'off' });
    if (facts.vision !== undefined) out.push({ key: 'vision', label: facts.vision ? 'Vision' : 'No vision', tone: facts.vision ? 'on' : 'off' });
    if (facts.tools !== undefined) out.push({ key: 'tools', label: facts.tools ? 'Tools' : 'No tools', tone: facts.tools ? 'on' : 'off' });
    if (facts.contextWindow) out.push({ key: 'context', label: `${formatContext(facts.contextWindow)} context`, tone: 'on' });
    return out;
}

export type Applicability = 'applies' | 'hidden' | 'unconfirmed';

/**
 * Whether a setting that `needs` a model capability should be shown. `facts` is what the picker knows about the chosen model:
 * `undefined` = not known (list not loaded, no model chosen, or the provider says nothing). Only a fact that says "no" hides
 * the setting; an unknown one keeps it, with a hint that it is not confirmed.
 */
export function applicability(capability: Capability, facts: ModelFacts | null | undefined): Applicability {
    const known = facts?.[capability];
    if (known === false) return 'hidden';
    return known === true ? 'applies' : 'unconfirmed';
}

/** Keeps the choices a model supports (plus the neutral one and the value already chosen) when its efforts are known. */
export function limitEfforts<T extends { value: string }>(options: readonly T[], facts: ModelFacts | null | undefined, neutral: string, current?: string): T[] {
    const efforts = facts?.reasoningEfforts;
    if (!efforts?.length) return [...options];
    return options.filter((option) => option.value === neutral || option.value === current || efforts.includes(option.value));
}

interface TextRules {
    type: 'text' | 'url';
    minLength?: number;
    maxLength?: number;
    pattern?: string;
    patternHint?: string;
    httpsOnly?: boolean;
}

/** A reason a typed value is not acceptable, found as the person types (the server stays the authority). Empty is never an error here. */
export function localIssue(rules: TextRules, value: string): string | null {
    if (!value) return null;
    if (rules.type === 'url') {
        try {
            const url = new URL(value);
            if (!(url.protocol === 'http:' || url.protocol === 'https:') || !url.hostname) return 'Must be an http(s) URL';
            if (rules.httpsOnly && url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]', '::1'].includes(url.hostname)) return 'Must be an https URL';
        } catch {
            return 'Must be an http(s) URL';
        }
        return null;
    }
    const max = rules.maxLength ?? 200;
    if (value.length > max) return `Too long (at most ${max} characters)`;
    if (rules.minLength && value.length < rules.minLength) return `Too short (at least ${rules.minLength} characters)`;
    if (rules.pattern) {
        try {
            if (!new RegExp(`^(?:${rules.pattern})$`).test(value)) return rules.patternHint ?? 'Not in the expected format';
        } catch {
            // A bad pattern in a manifest never blocks the form.
        }
    }
    return null;
}

/** "12 / 120", shown once the text is long enough to matter (or always when the limit is small). */
export function counterText(length: number, maxLength: number | undefined): string | null {
    if (!maxLength) return null;
    return `${length} / ${maxLength}`;
}

/** What to show in an empty input: the default, else an example found in the hints ("e.g. /srv/runbooks"), else a generic one. */
export function placeholderFor(field: { type: 'text' | 'url'; default?: string; patternHint?: string; help?: string }): string | undefined {
    if (field.default) return field.default;
    for (const source of [field.patternHint, field.help]) {
        const match = source?.match(/(?:e\.g\.|for example|ex:)\s*([^\s,;()]+)/i);
        if (match?.[1]) return match[1].replace(/[.]+$/, '');
    }
    return field.type === 'url' ? 'https://…' : undefined;
}
