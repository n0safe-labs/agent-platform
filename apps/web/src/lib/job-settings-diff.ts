/**
 * The harness and model settings a job ran under, read from the job record and the events it wrote. Compare uses the
 * same view for two or three jobs so a difference is found once, not once per pair.
 */

export type SettingsJob = {
    id: string;
    timeoutSeconds?: number | null;
    workerRuntime?: string | null;
    agentProvider?: string | null;
    agentModel?: string | null;
    validation?: Record<string, unknown> | null;
};

export type SettingsEvent = { type: string; payload?: Record<string, unknown> | null; message?: string | null };

export type SettingsSession = { usage?: { requests?: number } | null; toolCount?: number };

export type JobSettings = {
    jobId: string;
    harness: string | null;
    harnessVersion: number | null;
    provider: string | null;
    model: string | null;
    stepBudget: number | null;
    stepCount: number | null;
    timeoutSeconds: number | null;
    workerRuntime: string | null;
};

export type SettingsDifference = { label: string; detail: string };

const objectOf = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const positive = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.trunc(value) : null);

const last = (events: readonly SettingsEvent[], type: string): SettingsEvent | undefined => {
    for (let index = events.length - 1; index >= 0; index -= 1) if (events[index]!.type === type) return events[index];
    return undefined;
};

/** `document.key@vN`, the way the worker names the harness in its own notice. */
export function harnessLabel(document: unknown): { harness: string | null; harnessVersion: number | null } {
    const entry = objectOf(document);
    const key = typeof entry.key === 'string' && entry.key.trim() ? entry.key.trim() : null;
    const version = positive(entry.version);
    return { harness: key, harnessVersion: version };
}

export function jobSettings(job: SettingsJob, events: readonly SettingsEvent[], session: SettingsSession = {}): JobSettings {
    const harnessEvent = last(events, 'agent.harness');
    const fromHarness = harnessLabel(objectOf(harnessEvent?.payload).document);
    const providerEvent = last(events, 'agent.provider');
    const providerPayload = objectOf(providerEvent?.payload);
    const effort = objectOf(objectOf(last(events, 'agent.runtime_features')?.payload).effort);
    const validation = job.validation ?? {};

    return {
        jobId: job.id,
        harness: fromHarness.harness,
        harnessVersion: fromHarness.harnessVersion,
        provider: (typeof providerPayload.provider === 'string' ? providerPayload.provider : null) ?? job.agentProvider ?? null,
        model: (typeof providerPayload.model === 'string' ? providerPayload.model : null) ?? job.agentModel ?? null,
        stepBudget: positive(effort.stepBudget) ?? positive(validation.maxSteps),
        stepCount: session.usage?.requests ?? (typeof session.toolCount === 'number' ? session.toolCount : null),
        timeoutSeconds: positive(job.timeoutSeconds),
        workerRuntime: job.workerRuntime ?? null,
    };
}

export const settingsHarnessLabel = (settings: JobSettings): string =>
    settings.harness ? `${settings.harness}${settings.harnessVersion ? `@v${settings.harnessVersion}` : ''}` : 'built-in harness';

export const settingsProviderLabel = (settings: JobSettings): string => [settings.provider, settings.model].filter(Boolean).join(' · ');

const where = (jobs: readonly JobSettings[], read: (settings: JobSettings) => string, absent = 'not recorded'): string =>
    jobs.map((settings, index) => `Job ${index + 1}: ${read(settings) || absent}`).join(', ') + '.';

/** The fields worth calling out across the columns. Provider/model is already a compare row of its own. */
export function settingsDifferences(jobs: readonly JobSettings[]): SettingsDifference[] {
    if (jobs.length < 2) return [];
    const found: SettingsDifference[] = [];
    const harnesses = jobs.map(settingsHarnessLabel);
    if (new Set(harnesses).size > 1) found.push({ label: 'Harness differs', detail: where(jobs, settingsHarnessLabel) });
    const budgets = jobs.map((settings) => (settings.stepBudget === null ? '' : `${settings.stepBudget} steps`));
    if (new Set(budgets).size > 1) found.push({ label: 'Step budget differs', detail: where(jobs, (settings) => (settings.stepBudget === null ? '' : `${settings.stepBudget} steps`)) });
    const counts = jobs.map((settings) => (settings.stepCount === null ? '' : `${settings.stepCount} steps`));
    if (new Set(counts).size > 1 && counts.every(Boolean)) found.push({ label: 'Step count differs', detail: where(jobs, (settings) => (settings.stepCount === null ? '' : `${settings.stepCount} steps`)) });
    const timeouts = jobs.map((settings) => (settings.timeoutSeconds === null ? '' : `${settings.timeoutSeconds}s timeout`));
    if (new Set(timeouts).size > 1) found.push({ label: 'Timeout differs', detail: where(jobs, (settings) => (settings.timeoutSeconds === null ? '' : `${settings.timeoutSeconds}s timeout`)) });
    const runtimes = jobs.map((settings) => settings.workerRuntime ?? '');
    if (new Set(runtimes).size > 1 && runtimes.some(Boolean)) found.push({ label: 'Worker runtime differs', detail: where(jobs, (settings) => settings.workerRuntime ?? '') });
    return found;
}
