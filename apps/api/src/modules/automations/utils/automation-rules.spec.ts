import { describe, expect, it } from 'vitest';
import type { AgentJob } from '@/config/drizzle/schema';
import type { AutomationConfig, AutomationEvent } from '@agent-platform/api-contracts/modules/automations';
import {
    automationProblem,
    ciAutomationEvent,
    issueAutomationEvent,
    jobAutomationEvent,
    matchAutomation,
    normaliseAutomation,
    utcDayStart,
} from './automation-rules';

const config = (over: Partial<AutomationConfig> = {}): AutomationConfig => ({
    name: 'Rule',
    enabled: true,
    trigger: 'job.failed',
    filters: { project: null, repository: null, role: null, labels: [], conclusion: null },
    action: { kind: 'action', id: 'investigate_failure', variables: {} },
    variables: {},
    caps: { perDay: 20 },
    dryRun: false,
    schedule: null,
    ...over,
});

const event = (over: Partial<AutomationEvent['subject']> = {}, trigger: AutomationEvent['trigger'] = 'job.failed'): AutomationEvent => ({
    trigger,
    subject: {
        kind: 'job',
        id: 'job-1',
        revision: 'FAILED:2024-05-01T10:00:00.000Z',
        project: 'github:acme/app',
        repository: 'acme/app',
        role: 'issue_solver',
        labels: ['bug'],
        conclusion: 'failure',
        url: '/jobs/job-1',
        title: 'Fix it',
        ...over,
    },
});

describe('normaliseAutomation', () => {
    it('fills every default', () => {
        const parsed = normaliseAutomation({ name: ' R ', trigger: 'job.succeeded', action: { kind: 'action', id: 'run_tests', variables: {} } });
        expect(parsed.enabled).toBe(true);
        expect(parsed.caps.perDay).toBe(20);
        expect(parsed.dryRun).toBe(false);
        expect(parsed.filters).toEqual({ project: null, repository: null, role: null, labels: [], conclusion: null });
    });
});

describe('automationProblem', () => {
    it('requires a cron for schedule triggers and rejects one otherwise', () => {
        expect(automationProblem(config({ trigger: 'schedule' }))).toContain('cron');
        expect(automationProblem(config({ trigger: 'schedule', schedule: { cron: '0 9 * * *', timezone: 'UTC' } }))).toContain('project');
        expect(automationProblem(config({ schedule: { cron: '0 9 * * *', timezone: 'UTC' } }))).toContain('only used by the schedule');
        expect(automationProblem(config({ trigger: 'schedule', schedule: { cron: '0 9 * * *', timezone: 'UTC' }, filters: { ...config().filters, project: 'github:acme/app' } }))).toBeNull();
    });
});

describe('matchAutomation', () => {
    it('matches a bare rule', () => {
        expect(matchAutomation(config(), event())).toBeNull();
    });

    it('rejects a different trigger, a disabled rule and each filter', () => {
        expect(matchAutomation(config(), event({}, 'job.succeeded'))).toContain('trigger');
        expect(matchAutomation(config({ enabled: false }), event())).toContain('disabled');
        expect(matchAutomation(config({ filters: { ...config().filters, project: 'github:other/repo' } }), event())).toContain('project');
        expect(matchAutomation(config({ filters: { ...config().filters, repository: 'other/repo' } }), event())).toContain('repository');
        expect(matchAutomation(config({ filters: { ...config().filters, role: 'investigator' } }), event())).toContain('role');
        expect(matchAutomation(config({ filters: { ...config().filters, conclusion: 'success' } }), event())).toContain('conclusion');
        expect(matchAutomation(config({ filters: { ...config().filters, labels: ['bug', 'backend'] } }), event())).toContain('backend');
    });

    it('compares project, repository, role and labels case-insensitively', () => {
        expect(
            matchAutomation(
                config({ filters: { project: 'GitHub:ACME/App', repository: 'ACME/APP', role: 'ISSUE_SOLVER', labels: ['BUG'], conclusion: 'FAILURE' } }),
                event(),
            ),
        ).toBeNull();
    });

    it('starts the cap window at UTC midnight', () => {
        expect(utcDayStart(new Date('2024-05-01T23:59:59Z')).toISOString()).toBe('2024-05-01T00:00:00.000Z');
    });
});

describe('event builders', () => {
    it('maps a failed job and a succeeded job to their trigger and conclusion', () => {
        const job = {
            id: 'job-1',
            state: 'FAILED',
            sourcePlugin: 'github',
            sourceScope: 'acme/app',
            repositoryFullName: 'acme/app',
            role: 'issue_solver',
            issueTitle: 'Fix it',
            finishedAt: new Date('2024-05-01T10:00:00Z'),
            updatedAt: new Date('2024-05-01T10:00:00Z'),
        } as AgentJob;
        expect(jobAutomationEvent(job)).toMatchObject({ trigger: 'job.failed', subject: { project: 'github:acme/app', conclusion: 'failure', id: 'job-1' } });
        expect(jobAutomationEvent({ ...job, state: 'SUCCEEDED' })).toMatchObject({ trigger: 'job.succeeded', subject: { conclusion: 'success' } });
        expect(jobAutomationEvent({ ...job, state: 'TIMED_OUT' })).toMatchObject({ trigger: 'job.failed', subject: { conclusion: 'timed_out' } });
    });

    it('maps a CI completion and dedupes by run attempt', () => {
        const ci = ciAutomationEvent(
            { repository: 'acme/app', branch: 'main', headSha: 'abc', conclusion: 'failure', prNumbers: [], url: 'https://ci', source: 'workflow_run', runId: 7, runAttempt: 2 },
            'github',
        );
        expect(ci).toMatchObject({ trigger: 'ci.completed', subject: { project: 'github:acme/app', id: 'ci:acme/app:7:2', revision: 'abc:failure:2' } });
    });

    it('maps issue opened and labelled work events only', () => {
        const work = {
            type: 'work' as const,
            deliveryId: 'delivery-1',
            work: { scope: 'acme/app', number: 4, targetType: 'issue' as const, labels: ['bug'], url: 'https://issue', title: 'Bug' },
            trigger: { event: 'issues', action: 'opened', actor: 'sam' },
        };
        expect(issueAutomationEvent(work, 'github')).toMatchObject({ trigger: 'issue.opened', subject: { id: 'github:acme/app#4', revision: 'delivery-1', labels: ['bug'] } });
        const labeled = { ...work, trigger: { event: 'issues', action: 'labeled', actor: 'sam', label: 'agent-ready' } };
        expect(issueAutomationEvent(labeled, 'github')?.subject.labels).toEqual(['bug', 'agent-ready']);
        expect(issueAutomationEvent({ ...work, trigger: { event: 'issues', action: 'edited', actor: 'sam' } }, 'github')).toBeNull();
    });
});
