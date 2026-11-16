import type { HarnessEnvironmentDependency, HarnessEnvironmentKind, HarnessSpec } from './spec';

export interface HarnessEnvironmentService {
    name: string;
    kind: HarnessEnvironmentKind | string;
    url?: string | null;
    status?: 'running' | 'stopped' | 'unknown';
}

export interface HarnessEnvironmentResolution {
    /** Services that are running and only need their URL handed to the worker. */
    attach: HarnessEnvironmentService[];
    /** Services that exist but are stopped; the worker records the start request instead of inventing a URL. */
    start: HarnessEnvironmentService[];
    /** Required dependencies the project does not have; the job must not start. */
    missing: HarnessEnvironmentDependency[];
    /** Optional dependencies the project does not have. */
    skipped: HarnessEnvironmentDependency[];
    refused: boolean;
    reasons: string[];
}

/** Match requested services against the environments the project already registered. No service is started here. */
export function resolveEnvironmentDependencies(
    dependencies: readonly HarnessEnvironmentDependency[],
    available: readonly HarnessEnvironmentService[],
): HarnessEnvironmentResolution {
    const byName = new Map(available.map((service) => [service.name, service]));
    const resolution: HarnessEnvironmentResolution = { attach: [], start: [], missing: [], skipped: [], refused: false, reasons: [] };
    for (const dependency of dependencies) {
        const service = byName.get(dependency.name);
        if (!service) {
            if (dependency.required) {
                resolution.missing.push(dependency);
                resolution.reasons.push(`environment "${dependency.name}" (${dependency.kind}) is not configured`);
            } else {
                resolution.skipped.push(dependency);
            }
            continue;
        }
        if (service.status === 'stopped') {
            resolution.start.push(service);
            resolution.reasons.push(`environment "${dependency.name}" is stopped and must be started`);
        } else {
            resolution.attach.push(service);
        }
    }
    resolution.refused = resolution.missing.length > 0;
    return resolution;
}

/** What the worker gets: attachable URLs plus the start requests it cannot fulfil itself. */
export function harnessEnvironmentEnv(resolution: HarnessEnvironmentResolution): Record<string, string> {
    const out: Record<string, string> = {};
    if (resolution.attach.length > 0) {
        out.AGENT_HARNESS_ENVIRONMENTS = JSON.stringify(
            resolution.attach.map((service) => ({ name: service.name, kind: service.kind, url: service.url ?? null })),
        );
    }
    if (resolution.start.length > 0) {
        out.AGENT_HARNESS_ENVIRONMENT_START = JSON.stringify(resolution.start.map((service) => ({ name: service.name, kind: service.kind })));
    }
    return out;
}

export function specEnvironmentDependencies(spec: HarnessSpec): HarnessEnvironmentDependency[] {
    return spec.environments ?? [];
}
