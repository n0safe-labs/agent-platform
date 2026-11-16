import {
    harnessExtendsSchema,
    harnessSpecPatchSchema,
    mergeHarnessLayers,
    type HarnessExtends,
    type HarnessSpec,
    type HarnessSpecPatch,
} from './spec';

/**
 * Composition: a stored harness may `extends` another one and override fields locally.
 * Pure part: merge a base patch chain into one spec and name every field the last document overrode.
 * Reading the documents, and detecting cycles between them, belongs to the API.
 */

export interface HarnessCompositionRef {
    kind: string;
    scope: string;
    key: string;
    version: number | null;
}

export type HarnessCompositionIssueCode = 'composition_cycle' | 'composition_missing_base' | 'composition_invalid_base';

export interface HarnessCompositionIssue {
    code: HarnessCompositionIssueCode;
    message: string;
    /** The base document the issue is about; null for the chain itself. */
    key: string | null;
}

export interface HarnessComposition {
    ok: boolean;
    /** Oldest base first, the composed document last. */
    chain: HarnessCompositionRef[];
    spec: HarnessSpec;
    /** Field paths the composed document itself set. */
    overriddenFields: string[];
    /** Field paths that came from a base document. */
    inheritedFields: string[];
    issues: HarnessCompositionIssue[];
}

/** The document identity used for cycle detection; a missing version means "current". */
export function compositionKey(ref: HarnessCompositionRef): string {
    return `${ref.kind}:${ref.scope}:${ref.key}@${ref.version ?? 'current'}`;
}

export function compositionRefOf(value: HarnessExtends): HarnessCompositionRef {
    return { kind: value.kind, scope: value.scope, key: value.key, version: value.version ?? null };
}

/**
 * Merge a base-first chain of explicit patches. Only fields a document actually declared take part, so an absent
 * budget in a base does not reset the layer below it. The final entry is the composed document itself.
 */
export function composeHarnessPatches(patches: readonly HarnessSpecPatch[]): { spec: HarnessSpec; overriddenFields: string[]; inheritedFields: string[] } {
    if (patches.length === 0) throw new Error('composeHarnessPatches needs at least one patch');
    const layers = patches.map((spec, index) => ({
        // The last patch is the local override; earlier ones are ordered bases at equal precedence.
        layer: (index === patches.length - 1 ? 'repository' : 'org') as 'repository' | 'org',
        spec,
    }));
    const merged = mergeHarnessLayers(layers);
    const overriddenFields: string[] = [];
    const inheritedFields: string[] = [];
    for (const [path, layer] of Object.entries(merged.provenance)) {
        if (layer === 'repository') overriddenFields.push(path);
        else inheritedFields.push(path);
    }
    overriddenFields.sort();
    inheritedFields.sort();
    return { spec: merged.spec, overriddenFields, inheritedFields };
}

/**
 * Keep only the fields a stored document explicitly declares. Parsing a stored spec would fill every default and a
 * base document would then wipe the values it never set. Defaults introduced by the patch schema are pruned against
 * the raw data at every level, including inside phase and variable lists.
 */
export function explicitHarnessPatch(data: Record<string, unknown>): HarnessSpecPatch {
    const parsed = harnessSpecPatchSchema.safeParse(data);
    if (!parsed.success) {
        throw new Error(parsed.error.issues.map((issue) => `${issue.path.join('.') || 'spec'}: ${issue.message}`).join('; '));
    }
    return prunePatched(parsed.data, data) as HarnessSpecPatch;
}

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function prunePatched(value: unknown, raw: unknown): unknown {
    if (Array.isArray(value)) {
        return value.map((entry, index) => prunePatched(entry, Array.isArray(raw) ? raw[index] : undefined));
    }
    if (!isRecord(value)) return value;
    if (!isRecord(raw)) return value;
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
        if (!(key in raw)) continue;
        out[key] = prunePatched(entry, raw[key]);
    }
    return out;
}

/** The `extends` pointer of a raw document, if it has a usable one. */
export function extendsOf(data: Record<string, unknown>): HarnessExtends | null {
    const parsed = harnessExtendsSchema.safeParse(data.extends);
    return parsed.success ? parsed.data : null;
}
