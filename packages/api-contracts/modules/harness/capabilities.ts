import { z } from 'zod';

/** What a runtime (worker image, host, sandbox) declares it can do. */
export const harnessRuntimeCapabilitySchema = z.object({
    name: z.string().trim().min(1).default('runtime'),
    version: z.string().trim().default('1.0.0'),
    features: z.array(z.string()).default([]),
    tools: z.array(z.string()).default([]),
    providers: z.array(z.string()).default([]),
});
export type HarnessRuntimeCapability = z.infer<typeof harnessRuntimeCapabilitySchema>;
export type HarnessRuntimeCapabilityInput = z.input<typeof harnessRuntimeCapabilitySchema>;

export type HarnessCapabilityKind = 'feature' | 'tool' | 'provider';

export interface MissingHarnessCapability {
    /** The requirement as written in the spec. */
    capability: string;
    kind: HarnessCapabilityKind;
    name: string;
    reason: string;
}

export interface HarnessCapabilityCheck {
    ok: boolean;
    runtime: HarnessRuntimeCapability;
    satisfied: string[];
    missing: MissingHarnessCapability[];
}

function parseCapability(capability: string): { kind: HarnessCapabilityKind; name: string } {
    const separator = capability.indexOf(':');
    if (separator === -1) return { kind: 'feature', name: capability.trim() };
    const prefix = capability.slice(0, separator).trim();
    const name = capability.slice(separator + 1).trim();
    if (prefix === 'tool' || prefix === 'provider' || prefix === 'feature') return { kind: prefix, name };
    return { kind: 'feature', name: capability.trim() };
}

/** Compare a spec's required capabilities with what the runtime declares. */
export function checkHarnessCapabilities(
    required: readonly string[],
    runtimeInput: HarnessRuntimeCapabilityInput,
): HarnessCapabilityCheck {
    const runtime = harnessRuntimeCapabilitySchema.parse(runtimeInput);
    const declared: Record<HarnessCapabilityKind, Set<string>> = {
        feature: new Set(runtime.features),
        tool: new Set(runtime.tools),
        provider: new Set(runtime.providers),
    };
    const satisfied: string[] = [];
    const missing: MissingHarnessCapability[] = [];

    for (const capability of required) {
        const { kind, name } = parseCapability(capability);
        if (declared[kind].has(name)) {
            satisfied.push(capability);
            continue;
        }
        const reason =
            kind === 'tool'
                ? `runtime "${runtime.name}" does not expose tool "${name}"`
                : kind === 'provider'
                  ? `runtime "${runtime.name}" does not support provider "${name}"`
                  : `runtime "${runtime.name}" does not declare feature "${name}"`;
        missing.push({ capability, kind, name, reason });
    }

    return { ok: missing.length === 0, runtime, satisfied, missing };
}
