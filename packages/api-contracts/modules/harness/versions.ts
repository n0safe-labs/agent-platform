import type { HarnessBudgets, HarnessPhase, HarnessSpec, HarnessVariable } from './spec';

export interface HarnessPhaseChange {
    id: string;
    changes: string[];
}

export interface HarnessPromptChange {
    phaseId: string;
    before: string;
    after: string;
}

export interface HarnessBudgetChange {
    /** `harness` or `phase:<id>`. */
    scope: string;
    field: keyof HarnessBudgets;
    before: number;
    after: number;
}

export interface HarnessVariableDiff {
    added: string[];
    removed: string[];
    changed: string[];
}

export interface HarnessSpecDiff {
    identical: boolean;
    from: { id: string; name: string; version: string };
    to: { id: string; name: string; version: string };
    changedFields: string[];
    addedPhases: string[];
    removedPhases: string[];
    changedPhases: HarnessPhaseChange[];
    tools: { added: string[]; removed: string[]; deniedAdded: string[]; deniedRemoved: string[] };
    prompts: HarnessPromptChange[];
    budgets: HarnessBudgetChange[];
    variables: HarnessVariableDiff;
}

const BUDGET_FIELDS: readonly (keyof HarnessBudgets)[] = ['maxSteps', 'maxMinutes', 'maxTokens', 'maxCostUsd'];

function difference(after: readonly string[], before: readonly string[]): string[] {
    const previous = new Set(before);
    return after.filter((value) => !previous.has(value));
}

function sameVariable(a: HarnessVariable, b: HarnessVariable): boolean {
    return (
        a.type === b.type &&
        a.required === b.required &&
        a.default === b.default &&
        a.options.length === b.options.length &&
        a.options.every((option, index) => option === b.options[index]) &&
        a.description === b.description
    );
}

function phaseChanges(before: HarnessPhase, after: HarnessPhase): string[] {
    const changes: string[] = [];
    if (before.name !== after.name) changes.push('name');
    if (before.role !== after.role) changes.push('role');
    if (before.prompt !== after.prompt) changes.push('prompt');
    if (JSON.stringify(before.triggers) !== JSON.stringify(after.triggers)) changes.push('triggers');
    if (JSON.stringify(before.requires) !== JSON.stringify(after.requires)) changes.push('requires');
    if (before.approval !== after.approval) changes.push('approval');
    if (JSON.stringify(before.tools) !== JSON.stringify(after.tools)) changes.push('tools');
    if (JSON.stringify(before.budgets) !== JSON.stringify(after.budgets)) changes.push('budgets');
    if (JSON.stringify(before.outputContract) !== JSON.stringify(after.outputContract)) changes.push('outputContract');
    if (JSON.stringify(before.stopConditions) !== JSON.stringify(after.stopConditions)) changes.push('stopConditions');
    return changes;
}

/** Compare two specs. Pure data diff: added/removed/changed phases, tools, prompts and budgets. */
export function diffHarnessSpecs(before: HarnessSpec, after: HarnessSpec): HarnessSpecDiff {
    const changedFields: string[] = [];
    if (before.id !== after.id) changedFields.push('id');
    if (before.name !== after.name) changedFields.push('name');
    if (before.version !== after.version) changedFields.push('version');
    if (before.description !== after.description) changedFields.push('description');
    if (before.maxSteps !== after.maxSteps) changedFields.push('maxSteps');
    if (JSON.stringify(before.completion) !== JSON.stringify(after.completion)) changedFields.push('completion');
    if (JSON.stringify(before.metadata) !== JSON.stringify(after.metadata)) changedFields.push('metadata');

    const beforePhases = new Map(before.phases.map((phase) => [phase.id, phase]));
    const afterPhases = new Map(after.phases.map((phase) => [phase.id, phase]));
    const addedPhases = [...afterPhases.keys()].filter((id) => !beforePhases.has(id));
    const removedPhases = [...beforePhases.keys()].filter((id) => !afterPhases.has(id));
    const changedPhases: HarnessPhaseChange[] = [];
    const prompts: HarnessPromptChange[] = [];
    const budgets: HarnessBudgetChange[] = [];

    for (const [id, previous] of beforePhases) {
        const next = afterPhases.get(id);
        if (!next) continue;
        const changes = phaseChanges(previous, next);
        if (changes.length > 0) changedPhases.push({ id, changes });
        if (previous.prompt !== next.prompt) {
            prompts.push({ phaseId: id, before: previous.prompt, after: next.prompt });
        }
        for (const field of BUDGET_FIELDS) {
            if (previous.budgets[field] !== next.budgets[field]) {
                budgets.push({ scope: `phase:${id}`, field, before: previous.budgets[field], after: next.budgets[field] });
            }
        }
    }

    if (before.maxSteps !== after.maxSteps) {
        budgets.push({ scope: 'harness', field: 'maxSteps', before: before.maxSteps, after: after.maxSteps });
    }

    const variables: HarnessVariableDiff = {
        added: after.variables.filter((variable) => !before.variables.some((previous) => previous.name === variable.name)).map((v) => v.name),
        removed: before.variables.filter((variable) => !after.variables.some((next) => next.name === variable.name)).map((v) => v.name),
        changed: before.variables
            .filter((previous) => {
                const next = after.variables.find((variable) => variable.name === previous.name);
                return next ? !sameVariable(previous, next) : false;
            })
            .map((variable) => variable.name),
    };

    const tools = {
        added: difference(after.tools.allow, before.tools.allow),
        removed: difference(before.tools.allow, after.tools.allow),
        deniedAdded: difference(after.tools.deny, before.tools.deny),
        deniedRemoved: difference(before.tools.deny, after.tools.deny),
    };

    const identical =
        changedFields.length === 0 &&
        addedPhases.length === 0 &&
        removedPhases.length === 0 &&
        changedPhases.length === 0 &&
        prompts.length === 0 &&
        budgets.length === 0 &&
        tools.added.length === 0 &&
        tools.removed.length === 0 &&
        tools.deniedAdded.length === 0 &&
        tools.deniedRemoved.length === 0 &&
        variables.added.length === 0 &&
        variables.removed.length === 0 &&
        variables.changed.length === 0;

    return {
        identical,
        from: { id: before.id, name: before.name, version: before.version },
        to: { id: after.id, name: after.name, version: after.version },
        changedFields,
        addedPhases,
        removedPhases,
        changedPhases,
        tools,
        prompts,
        budgets,
        variables,
    };
}
