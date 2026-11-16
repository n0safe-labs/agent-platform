/**
 * Runbook parsing and validation, without I/O.
 *
 * A runbook is a template plus declared variables. Parsing answers three questions before anything runs: are the
 * placeholders valid and declared, which variables are required and still empty, and what is the exact instruction
 * the job would receive? Template substitution itself is the playbooks' renderer, so both features behave the same.
 */
import { z } from 'zod';
import { cleanValue, renderTemplate, validateTemplate, type TemplateVariable } from '@/modules/playbooks/utils/playbook-template';

export interface RunbookVariableLike {
    key: string;
    label: string;
    type: string;
    required: boolean;
    default: string | null;
    options: string[];
    help: string;
}

export const RUNBOOK_SCOPE = z.string().trim().min(1).max(300);

/** The stored shape, validated before it can be listed or run. Unknown fields are refused. */
export const runbookDocumentSchema = z
    .object({
        key: z.string().trim().min(2).max(60),
        name: z.string().trim().min(2).max(100),
        description: z.string().trim().max(300).default(''),
        scope: RUNBOOK_SCOPE,
        mode: z.enum(['review', 'test', 'investigate']).default('investigate'),
        instruction: z.string().min(1).max(6000),
        variables: z
            .array(
                z.object({
                    key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
                    label: z.string().trim().min(1).max(80),
                    type: z.enum(['text', 'multiline', 'number', 'select', 'repository', 'pull_request']).default('text'),
                    required: z.boolean().default(false),
                    default: z.string().max(2000).nullable().default(null),
                    options: z.array(z.string().trim().min(1).max(100)).max(30).default([]),
                    help: z.string().max(300).default(''),
                }),
            )
            .max(20)
            .default([]),
        confirmText: z.string().trim().max(300).default(''),    })
    .strict();

export type RunbookDocument = z.infer<typeof runbookDocumentSchema>;

/** The first template problem, in words; null when the instruction is acceptable. */
export function runbookTemplateProblem(instruction: string, variables: readonly RunbookVariableLike[]): string | null {
    const keys = new Set(variables.map((variable) => variable.key));
    if (keys.size !== variables.length) return 'Variable keys must be unique.';
    const problems = validateTemplate(instruction, variables);
    if (problems.malformed.length) return `Only plain {{key}} placeholders are allowed, not ${problems.malformed.slice(0, 3).join(', ')}.`;
    if (problems.unknown.length) return `Unknown variable${problems.unknown.length === 1 ? '' : 's'}: ${problems.unknown.map((key) => `{{${key}}}`).join(', ')}.`;
    return null;
}

/** Variables with no value (and no default) that a run needs; required ones count even when the template omits them. */
export function missingRunbookVariables(variables: readonly RunbookVariableLike[], values: Record<string, string>): string[] {
    return variables
        .filter((variable) => variable.required)
        .filter((variable) => !cleanValue(values[variable.key] ?? '', variable.type) && !cleanValue(variable.default ?? '', variable.type))
        .map((variable) => variable.key);
}

/** The exact instruction a run would get, with the defaults applied and missing values named. */
export function renderRunbook(instruction: string, variables: readonly RunbookVariableLike[], values: Record<string, string>): { text: string; missing: string[]; truncated: boolean } {
    const declared: TemplateVariable[] = variables.map((variable) => ({ key: variable.key, type: variable.type, required: variable.required, default: variable.default }));
    const effective: Record<string, string> = {};
    for (const variable of variables) {
        const value = cleanValue(values[variable.key] ?? '', variable.type) || cleanValue(variable.default ?? '', variable.type);
        if (value) effective[variable.key] = value;
    }
    const result = renderTemplate(instruction, declared, effective);
    const missing = new Set([...result.missing, ...missingRunbookVariables(variables, values)]);
    return { text: result.text, missing: [...missing], truncated: result.truncated };
}

/** A confirmation line a person reads before confirming. */
export function confirmationFor(runbook: Pick<RunbookDocument, 'name' | 'confirmText' | 'mode'>, rendered: string): string {
    const text = runbook.confirmText.trim();
    if (text) return text;
    const first = rendered.split('\n').find((line) => line.trim())?.trim() ?? '';
    return `Start “${runbook.name}” as a ${runbook.mode} job${first ? `: ${first.slice(0, 160)}` : ''}?`;
}
