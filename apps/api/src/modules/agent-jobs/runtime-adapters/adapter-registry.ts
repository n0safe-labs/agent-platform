/**
 * Adapter registry.
 *
 * Resolves by id or alias and picks the first adapter in a fallback chain that really reports every required capability.
 * Probing is part of resolution: a registered adapter that cannot run git is rejected with the reason the adapter gave.
 */

import type { CapabilityReport, RuntimeAdapter, WorkerRequirement } from './runtime-adapter';

export interface AdapterRegistration {
    adapter: RuntimeAdapter;
    /** Extra aliases in addition to `adapter.aliases`. */
    aliases?: readonly string[];
    /** Higher is tried earlier when `resolveForRequirements` has no explicit fallback list. Defaults to 0. */
    priority?: number;
}

export interface RejectedAdapter {
    id: string;
    reasons: string[];
}

export type AdapterResolution =
    | { ok: true; adapter: RuntimeAdapter; report: CapabilityReport; chain: string[] }
    | { ok: false; chain: string[]; rejected: RejectedAdapter[] };

interface Entry {
    adapter: RuntimeAdapter;
    aliases: readonly string[];
    priority: number;
}

export class AdapterRegistry {
    private readonly entries = new Map<string, Entry>();
    private readonly lookup = new Map<string, string>();

    register(adapter: RuntimeAdapter, options: Omit<AdapterRegistration, 'adapter'> = {}): this {
        if (!adapter || typeof adapter.id !== 'string' || adapter.id.trim() === '') {
            throw new TypeError('adapter needs a non-empty id');
        }
        if (this.entries.has(adapter.id)) throw new RangeError(`adapter "${adapter.id}" is already registered`);
        const aliases = [...new Set([...(adapter.aliases ?? []), ...(options.aliases ?? [])])];
        for (const alias of aliases) {
            if (typeof alias !== 'string' || alias.trim() === '') throw new TypeError('adapter aliases must be non-empty strings');
            if (alias === adapter.id) throw new RangeError(`adapter "${adapter.id}" cannot alias itself`);
            if (this.lookup.has(alias)) throw new RangeError(`adapter alias "${alias}" is already registered`);
        }
        const priority = options.priority ?? 0;
        if (!Number.isFinite(priority)) throw new RangeError('adapter priority must be finite');

        this.entries.set(adapter.id, { adapter, aliases, priority });
        this.lookup.set(adapter.id, adapter.id);
        for (const alias of aliases) this.lookup.set(alias, adapter.id);
        return this;
    }

    /** Id and aliases are both accepted. */
    resolve(id: string): RuntimeAdapter | undefined {
        if (typeof id !== 'string') return undefined;
        const canonical = this.lookup.get(id);
        return canonical === undefined ? undefined : this.entries.get(canonical)?.adapter;
    }

    /** Registration order by descending priority, then id, for deterministic output. */
    list(): RuntimeAdapter[] {
        return [...this.entries.values()]
            .sort((a, b) => b.priority - a.priority || a.adapter.id.localeCompare(b.adapter.id))
            .map((entry) => entry.adapter);
    }

    fallbackChain(id: string, fallbacks: readonly string[] = []): string[] {
        const chain: string[] = [];
        const seen = new Set<string>();
        for (const requested of [id, ...fallbacks]) {
            if (typeof requested !== 'string') continue;
            const canonical = this.lookup.get(requested) ?? requested;
            if (!seen.has(canonical)) {
                seen.add(canonical);
                chain.push(canonical);
            }
        }
        return chain;
    }

    async resolveForRequirements(
        id: string,
        requirements: readonly WorkerRequirement[],
        fallbacks?: readonly string[],
    ): Promise<AdapterResolution> {
        const fallbackIds = fallbacks ?? this.list().map((adapter) => adapter.id);
        const chain = this.fallbackChain(id, fallbackIds);
        const rejected: RejectedAdapter[] = [];

        for (const candidate of chain) {
            const adapter = this.resolve(candidate);
            if (!adapter) {
                rejected.push({ id: candidate, reasons: [`Runtime "${candidate}" is not registered`] });
                continue;
            }

            let report: CapabilityReport;
            try {
                report = await adapter.probeCapabilities();
            } catch (error) {
                const message = error instanceof Error ? error.message : 'capability probe failed';
                rejected.push({ id: adapter.id, reasons: [`Probe failed: ${message}`] });
                continue;
            }

            const reasons: string[] = [];
            if (!report.available) reasons.push(report.detail);
            for (const requirement of requirements) {
                const state = report.capabilities[requirement];
                if (!state?.supported) reasons.push(`${requirement}: ${state?.reason ?? 'not supported'}`);
            }
            if (reasons.length === 0) return { ok: true, adapter, report, chain };
            rejected.push({ id: adapter.id, reasons });
        }

        return { ok: false, chain, rejected };
    }
}
