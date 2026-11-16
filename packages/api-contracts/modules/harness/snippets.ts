import { z } from 'zod';
import { harnessPhaseSchema, harnessVariableSchema, type HarnessPhase, type HarnessSpec } from './spec';
import { promptVariableNames } from './variables';

/** Reusable phase snippets: save one phase, insert it into any harness, keep placeholder variables versioned with it. */

export const HARNESS_SNIPPET_KIND = 'harness-snippet';

export const harnessPhaseSnippetSchema = z.object({
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(2000).default(''),
    /** The stored harness the snippet was taken from. */
    source: z
        .object({
            scope: z.string().trim().min(1).max(200),
            key: z.string().trim().min(1).max(120),
            phaseId: z.string().trim().min(1).max(64),
            version: z.number().int().positive().nullable().default(null),
        })
        .nullable()
        .default(null),
    phase: harnessPhaseSchema,
    /** Variables the placeholders need, copied from the source harness when declared there. */
    variables: z.array(harnessVariableSchema).default([]),
    createdAt: z.string().default(''),
});
export type HarnessPhaseSnippet = z.infer<typeof harnessPhaseSnippetSchema>;
export type HarnessPhaseSnippetInput = z.input<typeof harnessPhaseSnippetSchema>;

export interface HarnessSnippetEntry {
    key: string;
    version: number;
    snippet: HarnessPhaseSnippet;
}

export interface HarnessSnippetInsertOptions {
    /** Override the phase id; defaults to the snippet phase id with a numeric suffix when it collides. */
    phaseId?: string;
    /** Override the phase name; defaults to the snippet phase name. */
    name?: string;
    /** Insert before this phase instead of appending. */
    before?: string;
}

export interface HarnessSnippetInsertResult {
    spec: HarnessSpec;
    phaseId: string;
    addedVariables: string[];
    warnings: string[];
}

/** Capture a phase and the variables its prompt references. Pure. */
export function phaseToSnippet(
    phase: HarnessPhase,
    spec: HarnessSpec,
    source: HarnessPhaseSnippet['source'] = null,
    name = phase.name,
): HarnessPhaseSnippet {
    const variables = promptVariableNames(phase.prompt).map(
        (variableName) =>
            spec.variables.find((variable) => variable.name === variableName) ??
            harnessVariableSchema.parse({ name: variableName, type: 'string', required: false, description: 'Inferred from the snippet prompt' }),
    );
    return harnessPhaseSnippetSchema.parse({
        name,
        description: phase.prompt.trim().slice(0, 200),
        source,
        phase,
        variables,
        createdAt: new Date().toISOString(),
    });
}

/** Variable placeholders in the snippet's prompt, in first-appearance order. */
export function snippetPlaceholders(snippet: HarnessPhaseSnippet): string[] {
    return promptVariableNames(snippet.phase.prompt);
}

function uniquePhaseId(spec: HarnessSpec, wanted: string): string {
    const ids = new Set(spec.phases.map((phase) => phase.id));
    if (!ids.has(wanted)) return wanted;
    let suffix = 2;
    while (ids.has(`${wanted}-${suffix}`)) suffix += 1;
    return `${wanted}-${suffix}`;
}

/** Insert a snippet as a phase and bring the variables it needs. Existing variables win; type clashes warn. Pure. */
export function insertHarnessSnippet(spec: HarnessSpec, snippet: HarnessPhaseSnippet, options: HarnessSnippetInsertOptions = {}): HarnessSnippetInsertResult {
    const warnings: string[] = [];
    const phaseId = uniquePhaseId(spec, options.phaseId?.trim() || snippet.phase.id);
    const phase: HarnessPhase = { ...snippet.phase, id: phaseId, ...(options.name ? { name: options.name } : {}) };
    const variables = [...spec.variables];
    const addedVariables: string[] = [];

    for (const variable of snippet.variables) {
        const existing = variables.find((candidate) => candidate.name === variable.name);
        if (!existing) {
            variables.push(variable);
            addedVariables.push(variable.name);
        } else if (existing.type !== variable.type) {
            warnings.push(`Variable "${variable.name}" stays ${existing.type}; the snippet expected ${variable.type}.`);
        }
    }
    if (phase.requires.includes(phase.id)) {
        warnings.push(`Phase "${phase.id}" requires itself; the dependency was removed.`);
        phase.requires = phase.requires.filter((required) => required !== phase.id);
    }
    const missingRequires = phase.requires.filter((required) => !spec.phases.some((candidate) => candidate.id === required) && required !== phaseId);
    if (missingRequires.length > 0) warnings.push(`The snippet requires phases this harness does not define: ${missingRequires.join(', ')}.`);

    const phases = options.before
        ? (() => {
              const index = spec.phases.findIndex((candidate) => candidate.id === options.before);
              return index < 0 ? [...spec.phases, phase] : [...spec.phases.slice(0, index), phase, ...spec.phases.slice(index)];
          })()
        : [...spec.phases, phase];

    return { spec: { ...spec, variables, phases }, phaseId, addedVariables, warnings };
}

/** One snippet as a row for a table, with its placeholder names. */
export function snippetSummary(entry: HarnessSnippetEntry) {
    return {
        key: entry.key,
        version: entry.version,
        name: entry.snippet.name,
        phaseId: entry.snippet.phase.id,
        role: entry.snippet.phase.role,
        placeholders: snippetPlaceholders(entry.snippet),
        source: entry.snippet.source,
        createdAt: entry.snippet.createdAt,
    };
}
