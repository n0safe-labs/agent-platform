import type { HarnessResolvedCapabilities } from '@agent-platform/api-contracts';

/**
 * Pure mapping from a harness's resolved capabilities to what one run gets: the MCP servers it may use, the skills
 * and knowledge it reads, the sub-agent cap and the model env. The worker does the I/O; this file does the decisions.
 */

export interface HarnessMcpSelection<T extends { name: string }> {
    /** Servers that survive the harness allowlist (and the names that always pass). */
    servers: T[];
    /** Declared names the runtime could not offer: off, blocked or unknown. */
    missing: string[];
}

/**
 * Empty `declared` keeps every available server (the current behavior). A non-empty list narrows to those names,
 * plus `always` (the platform's own server, without which the run loses its tools).
 */
export function selectHarnessMcp<T extends { name: string }>(
    declared: readonly string[],
    available: readonly T[],
    always: readonly string[] = [],
): HarnessMcpSelection<T> {
    if (declared.length === 0) return { servers: [...available], missing: [] };
    const wanted = new Set(declared);
    const keep = new Set([...always, ...declared]);
    const servers = available.filter((server) => keep.has(server.name));
    const present = new Set(servers.map((server) => server.name));
    return { servers, missing: [...wanted].filter((name) => !present.has(name)) };
}

export interface HarnessSkillSelection<T extends { key: string }> {
    skills: T[];
    missing: string[];
}

/** Empty `declared` keeps every effective skill; otherwise the declared keys are injected and the rest reported. */
export function selectHarnessSkills<T extends { key: string }>(declared: readonly string[], skills: readonly T[]): HarnessSkillSelection<T> {
    if (declared.length === 0) return { skills: [...skills], missing: [] };
    const wanted = new Set(declared);
    const selected = skills.filter((skill) => wanted.has(skill.key));
    const present = new Set(selected.map((skill) => skill.key));
    return { skills: selected, missing: [...wanted].filter((key) => !present.has(key)) };
}

export interface HarnessKnowledgeHit {
    title: string;
    sourceName: string;
    url?: string | null;
    snippet: string;
}

/** A bounded knowledge block for the system prompt. Empty hits produce no block. */
export function renderHarnessKnowledge(hits: readonly HarnessKnowledgeHit[], maxChars: number): string {
    if (hits.length === 0 || maxChars <= 0) return '';
    const parts = ['# Knowledge', 'Excerpts from the team knowledge base, chosen for this task.'];
    for (const hit of hits) {
        const source = hit.url ? `${hit.sourceName} · ${hit.url}` : hit.sourceName;
        parts.push(`## ${hit.title}\n_${source}_\n${hit.snippet.trim()}`);
    }
    const text = parts.join('\n\n');
    return text.length > maxChars ? `${text.slice(0, Math.max(0, maxChars - 24))}\n\n[… knowledge cut …]` : text;
}

/**
 * Narrow the repository's sub-agent policy by the harness: the harness may disable spawning or lower the cap, never
 * raise it. A cap of 0 means no sub-agent. Absent policy keeps the config untouched.
 */
export function applyHarnessSubagents<T extends { createSubAgents?: boolean | null; maxSubAgents?: number | null }>(
    config: T,
    policy: HarnessResolvedCapabilities['subagents'],
): T {
    if (!policy) return config;
    const cap = policy.enabled ? Math.max(0, policy.max) : 0;
    const allowed = config.maxSubAgents ?? cap;
    return {
        ...config,
        createSubAgents: config.createSubAgents === true && cap > 0,
        maxSubAgents: Math.min(allowed, cap),
    };
}

/** Model env overrides; a field the harness did not set is not sent, so the provider's own setting stands. */
export function harnessEnvOverrides(capabilities: HarnessResolvedCapabilities): Record<string, string> {
    const out: Record<string, string> = {};
    const model = capabilities.model;
    if (!model) return out;
    if (model.model) out.AGENT_MODEL = model.model;
    if (model.temperature !== null) out.AGENT_TEMPERATURE = String(model.temperature);
    if (model.reasoning) out.AGENT_REASONING_EFFORT = model.reasoning;
    return out;
}

/** The harness fields the native loop reads at run time: phase models, approvals, hooks and the final output contract. */
export function harnessPolicyEnv(profile: {
    phases: Array<{
        id: string;
        modelConfig?: { provider?: string | null; model: string | null; temperature: number | null; reasoning?: string | null } | null;
        outputContract?: { format: string; fields: string[]; schema: string };
        capabilities?: { mcp: string[]; skills: string[]; knowledge: { sources: string[]; query: string; maxChars: number } | null };
        skipped?: boolean;
    }>;
    approvals?: Array<{ tool: string; mode: string }>;
    hooks?: Array<{ id: string; event: string; tools: string[]; command: string; timeoutMs: number; enabled: boolean }>;
    environments?: { attach: Array<{ name: string; kind: string; url?: string | null }>; start: Array<{ name: string; kind: string }>; missing: Array<{ name: string; kind: string; required: boolean }> } | null;
}, options: { hooksAllowed?: boolean } = {}): Record<string, string> {
    const out: Record<string, string> = {};
    const models = Object.fromEntries(
        profile.phases.flatMap((phase) => {
            const config = phase.modelConfig;
            if (!config) return [];
            const entry = {
                ...(config.model ? { model: config.model } : {}),
                ...(config.temperature !== null ? { temperature: config.temperature } : {}),
            };
            return Object.keys(entry).length > 0 ? [[phase.id, entry] as const] : [];
        }),
    );
    if (Object.keys(models).length > 0) out.AGENT_PHASE_MODELS = JSON.stringify(models);
    const phaseCapabilities = Object.fromEntries(
        profile.phases.flatMap((phase) => (phase.capabilities ? [[phase.id, phase.capabilities] as const] : [])),
    );
    if (Object.keys(phaseCapabilities).length > 0) out.AGENT_PHASE_CAPABILITIES = JSON.stringify(phaseCapabilities);
    const skipped = profile.phases.filter((phase) => phase.skipped === true).map((phase) => phase.id);
    if (skipped.length > 0) out.AGENT_PHASE_SKIPPED = JSON.stringify(skipped);
    if (profile.approvals?.length) out.AGENT_TOOL_APPROVALS = JSON.stringify(profile.approvals);
    const hooks = (profile.hooks ?? []).filter((hook) => hook.enabled);
    if (hooks.length > 0) {
        out.AGENT_HARNESS_HOOKS = JSON.stringify(hooks);
        if (options.hooksAllowed) out.AGENT_HARNESS_HOOKS_ENABLED = '1';
    }
    const contract = [...profile.phases].reverse().find((phase) => phase.outputContract && phase.outputContract.format !== 'text');
    if (contract?.outputContract) out.AGENT_OUTPUT_CONTRACT = JSON.stringify(contract.outputContract);
    if (profile.environments) {
        if (profile.environments.attach.length > 0) {
            out.AGENT_HARNESS_ENVIRONMENTS = JSON.stringify(profile.environments.attach.map((service) => ({ name: service.name, kind: service.kind, url: service.url ?? null })));
        }
        if (profile.environments.start.length > 0) {
            out.AGENT_HARNESS_ENVIRONMENT_START = JSON.stringify(profile.environments.start.map((service) => ({ name: service.name, kind: service.kind })));
        }
        if (profile.environments.missing.length > 0) {
            out.AGENT_HARNESS_ENVIRONMENTS_REQUIRED = JSON.stringify(profile.environments.missing.map((service) => ({ name: service.name, kind: service.kind })));
        }
    }
    return out;
}
