import type { CiCompletion, HostEvent } from '@agent-platform/plugin-sdk';
import type { AgentJob } from '@/config/drizzle/schema';
import type { DocumentView } from '@agent-platform/api-contracts/modules/documents';
import type {
    Automation,
    AutomationConfig,
    AutomationEvent,
    AutomationInput,
    AutomationRun,
} from '@agent-platform/api-contracts/modules/automations';
import { automationConfigSchema, automationRunSchema } from '@agent-platform/api-contracts/modules/automations';

export const AUTOMATION_KIND = 'automation';
export const AUTOMATION_RUN_KIND = 'automation-run';
export const AUTOMATION_SCOPE = 'global';
export const AUTOMATION_LINK = '/settings#automations';

const lower = (value: string | null | undefined): string => (value ?? '').trim().toLowerCase();
const same = (a: string | null | undefined, b: string | null | undefined): boolean => lower(a) === lower(b);

/** Fills the defaults the input left out and validates the stored shape. */
export function normaliseAutomation(input: AutomationInput): AutomationConfig {
    return automationConfigSchema.parse({
        name: input.name,
        enabled: input.enabled ?? true,
        trigger: input.trigger,
        filters: input.filters ?? {},
        action: input.action,
        variables: input.variables ?? {},
        caps: input.caps ?? {},
        dryRun: input.dryRun ?? false,
        schedule: input.schedule ?? null,
    });
}

/** The first reason a definition cannot be saved, in words; null when it can. */
export function automationProblem(config: AutomationConfig): string | null {
    if (config.trigger === 'schedule') {
        if (!config.schedule) return 'A schedule trigger needs a cron expression and a timezone';
        if (!config.filters.project) return 'A schedule trigger needs a project in filters.project: there is no event to take it from';
    }
    if (config.trigger !== 'schedule' && config.schedule) return 'A cron expression is only used by the schedule trigger';
    return null;
}

/** Why this event does not match the rule; null when it does. */
export function matchAutomation(config: AutomationConfig, event: AutomationEvent): string | null {
    if (!config.enabled) return 'the automation is disabled';
    if (config.trigger !== event.trigger) return `trigger ${event.trigger} is not ${config.trigger}`;
    if (config.filters.project && !same(config.filters.project, event.subject.project)) return `project ${event.subject.project ?? '(none)'} is not ${config.filters.project}`;
    if (config.filters.repository && !same(config.filters.repository, event.subject.repository)) return `repository ${event.subject.repository ?? '(none)'} is not ${config.filters.repository}`;
    if (config.filters.role && !same(config.filters.role, event.subject.role)) return `role ${event.subject.role ?? '(none)'} is not ${config.filters.role}`;
    if (config.filters.conclusion && !same(config.filters.conclusion, event.subject.conclusion)) return `conclusion ${event.subject.conclusion ?? '(none)'} is not ${config.filters.conclusion}`;
    const labels = new Set(event.subject.labels.map(lower));
    const missing = config.filters.labels.filter((label) => !labels.has(lower(label)));
    if (missing.length) return `missing label${missing.length === 1 ? '' : 's'} ${missing.join(', ')}`;
    return null;
}

/** The job's terminal event: its state is the conclusion, its finish time the revision. */
export function jobAutomationEvent(job: AgentJob): AutomationEvent {
    const succeeded = job.state === 'SUCCEEDED';
    const conclusion = succeeded ? 'success' : job.state === 'TIMED_OUT' ? 'timed_out' : 'failure';
    return {
        trigger: succeeded ? 'job.succeeded' : 'job.failed',
        subject: {
            kind: 'job',
            id: job.id,
            revision: `${job.state}:${new Date(job.finishedAt ?? job.updatedAt).toISOString()}`,
            project: `${job.sourcePlugin}:${job.sourceScope ?? job.repositoryFullName}`,
            repository: job.repositoryFullName,
            role: job.role,
            labels: [],
            conclusion,
            url: `/jobs/${job.id}`,
            title: job.issueTitle ?? null,
        },
    };
}

export function ciAutomationEvent(ci: CiCompletion, source: string): AutomationEvent {
    return {
        trigger: 'ci.completed',
        subject: {
            kind: 'ci',
            id: `ci:${ci.repository}:${ci.runId ?? ci.headSha}:${ci.runAttempt ?? 1}`,
            revision: `${ci.headSha}:${ci.conclusion}:${ci.runAttempt ?? 1}`,
            project: `${source}:${ci.repository}`,
            repository: ci.repository,
            role: null,
            labels: [],
            conclusion: ci.conclusion,
            url: ci.url,
            title: ci.name ?? null,
        },
    };
}

/** `issue.opened` and `issue.labeled` from the same webhook event; other work events are ignored. */
export function issueAutomationEvent(event: Extract<HostEvent, { type: 'work' }>, source: string): AutomationEvent | null {
    const { trigger, work } = event;
    const isOpened = trigger.event === 'issues' && trigger.action === 'opened';
    const isLabeled = trigger.action === 'labeled' && Boolean(trigger.label?.trim());
    if (!isOpened && !isLabeled) return null;
    const labels = [...(work.labels ?? [])];
    if (isLabeled && trigger.label && !labels.some((label) => same(label, trigger.label))) labels.push(trigger.label);
    return {
        trigger: isLabeled ? 'issue.labeled' : 'issue.opened',
        subject: {
            kind: 'issue',
            id: `${source}:${work.scope}#${work.number}`,
            revision: event.deliveryId,
            project: `${source}:${work.scope}`,
            repository: work.scope,
            role: null,
            labels,
            conclusion: null,
            url: work.url ?? null,
            title: work.title ?? null,
        },
    };
}

/** A definition document plus a run summary, as the dashboard and the API see it. */
export function automationView(document: DocumentView, config: AutomationConfig, lastRun: AutomationRun | null): Automation {
    return {
        ...config,
        id: document.key,
        version: document.version,
        createdBy: document.createdBy,
        createdAt: document.createdAt,
        updatedAt: document.updatedAt,
        lastRun,
    };
}

/** A stored run document, or null when it is not one (hand-edited, or an older shape). */
export function storedRun(document: DocumentView): AutomationRun | null {
    const parsed = automationRunSchema.safeParse(document.data);
    return parsed.success ? parsed.data : null;
}

/** A stored definition, or null when it is not one. Missing top-level fields get their defaults. */
export function storedConfig(document: DocumentView): AutomationConfig | null {
    const parsed = automationConfigSchema.safeParse({
        enabled: true,
        filters: {},
        variables: {},
        caps: {},
        dryRun: false,
        schedule: null,
        ...document.data,
    });
    return parsed.success ? parsed.data : null;
}

/** Start of the UTC day the cap counts from. */
export function utcDayStart(now: Date): Date {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}
