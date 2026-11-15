/**
 * Health board model (pure).
 *
 * Collects what the probes actually reported: adapter health, image versions, per-capability results and recent failures.
 * Nothing is rounded into "healthy"; an unavailable adapter keeps its detail and reasons.
 */

import type { HealthReport, RuntimeCapability } from './runtime-adapter';

export interface ImageVersion {
    adapterId: string;
    image: string;
    version: string;
    digest?: string;
}

export interface ProbeResult {
    adapterId: string;
    capability: RuntimeCapability;
    supported: boolean;
    reason?: string;
    /** Epoch milliseconds. */
    at: number;
}

export interface AdapterFailure {
    adapterId: string;
    operation?: string;
    reason: string;
    /** Epoch milliseconds. */
    at: number;
}

export interface HealthBoardInput {
    generatedAt: number;
    adapters?: readonly HealthReport[];
    images?: readonly ImageVersion[];
    probes?: readonly ProbeResult[];
    failures?: readonly AdapterFailure[];
}

export interface AdapterBoardEntry extends HealthReport {
    lastFailure: AdapterFailure | null;
}

export interface HealthBoard {
    generatedAt: number;
    adapters: AdapterBoardEntry[];
    images: ImageVersion[];
    probes: ProbeResult[];
    lastFailures: AdapterFailure[];
    summary: {
        adapters: number;
        healthy: number;
        unhealthy: number;
        images: number;
        probes: number;
        unsupportedProbes: number;
    };
}

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function buildHealthBoard(input: HealthBoardInput): HealthBoard {
    if (!input || typeof input !== 'object') throw new TypeError('health board input is required');
    if (!Number.isFinite(input.generatedAt) || input.generatedAt < 0) throw new RangeError('generatedAt is invalid');

    const adapters = [...(input.adapters ?? [])];
    const images = [...(input.images ?? [])];
    const probes = [...(input.probes ?? [])];
    const failures = [...(input.failures ?? [])];

    failures.sort((a, b) => b.at - a.at || byText(a.adapterId, b.adapterId));
    const latest = new Map<string, AdapterFailure>();
    for (const failure of failures) {
        if (!latest.has(failure.adapterId)) latest.set(failure.adapterId, failure);
    }

    const entries: AdapterBoardEntry[] = adapters
        .map((adapter) => ({ ...adapter, lastFailure: latest.get(adapter.adapterId) ?? null }))
        .sort((a, b) => byText(a.adapterId, b.adapterId));

    images.sort(
        (a, b) =>
            byText(a.adapterId, b.adapterId) || byText(a.image, b.image) || byText(a.version, b.version),
    );
    probes.sort((a, b) => byText(a.adapterId, b.adapterId) || byText(a.capability, b.capability));

    const healthy = entries.filter((entry) => entry.ok).length;
    return {
        generatedAt: input.generatedAt,
        adapters: entries,
        images,
        probes,
        lastFailures: failures,
        summary: {
            adapters: entries.length,
            healthy,
            unhealthy: entries.length - healthy,
            images: images.length,
            probes: probes.length,
            unsupportedProbes: probes.filter((probe) => !probe.supported).length,
        },
    };
}
