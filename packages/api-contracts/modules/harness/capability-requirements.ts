import { z } from 'zod';
import { effectiveHarnessTools, type HarnessSpec } from './spec';

/** What a project or runtime already offers; names are matched literally. */
export const harnessCapabilityInventorySchema = z.object({
    mcp: z.array(z.string()).default([]),
    skills: z.array(z.string()).default([]),
    knowledge: z.array(z.string()).default([]),
    models: z.array(z.string()).default([]),
    providers: z.array(z.string()).default([]),
    tools: z.array(z.string()).default([]),
    features: z.array(z.string()).default([]),
});
export type HarnessCapabilityInventory = z.infer<typeof harnessCapabilityInventorySchema>;
export type HarnessCapabilityInventoryInput = z.input<typeof harnessCapabilityInventorySchema>;

export const HARNESS_REQUIREMENT_KINDS = ['mcp', 'skill', 'knowledge', 'model', 'tool', 'capability'] as const;
export type HarnessRequirementKind = (typeof HARNESS_REQUIREMENT_KINDS)[number];

export const harnessRequirementSchema = z.object({
    kind: z.enum(HARNESS_REQUIREMENT_KINDS),
    name: z.string(),
    /** The phase that narrows the requirement, or null for the whole harness. */
    phaseId: z.string().nullable(),
    satisfied: z.boolean(),
    /** Who covers it: the supplied inventory, or nobody yet. */
    satisfiedBy: z.enum(['available', 'missing']),
    hint: z.string(),
});
export type HarnessRequirement = z.infer<typeof harnessRequirementSchema>;

export const harnessCapabilityReportRowSchema = z.object({
    scope: z.string(),
    key: z.string(),
    name: z.string(),
    version: z.string(),
    requirements: z.array(harnessRequirementSchema),
    satisfied: z.number().int(),
    missing: z.number().int(),
});
export type HarnessCapabilityReportRow = z.infer<typeof harnessCapabilityReportRowSchema>;

export const harnessCapabilityHintSchema = z.object({
    role: z.enum(HARNESS_REQUIREMENT_KINDS),
    title: z.string(),
    detail: z.string(),
    harnesses: z.array(z.string()),
    requirements: z.number().int(),
});
export type HarnessCapabilityHint = z.infer<typeof harnessCapabilityHintSchema>;

export const harnessCapabilityReportSchema = z.object({
    inventory: harnessCapabilityInventorySchema,
    harnesses: z.array(harnessCapabilityReportRowSchema),
    totals: z.object({
        harnesses: z.number().int(),
        requirements: z.number().int(),
        satisfied: z.number().int(),
        missing: z.number().int(),
    }),
    hints: z.array(harnessCapabilityHintSchema),
});
export type HarnessCapabilityReport = z.infer<typeof harnessCapabilityReportSchema>;

export const HARNESS_REQUIREMENT_HINTS: Record<HarnessRequirementKind, { title: string; detail: string }> = {
    mcp: {
        title: 'Enable the MCP server',
        detail: 'Register the server in Settings → MCP, grant it to this project, then restart the worker so the handshake is rebuilt.',
    },
    skill: {
        title: 'Publish the skill',
        detail: "Add the skill to the project's skill library and make sure the worker image ships with the same revision.",
    },
    knowledge: {
        title: 'Connect the knowledge source',
        detail: 'Create or index the source for this project; an unindexed source returns nothing and the prompt looks empty.',
    },
    model: {
        title: 'Configure the model',
        detail: "Add the model to the provider configuration, allow it on the project, and check the provider key is present in the worker's environment.",
    },
    tool: {
        title: 'Enable the tool',
        detail: 'Enable the tool in the tool catalog or remove it from the allowlist; a denied or unknown tool is dropped at run time.',
    },
    capability: {
        title: 'Upgrade the runtime',
        detail: 'Declare the capability on the worker (features/tools/providers) or rebuild the image that provides it.',
    },
};

