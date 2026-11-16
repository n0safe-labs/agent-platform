/**
 * Context diff: what changed in what a job is told between two runs.
 *
 * Two prompt previews are compared, never the live prompt: the preview is built from the same inputs and is already
 * redacted. Prompt lines are compared as a multiset (what disappeared, what appeared), which stays linear on large
 * prompts and is enough to answer "what did this run gain or lose?" without a full edit-distance graph.
 */
import type { PromptPreview } from '@agent-platform/api-contracts';

export interface ContextSnapshot {
    jobId: string | null;
    repository: string;
    role: string;
    prompt: string;
    tokenEstimate: number;
    tools: ReadonlyArray<{ name: string; source: string; access: string; offered: boolean }>;
    sections: ReadonlyArray<{ id: string; label: string; included: boolean; tokens: number; text: string }>;
}

export interface PromptLineDiff {
    added: string[];
    removed: string[];
    /** True when the two prompts are the same multiset of lines. */
    same: boolean;
    lines: { a: number; b: number };
}

export interface SectionChange {
    id: string;
    label: string;
    a: { included: boolean; tokens: number } | null;
    b: { included: boolean; tokens: number } | null;
}

export interface ToolChange {
    name: string;
    source: string;
    a: { access: string; offered: boolean } | null;
    b: { access: string; offered: boolean } | null;
}

export interface ContextDiff {
    a: { jobId: string | null; repository: string; role: string; tokenEstimate: number };
    b: { jobId: string | null; repository: string; role: string; tokenEstimate: number };
    changed: boolean;
    prompt: PromptLineDiff;
    sections: { added: SectionChange[]; removed: SectionChange[]; changed: SectionChange[] };
    tools: { added: ToolChange[]; removed: ToolChange[]; changed: ToolChange[] };
    tokens: { a: number; b: number; delta: number };
}

export function snapshotOf(preview: PromptPreview): ContextSnapshot {
    return {
        jobId: preview.jobId,
        repository: preview.repository,
        role: preview.role,
        prompt: preview.prompt,
        tokenEstimate: preview.tokenEstimate,
        tools: preview.tools,
        sections: preview.sections,
    };
}

const counts = (lines: readonly string[]): Map<string, number> => {
    const map = new Map<string, number>();
    for (const line of lines) map.set(line, (map.get(line) ?? 0) + 1);
    return map;
};

/** Lines only on one side, in the order they appear there. Repeats are respected. */
function oneSide(left: readonly string[], right: readonly string[]): { added: string[]; removed: string[] } {
    const leftBudget = counts(left);
    const rightBudget = counts(right);
    const removed: string[] = [];
    for (const line of left) {
        const remaining = rightBudget.get(line) ?? 0;
        if (remaining > 0) rightBudget.set(line, remaining - 1);
        else removed.push(line);
    }
    const added: string[] = [];
    for (const line of right) {
        const remaining = leftBudget.get(line) ?? 0;
        if (remaining > 0) leftBudget.set(line, remaining - 1);
        else added.push(line);
    }
    return { added, removed };
}

export function diffContext(a: ContextSnapshot, b: ContextSnapshot): ContextDiff {
    const aLines = a.prompt.split('\n');
    const bLines = b.prompt.split('\n');
    const { added, removed } = oneSide(aLines, bLines);

    const aSections = new Map(a.sections.map((section) => [section.id, section]));
    const bSections = new Map(b.sections.map((section) => [section.id, section]));
    const addedSections: SectionChange[] = [];
    const removedSections: SectionChange[] = [];
    const changedSections: SectionChange[] = [];
    for (const id of new Set([...aSections.keys(), ...bSections.keys()])) {
        const left = aSections.get(id) ?? null;
        const right = bSections.get(id) ?? null;
        const view = (section: typeof left) => (section ? { included: section.included, tokens: section.tokens } : null);
        const change: SectionChange = { id, label: right?.label ?? left!.label, a: view(left), b: view(right) };
        if (!left) addedSections.push(change);
        else if (!right) removedSections.push(change);
        else if (left.included !== right.included || left.tokens !== right.tokens || left.text !== right.text) changedSections.push(change);
    }

    const aTools = new Map(a.tools.map((tool) => [tool.name, tool]));
    const bTools = new Map(b.tools.map((tool) => [tool.name, tool]));
    const addedTools: ToolChange[] = [];
    const removedTools: ToolChange[] = [];
    const changedTools: ToolChange[] = [];
    for (const name of new Set([...aTools.keys(), ...bTools.keys()])) {
        const left = aTools.get(name) ?? null;
        const right = bTools.get(name) ?? null;
        const view = (tool: typeof left) => (tool ? { access: tool.access, offered: tool.offered } : null);
        const change: ToolChange = { name, source: right?.source ?? left!.source, a: view(left), b: view(right) };
        if (!left) addedTools.push(change);
        else if (!right) removedTools.push(change);
        else if (left.access !== right.access || left.offered !== right.offered) changedTools.push(change);
    }

    return {
        a: { jobId: a.jobId, repository: a.repository, role: a.role, tokenEstimate: a.tokenEstimate },
        b: { jobId: b.jobId, repository: b.repository, role: b.role, tokenEstimate: b.tokenEstimate },
        changed: added.length > 0 || removed.length > 0 || addedSections.length + removedSections.length + changedSections.length + addedTools.length + removedTools.length + changedTools.length > 0,
        prompt: { added, removed, same: added.length === 0 && removed.length === 0, lines: { a: aLines.length, b: bLines.length } },
        sections: { added: addedSections, removed: removedSections, changed: changedSections },
        tools: { added: addedTools, removed: removedTools, changed: changedTools },
        tokens: { a: a.tokenEstimate, b: b.tokenEstimate, delta: b.tokenEstimate - a.tokenEstimate },
    };
}
