import { z } from 'zod';
import { harnessVariableSchema, type HarnessSpec } from './spec';
import { promptVariableNames, renderHarnessPrompt, type HarnessVariableValue } from './variables';

/** Inline phase prompt editing: variable suggestions, lint for the draft and a rendered preview. Pure. */

export const HARNESS_PROMPT_ISSUE_CODES = ['empty_prompt', 'unknown_variable', 'unclosed_placeholder', 'long_prompt', 'unused_variable'] as const;
export type HarnessPromptIssueCode = (typeof HARNESS_PROMPT_ISSUE_CODES)[number];

export const harnessPromptIssueSchema = z.object({
    code: z.enum(HARNESS_PROMPT_ISSUE_CODES),
    severity: z.enum(['error', 'warning']),
    message: z.string(),
    /** The placeholder name the issue is about, when there is one. */
    variable: z.string().nullable().default(null),
});
export type HarnessPromptIssue = z.infer<typeof harnessPromptIssueSchema>;

export const harnessPromptSuggestionSchema = z.object({
    name: z.string(),
    type: z.enum(['string', 'text', 'number', 'boolean', 'enum']),
    required: z.boolean(),
    description: z.string(),
    /** `{{name}}`, ready to insert at the cursor. */
    token: z.string(),
    /** Declared in the spec, or only used in the prompt. */
    declared: z.boolean(),
});
export type HarnessPromptSuggestion = z.infer<typeof harnessPromptSuggestionSchema>;

export const harnessPromptPreviewSchema = z.object({
    text: z.string(),
    missing: z.array(z.string()),
    characters: z.number().int(),
});
export type HarnessPromptPreview = z.infer<typeof harnessPromptPreviewSchema>;

const MAX_PROMPT_CHARS = 20_000;

/** Lint one prompt against the spec's declared variables. Deterministic; no spec-wide lint here. */
export function lintHarnessPrompt(spec: HarnessSpec, prompt: string): HarnessPromptIssue[] {
    const issues: HarnessPromptIssue[] = [];
    const declared = new Map(spec.variables.map((variable) => [variable.name, variable]));
    const used = promptVariableNames(prompt);

    if (prompt.trim() === '') {
        issues.push({ code: 'empty_prompt', severity: 'error', message: 'The prompt is empty; the phase would run with no instructions.', variable: null });
    }
    if (prompt.length > MAX_PROMPT_CHARS) {
        issues.push({ code: 'long_prompt', severity: 'warning', message: `The prompt is ${prompt.length} characters; the ceiling is ${MAX_PROMPT_CHARS}.`, variable: null });
    }
    if (/{{[^}]*$/.test(prompt)) {
        issues.push({ code: 'unclosed_placeholder', severity: 'error', message: 'A `{{` placeholder is never closed.', variable: null });
    }
    for (const name of used) {
        if (!declared.has(name)) {
            issues.push({ code: 'unknown_variable', severity: 'error', message: `{{${name}}} is not a declared variable.`, variable: name });
        }
    }
    for (const variable of spec.variables) {
        if (variable.required && !used.includes(variable.name)) {
            issues.push({
                code: 'unused_variable',
                severity: 'warning',
                message: `Required variable "${variable.name}" is not used in this prompt.`,
                variable: variable.name,
            });
        }
    }
    return issues;
}

/** Autocomplete candidates: declared variables first, then names the prompt uses without declaring. */
export function harnessPromptSuggestions(spec: HarnessSpec, prompt: string): HarnessPromptSuggestion[] {
    const used = promptVariableNames(prompt);
    const declared = spec.variables.map((variable) => ({
        name: variable.name,
        type: variable.type,
        required: variable.required,
        description: variable.description,
        token: `{{${variable.name}}}`,
        declared: true,
    }));
    const extra = used
        .filter((name) => !spec.variables.some((variable) => variable.name === name))
        .map((name) => ({ name, type: 'string' as const, required: false, description: 'Used in the prompt but not declared', token: `{{${name}}}`, declared: false }));
    return [...declared, ...extra];
}

/** Replace the prompt of one phase, leaving every other field untouched. */
export function applyHarnessPromptDraft(spec: HarnessSpec, phaseId: string, prompt: string): HarnessSpec {
    const found = spec.phases.find((phase) => phase.id === phaseId);
    if (!found) throw new Error(`phase "${phaseId}" does not exist`);
    return { ...spec, phases: spec.phases.map((phase) => (phase.id === phaseId ? { ...phase, prompt } : phase)) };
}

/** Render a draft with the supplied values; unresolved placeholders stay visible. */
export function previewHarnessPromptDraft(prompt: string, values: Record<string, unknown> = {}): HarnessPromptPreview {
    const resolved: Record<string, HarnessVariableValue> = {};
    for (const [name, value] of Object.entries(values)) {
        if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') resolved[name] = value;
    }
    const rendered = renderHarnessPrompt(prompt, resolved);
    return { text: rendered.text, missing: rendered.missing, characters: rendered.text.length };
}

export interface HarnessSaveGate {
    allowed: boolean;
    errors: string[];
    warnings: string[];
}

/**
 * Saving is blocked by errors only. Warnings and parse issues raised by the UI as warnings never block a version,
 * so a person can save work in progress without the lint pretending to be a hard gate.
 */
export function harnessSaveGate(issues: readonly { severity: 'error' | 'warning'; message: string }[]): HarnessSaveGate {
    const errors = issues.filter((issue) => issue.severity === 'error').map((issue) => issue.message);
    const warnings = issues.filter((issue) => issue.severity === 'warning').map((issue) => issue.message);
    return { allowed: errors.length === 0, errors, warnings };
}

/** The snippet variables a saved prompt implies when the phase does not declare them. */
export function inferPromptVariables(prompt: string, spec: HarnessSpec) {
    return promptVariableNames(prompt).map((name) =>
        spec.variables.find((variable) => variable.name === name) ??
        harnessVariableSchema.parse({ name, type: 'string', required: false, description: 'Inferred from a prompt placeholder' }),
    );
}