function inventorySet(inventory: HarnessCapabilityInventory, kind: HarnessRequirementKind): Set<string> {
    switch (kind) {
        case 'mcp':
            return new Set(inventory.mcp);
        case 'skill':
            return new Set(inventory.skills);
        case 'knowledge':
            return new Set(inventory.knowledge);
        case 'model':
            return new Set(inventory.models);
        case 'tool':
            return new Set(inventory.tools);
        case 'capability':
            return new Set([...inventory.features, ...inventory.tools, ...inventory.providers]);
    }
}

function requirement(
    inventory: HarnessCapabilityInventory,
    kind: HarnessRequirementKind,
    name: string,
    phaseId: string | null,
): HarnessRequirement {
    const satisfied = inventorySet(inventory, kind).has(name);
    return {
        kind,
        name,
        phaseId,
        satisfied,
        satisfiedBy: satisfied ? 'available' : 'missing',
        hint: HARNESS_REQUIREMENT_HINTS[kind].detail,
    };
}

/** Every MCP server, skill, knowledge source, model, tool and runtime capability a spec asks for. */
export function collectHarnessRequirements(
    spec: HarnessSpec,
    inventory: HarnessCapabilityInventory,
): HarnessRequirement[] {
    const requirements: HarnessRequirement[] = [];
    const add = (kind: HarnessRequirementKind, name: string, phaseId: string | null = null): void => {
        if (!name.trim()) return;
        if (requirements.some((entry) => entry.kind === kind && entry.name === name && entry.phaseId === phaseId)) return;
        requirements.push(requirement(inventory, kind, name, phaseId));
    };

    for (const name of spec.mcp) add('mcp', name);
    for (const name of spec.skills) add('skill', name);
    for (const name of spec.knowledge?.sources ?? []) add('knowledge', name);
    if (spec.model?.model) add('model', spec.model.model);
    for (const tool of spec.tools.allow) add('tool', tool);
    for (const capability of spec.requiredCapabilities) add('capability', capability, null);
    for (const phase of spec.phases) {
        for (const tool of phase.tools.allow) add('tool', tool, phase.id);
        if (phase.model?.model) add('model', phase.model.model, phase.id);
        for (const tool of effectiveHarnessTools(spec, phase)) add('tool', tool, phase.id);
    }
    return requirements;
}

/** Aggregate every harness in a scope and turn the gaps into role-specific install hints. */
export function buildHarnessCapabilityReport(
    specs: ReadonlyArray<{ scope: string; key: string; spec: HarnessSpec }>,
    inventoryInput: HarnessCapabilityInventoryInput = {},
): HarnessCapabilityReport {
    const inventory = harnessCapabilityInventorySchema.parse(inventoryInput);
    const harnesses = specs.map(({ scope, key, spec }): HarnessCapabilityReportRow => {
        const requirements = collectHarnessRequirements(spec, inventory);
        return {
            scope,
            key,
            name: spec.name,
            version: spec.version,
            requirements,
            satisfied: requirements.filter((entry) => entry.satisfied).length,
            missing: requirements.filter((entry) => !entry.satisfied).length,
        };
    });

    const hints = new Map<HarnessRequirementKind, { harnesses: Set<string>; requirements: number }>();
    for (const row of harnesses) {
        for (const entry of row.requirements) {
            if (entry.satisfied) continue;
            const bucket = hints.get(entry.kind) ?? { harnesses: new Set<string>(), requirements: 0 };
            bucket.harnesses.add(row.key);
            bucket.requirements += 1;
            hints.set(entry.kind, bucket);
        }
    }

    return {
        inventory,
        harnesses,
        totals: {
            harnesses: harnesses.length,
            requirements: harnesses.reduce((sum, row) => sum + row.requirements.length, 0),
            satisfied: harnesses.reduce((sum, row) => sum + row.satisfied, 0),
            missing: harnesses.reduce((sum, row) => sum + row.missing, 0),
        },
        hints: [...hints.entries()].map(([role, bucket]) => ({
            role,
            ...HARNESS_REQUIREMENT_HINTS[role],
            harnesses: [...bucket.harnesses].sort(),
            requirements: bucket.requirements,
        })),
    };
}
