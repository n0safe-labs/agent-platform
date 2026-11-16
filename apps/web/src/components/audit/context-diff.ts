/**
 * A compact context diff for the audit page. Prompt lines are compared as a multiset: what disappeared and what
 * appeared, without an edit-distance graph over a 24k-token prompt.
 */
export interface PreviewLike {
    prompt: string;
    tokenEstimate: number;
    tools: ReadonlyArray<{ name: string; source: string; access: string; offered: boolean }>;
    sections: ReadonlyArray<{ id: string; label: string; included: boolean; tokens: number; text: string }>;
}

export interface PreviewDiff {
    addedLines: string[];
    removedLines: string[];
    addedTools: string[];
    removedTools: string[];
    changedTools: Array<{ name: string; from: string; to: string }>;
    addedSections: string[];
    removedSections: string[];
    changedSections: string[];
    tokenDelta: number;
    same: boolean;
}

const counts = (lines: readonly string[]): Map<string, number> => {
    const map = new Map<string, number>();
    for (const line of lines) map.set(line, (map.get(line) ?? 0) + 1);
    return map;
};

const oneSide = (left: readonly string[], right: readonly string[]): { added: string[]; removed: string[] } => {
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
};

export function diffPreviews(a: PreviewLike, b: PreviewLike): PreviewDiff {
    const lines = oneSide(a.prompt.split('\n'), b.prompt.split('\n'));
    const aTools = new Map(a.tools.map((tool) => [tool.name, tool]));
    const bTools = new Map(b.tools.map((tool) => [tool.name, tool]));
    const addedTools: string[] = [];
    const removedTools: string[] = [];
    const changedTools: PreviewDiff['changedTools'] = [];
    for (const name of new Set([...aTools.keys(), ...bTools.keys()])) {
        const left = aTools.get(name);
        const right = bTools.get(name);
        if (!left) addedTools.push(name);
        else if (!right) removedTools.push(name);
        else if (left.access !== right.access || left.offered !== right.offered) changedTools.push({ name, from: `${left.access}${left.offered ? '' : ' · off'}`, to: `${right.access}${right.offered ? '' : ' · off'}` });
    }
    const aSections = new Map(a.sections.map((section) => [section.id, section]));
    const bSections = new Map(b.sections.map((section) => [section.id, section]));
    const addedSections: string[] = [];
    const removedSections: string[] = [];
    const changedSections: string[] = [];
    for (const id of new Set([...aSections.keys(), ...bSections.keys()])) {
        const left = aSections.get(id);
        const right = bSections.get(id);
        if (!left) addedSections.push(right!.label);
        else if (!right) removedSections.push(left.label);
        else if (left.included !== right.included || left.tokens !== right.tokens || left.text !== right.text) changedSections.push(left.label);
    }
    return {
        addedLines: lines.added,
        removedLines: lines.removed,
        addedTools,
        removedTools,
        changedTools,
        addedSections,
        removedSections,
        changedSections,
        tokenDelta: b.tokenEstimate - a.tokenEstimate,
        same: lines.added.length === 0 && lines.removed.length === 0 && addedTools.length === 0 && removedTools.length === 0 && changedTools.length === 0 && addedSections.length === 0 && removedSections.length === 0 && changedSections.length === 0,
    };
}
