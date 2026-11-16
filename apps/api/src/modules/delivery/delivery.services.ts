import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import type { alertSourceSchema, changesetProposeInput, changesetSchema, previewSchema, readinessEvaluateInput, readinessReportSchema, rollbackPlanSchema, securityFixSchema } from '@agent-platform/api-contracts/modules/delivery';
import { isPublicUrl } from '@/core/net/public-url';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { DocumentsService } from '@/modules/documents/documents.service';
import { EnvironmentsService } from '@/modules/agent-jobs/services/environments.service';
import { AgentJobsService } from '@/modules/agent-jobs/services/agent-jobs.service';
import { EvalsService } from '@/modules/evals/evals.service';
import { DeliveryGitHubService, type AlertContext } from './delivery-github.service';
import { CHANGESET_KIND, findById, PREVIEW_KIND, READINESS_REPORT_KIND, recordView, ROLLBACK_PLAN_KIND, SECURITY_FIX_KIND, short, viewOf } from './delivery.records';
import { changesetOrder, changesetPrompt, changesetPublication, changesetState, previewHealth, readinessVerdict, rollbackSteps, rollbackVerdict, securityFixChecklist, securityFixPrompt } from './delivery.logic';
import type { ReadinessCheck, RepoPublication } from './delivery.logic';

export type SecurityFix = z.infer<typeof securityFixSchema>;
export type ReadinessReport = z.infer<typeof readinessReportSchema>;
export type Preview = z.infer<typeof previewSchema>;
export type RollbackPlan = z.infer<typeof rollbackPlanSchema>;
export type Changeset = z.infer<typeof changesetSchema>;
export type AlertSource = z.infer<typeof alertSourceSchema>;


/** The platform that hosts the code, or a clear refusal: every delivery feature starts ordinary jobs on it. */
async function codeHostId(registry: PluginRegistry): Promise<string> {
    try {
        return await registry.defaultPlatformId('code-host');
    } catch {
        throw new BadRequestException('No code host is enabled yet: enable one on the Platforms page before starting delivery work');
    }
}

const previewName = (pullRequest: number) => `pr-${pullRequest}-preview`;

/** A fix job per security alert, deduplicated: the same alert always maps to one record and one job. */
@Injectable()
export class SecurityFixesService {
    constructor(
        private readonly documents: DocumentsService,
        private readonly jobs: AgentJobsService,
        private readonly github: DeliveryGitHubService,
        private readonly registry: PluginRegistry,
    ) {}

    async list(): Promise<SecurityFix[]> {
        return (await this.documents.list(SECURITY_FIX_KIND)).map((row) => recordView<SecurityFix>(row));
    }

    async create(input: { repository: string; alertSource: AlertSource; alertNumber: number; alert?: Partial<AlertContext>; preview: boolean }, actor: string): Promise<{ fix: SecurityFix; created: boolean }> {
        const key = `${input.repository}:alert:${input.alertSource}:${input.alertNumber}`;
        const existing = (await this.documents.list(SECURITY_FIX_KIND, input.repository)).find((row) => row.key === key);
        if (existing) return { fix: recordView<SecurityFix>(existing), created: false };

        const read = input.alert?.title ? null : await this.github.alert(input.repository, input.alertSource, input.alertNumber);
        const alert: AlertContext = {
            title: input.alert?.title ?? read?.title ?? `Alert #${input.alertNumber}`,
            severity: input.alert?.severity ?? read?.severity ?? 'unknown',
            description: input.alert?.description ?? read?.description ?? '',
            remediation: input.alert?.remediation ?? read?.remediation ?? '',
            advisory: input.alert?.advisory ?? read?.advisory ?? null,
            path: input.alert?.path ?? read?.path ?? null,
            url: input.alert?.url ?? read?.url ?? null,
        };
        const fix: SecurityFix = {
            id: 'pending',
            repository: input.repository,
            alertSource: input.alertSource,
            alertNumber: input.alertNumber,
            title: alert.title,
            severity: alert.severity,
            url: alert.url,
            jobId: null,
            checklist: securityFixChecklist(input.alertSource, alert.severity).map((item) => ({ item, done: false })),
            createdAt: new Date().toISOString(),
        };
        if (input.preview) return { fix, created: false };

        const platform = await codeHostId(this.registry);
        const prompt = securityFixPrompt({ repository: input.repository, source: input.alertSource, number: input.alertNumber, title: alert.title, severity: alert.severity, description: alert.description, remediation: alert.remediation, advisory: alert.advisory, path: alert.path, url: alert.url });
        const { job } = await this.jobs.createJob({
            repositoryFullName: input.repository,
            sourcePlugin: platform,
            sourceScope: input.repository,
            codePlugin: platform,
            issueNumber: 0,
            issueTitle: `Security fix: ${alert.title}`,
            issueUrl: alert.url,
            baseRef: null,
            prompt,
            trigger: 'manual',
            triggerActor: actor,
            role: 'issue_solver',
            targetType: 'task',
            target: { type: 'security_alert', source: input.alertSource, alertNumber: input.alertNumber, severity: alert.severity, advisory: alert.advisory },
            idempotencyKey: `security-fix:${input.repository}:${input.alertSource}:${input.alertNumber}`,
        });
        const stored = await this.documents.put(SECURITY_FIX_KIND, input.repository, key, { ...fix, id: '', jobId: job.id } as unknown as Record<string, unknown>);
        return { fix: recordView<SecurityFix>(stored), created: true };
    }
}

/** Release readiness: eval scores, check runs, approvals and open incidents, combined into one pass or block. */
@Injectable()
export class ReleaseReadinessService {
    constructor(
        private readonly documents: DocumentsService,
        private readonly github: DeliveryGitHubService,
        private readonly evals: EvalsService,
    ) {}

    async list(limit: number): Promise<ReadinessReport[]> {
        return (await this.documents.list(READINESS_REPORT_KIND)).slice(0, limit).map((row) => recordView<ReadinessReport>(row));
    }

    async evaluate(input: z.infer<typeof readinessEvaluateInput>): Promise<ReadinessReport> {
        const checks: ReadinessCheck[] = [];
        const scope = input.scope?.trim() || input.repository;
        const head = input.pullRequest ? await this.github.pullRequestHead(input.repository, input.pullRequest) : null;
        const ref = input.ref?.trim() || head?.sha || null;

        // Evaluations: the latest recorded run of the suite, not an average of history.
        if (input.suiteKey) {
            const runs = (await this.evals.listRuns(scope)).filter((run) => run.suiteKey === input.suiteKey);
            const latest = runs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
            checks.push(
                latest
                    ? {
                          id: 'evaluations',
                          label: `Evals · ${input.suiteKey}`,
                          status: latest.summary.score >= input.minEvalScore && !latest.summary.failed ? 'pass' : 'block',
                          detail: `score ${latest.summary.score.toFixed(2)} (needs ${input.minEvalScore.toFixed(2)}), ${latest.summary.passed}/${latest.summary.total} cases passed`,
                          evidence: latest.jobId ? `/jobs/${latest.jobId}` : latest.key,
                      }
                    : { id: 'evaluations', label: `Evals · ${input.suiteKey}`, status: 'block', detail: `no recorded run of “${input.suiteKey}” in ${scope}`, evidence: null },
            );
        } else {
            checks.push({ id: 'evaluations', label: 'Evals', status: 'skip', detail: 'no suite named, so no eval run gates this release', evidence: null });
        }

        // Check runs: named ones when given (a missing one is a block), otherwise every reported run must pass.
        if (!ref) {
            checks.push({ id: 'checks', label: 'Checks', status: 'block', detail: 'no ref and no pull request, so there are no check runs to read', evidence: null });
        } else {
            try {
                const runs = await this.github.checks(input.repository, ref);
                const failing = runs.filter((run) => run.status === 'failure' || run.status === 'pending');
                const missing = input.requiredChecks.filter((name) => !runs.some((run) => run.name === name));
                const requiredFailing = input.requiredChecks.length ? runs.filter((run) => input.requiredChecks.includes(run.name) && run.status !== 'success') : [];
                const blocking = [...new Set([...failing.map((run) => run.name), ...missing, ...requiredFailing.map((run) => run.name)])];
                checks.push({
                    id: 'checks',
                    label: 'Checks',
                    status: blocking.length || !runs.length ? 'block' : 'pass',
                    detail: !runs.length ? `no check runs reported for ${ref}` : blocking.length ? `blocking: ${blocking.slice(0, 8).join(', ')}` : `${runs.length} checks passed`,
                    evidence: ref,
                });
            } catch (error) {
                checks.push({ id: 'checks', label: 'Checks', status: 'block', detail: short(error instanceof Error ? error.message : String(error)), evidence: ref });
            }
        }

        // Approvals: latest review per person; a change request blocks whatever the approval count.
        if (!input.pullRequest) {
            checks.push({ id: 'approvals', label: 'Approvals', status: 'skip', detail: 'no pull request given', evidence: null });
        } else {
            try {
                const approvals = await this.github.approvals(input.repository, input.pullRequest);
                const blocked = approvals.changesRequested.length > 0 || approvals.approved < input.minApprovals;
                checks.push({
                    id: 'approvals',
                    label: 'Approvals',
                    status: blocked ? 'block' : 'pass',
                    detail: blocked
                        ? `${approvals.approved} approved (needs ${input.minApprovals})${approvals.changesRequested.length ? `; changes requested by ${approvals.changesRequested.join(', ')}` : ''}`
                        : `${approvals.approved} approved by ${approvals.reviewers.join(', ')}`,
                    evidence: `/pull/${input.pullRequest}`,
                });
            } catch (error) {
                checks.push({ id: 'approvals', label: 'Approvals', status: 'block', detail: short(error instanceof Error ? error.message : String(error)), evidence: null });
            }
        }

        // Incidents: whatever the caller knows is open. Any open incident blocks a release.
        checks.push(
            input.incidents.length
                ? { id: 'incidents', label: 'Incidents', status: 'block', detail: input.incidents.map((incident) => `${incident.severity}: ${incident.title}`).join('; '), evidence: input.incidents[0]?.url ?? null }
                : { id: 'incidents', label: 'Incidents', status: 'pass', detail: 'no open incident was reported', evidence: null },
        );

        // A preview the pull request already has: readiness for the thing being released, not the main branch.
        if (input.pullRequest) {
            const preview = (await this.documents.list(PREVIEW_KIND, input.repository)).find((row) => viewOf<Preview>(row).pullRequest === input.pullRequest);
            const state = preview ? viewOf<Preview>(preview) : null;
            checks.push(
                state
                    ? { id: 'preview', label: 'Preview', status: state.health === 'healthy' ? 'pass' : 'block', detail: `${state.health}: ${state.healthDetail}`, evidence: state.url }
                    : { id: 'preview', label: 'Preview', status: 'skip', detail: 'this pull request has no preview attached', evidence: null },
            );
        }

        const report: ReadinessReport = {
            id: '',
            repository: input.repository,
            ref,
            pullRequest: input.pullRequest ?? null,
            verdict: readinessVerdict(checks),
            checks,
            createdAt: new Date().toISOString(),
        };
        const stored = await this.documents.put(READINESS_REPORT_KIND, input.repository, `report:${randomUUID()}`, report as unknown as Record<string, unknown>);
        return recordView<ReadinessReport>(stored);
    }
}

/** Pull request previews: resolved from the pull request's deployment (or given), attached to a job as an environment. */
@Injectable()
export class PreviewEnvironmentsService {
    constructor(
        private readonly documents: DocumentsService,
        private readonly environments: EnvironmentsService,
        private readonly github: DeliveryGitHubService,
        private readonly registry: PluginRegistry,
    ) {}

    async list(repository?: string): Promise<Preview[]> {
        const rows = repository ? await this.documents.list(PREVIEW_KIND, repository) : await this.documents.list(PREVIEW_KIND);
        return rows.map((row) => recordView<Preview>(row));
    }

    async attach(input: { repository: string; pullRequest: number; url?: string; jobId?: string; resolve?: boolean }, actor: string): Promise<Preview> {
        const head = await this.github.pullRequestHead(input.repository, input.pullRequest);
        const ref = head?.sha ?? null;
        const url = input.url ?? (ref ? (await this.github.previewUrl(input.repository, ref))?.url : null) ?? null;
        if (!url) throw new BadRequestException(`No preview URL is known for ${input.repository}#${input.pullRequest}: give one, or make sure its latest deployment has a successful status`);
        if (!/^https?:\/\//i.test(url)) throw new BadRequestException('A preview URL must be http(s)');

        const platform = await codeHostId(this.registry);
        const scope = `repo:${platform}:${input.repository}`;
        const name = previewName(input.pullRequest);
        const existing = (await this.environments.list()).find((row) => row.scope === scope && row.name === name);
        const environment = existing
            ? await this.environments.update(existing.id, { baseUrl: url, notes: `Preview of pull request #${input.pullRequest}, attached by ${actor}` })
            : await this.environments.create({ scope, name, kind: 'preview', baseUrl: url, notes: `Preview of pull request #${input.pullRequest}, attached by ${actor}`, facts: { pullRequest: String(input.pullRequest) }, appliesTo: [scope], allowWrites: true }, actor);

        const key = `${input.repository}:pr:${input.pullRequest}`;
        const previous = (await this.documents.list(PREVIEW_KIND, input.repository)).find((row) => row.key === key);
        const preview: Preview = {
            id: '',
            repository: input.repository,
            pullRequest: input.pullRequest,
            ref,
            jobId: input.jobId ?? (previous ? viewOf<Preview>(previous).jobId : null),
            url,
            environmentId: environment?.id ?? null,
            health: 'unknown',
            healthDetail: 'not probed yet',
            checkedAt: null,
            createdAt: new Date().toISOString(),
        };
        const stored = await this.documents.put(PREVIEW_KIND, input.repository, key, preview as unknown as Record<string, unknown>);
        return recordView<Preview>(stored);
    }

    /** Probe the preview over the public internet only: a private address would make this server a proxy. */
    async check(id: string): Promise<Preview> {
        const document = await findById(this.documents, PREVIEW_KIND, id);
        if (!document) throw new NotFoundException('No preview with that id');
        const preview = viewOf<Preview>(document);
        let status: number | null = null;
        let error: string | null = null;
        if (!isPublicUrl(preview.url)) {
            const stored = await this.documents.put(PREVIEW_KIND, document.scope, document.key, { ...preview, health: 'unsafe', healthDetail: 'not probed: the URL is not on the public internet', checkedAt: new Date().toISOString() } as unknown as Record<string, unknown>);
            return recordView<Preview>(stored);
        }
        try {
            const response = await fetch(preview.url, { method: 'GET', redirect: 'follow', signal: AbortSignal.timeout(5000) });
            status = response.status;
        } catch (caught) {
            error = caught instanceof Error ? caught.message : String(caught);
        }
        const health = previewHealth(status, error);
        const stored = await this.documents.put(PREVIEW_KIND, document.scope, document.key, { ...preview, health: health.health, healthDetail: health.detail, checkedAt: new Date().toISOString() } as unknown as Record<string, unknown>);
        return recordView<Preview>(stored);
    }
}

/** Rollback verification: a validated plan, optionally rehearsed by a job in an existing environment. */
@Injectable()
export class RollbackVerificationService {
    constructor(
        private readonly documents: DocumentsService,
        private readonly jobs: AgentJobsService,
        private readonly registry: PluginRegistry,
    ) {}

    async list(): Promise<RollbackPlan[]> {
        return (await this.documents.list(ROLLBACK_PLAN_KIND)).map((row) => recordView<RollbackPlan>(row));
    }

    async plan(input: { repository: string; environment?: string; baseRef?: string; fromVersion?: string; toVersion?: string }, actor: string): Promise<RollbackPlan> {
        const environment = input.environment?.trim() || null;
        const steps = rollbackSteps({ repository: input.repository, environment, fromVersion: input.fromVersion, toVersion: input.toVersion });
        let jobId: string | null = null;
        if (environment) {
            const platform = await codeHostId(this.registry);
            const { job } = await this.jobs.createJob({
                repositoryFullName: input.repository,
                sourcePlugin: platform,
                sourceScope: input.repository,
                codePlugin: platform,
                issueNumber: 0,
                issueTitle: `Rollback rehearsal in ${environment}: ${input.repository}`,
                baseRef: input.baseRef ?? null,
                prompt: [
                    `Rehearse a rollback of ${input.repository} in the existing ${environment} environment. This is a rehearsal, not a production incident: never touch production.`,
                    ...steps.map((step) => `${step.order}. ${step.name}: ${step.detail} Assertion: ${step.assertion}`),
                    'Report each step with pass, fail or skipped and the evidence you observed. If a step cannot run because the infrastructure does not exist, say so instead of inventing a result.',
                ].join('\n'),
                trigger: 'manual',
                triggerActor: actor,
                role: 'issue_solver',
                targetType: 'task',
                target: { type: 'rollback_rehearsal', environment, fromVersion: input.fromVersion ?? null, toVersion: input.toVersion ?? null },
                idempotencyKey: `rollback:${input.repository}:${environment}:${randomUUID()}`,
            });
            jobId = job.id;
        }
        const plan: RollbackPlan = {
            id: '',
            repository: input.repository,
            environment,
            baseRef: input.baseRef ?? null,
            fromVersion: input.fromVersion ?? null,
            toVersion: input.toVersion ?? null,
            jobId,
            steps: steps as unknown as RollbackPlan['steps'],
            verdict: 'pending',
            assertions: [],
            createdAt: new Date().toISOString(),
        };
        const stored = await this.documents.put(ROLLBACK_PLAN_KIND, input.repository, `plan:${randomUUID()}`, plan as unknown as Record<string, unknown>);
        return recordView<RollbackPlan>(stored);
    }

    async report(id: string, assertions: RollbackPlan['assertions']): Promise<RollbackPlan> {
        const document = await findById(this.documents, ROLLBACK_PLAN_KIND, id);
        if (!document) throw new NotFoundException('No rollback plan with that id');
        const plan = viewOf<RollbackPlan>(document);
        const stored = await this.documents.put(ROLLBACK_PLAN_KIND, document.scope, document.key, { ...plan, assertions, verdict: rollbackVerdict(assertions) } as unknown as Record<string, unknown>);
        return recordView<RollbackPlan>(stored);
    }
}

/** One changeset across several repositories: one job proposes, each repository publishes, partial failures stay visible. */
@Injectable()
export class ChangesetsService {
    constructor(
        private readonly documents: DocumentsService,
        private readonly jobs: AgentJobsService,
        private readonly registry: PluginRegistry,
    ) {}

    private view(state: { title: string; jobId: string | null; repositories: Array<{ repository: string; dependsOn: string[]; status: Exclude<RepoPublication, 'blocked'>; pullRequestUrl: string | null; error: string | null }> }): Changeset {
        const publication = changesetPublication(state.repositories);
        return {
            id: '',
            title: state.title,
            jobId: state.jobId,
            state: changesetState(publication),
            repositories: state.repositories.map((repository, index) => ({
                repository: repository.repository,
                dependsOn: repository.dependsOn,
                order: index + 1,
                status: publication[index] as Changeset['repositories'][number]['status'],
                pullRequestUrl: repository.pullRequestUrl,
                error: repository.error,
            })),
            createdAt: '',
        };
    }

    async list(): Promise<Changeset[]> {
        return (await this.documents.list(CHANGESET_KIND)).map((row) => recordView<Changeset>(row));
    }

    async propose(input: z.infer<typeof changesetProposeInput>, actor: string): Promise<Changeset> {
        let ordered;
        try {
            ordered = changesetOrder(input.repositories);
        } catch (error) {
            throw new BadRequestException(error instanceof Error ? error.message : String(error));
        }
        const platform = await codeHostId(this.registry);
        const { job } = await this.jobs.createJob({
            repositoryFullName: ordered[0].repository,
            sourcePlugin: platform,
            sourceScope: ordered[0].repository,
            codePlugin: platform,
            issueNumber: 0,
            issueTitle: `Changeset: ${input.title}`,
            baseRef: ordered[0].baseRef ?? null,
            prompt: changesetPrompt({ title: input.title, summary: input.summary, repositories: ordered }),
            trigger: 'manual',
            triggerActor: actor,
            role: 'issue_solver',
            targetType: 'task',
            target: { type: 'changeset', title: input.title, repositories: ordered.map((entry) => ({ repository: entry.repository, dependsOn: entry.dependsOn, baseRef: entry.baseRef ?? null })) },
            idempotencyKey: `changeset:${randomUUID()}`,
        });
        const state = {
            title: input.title,
            jobId: job.id,
            summary: input.summary,
            createdAt: new Date().toISOString(),
            repositories: ordered.map((entry) => ({ repository: entry.repository, dependsOn: entry.dependsOn, instruction: entry.instruction, baseRef: entry.baseRef ?? null, status: 'pending' as const, pullRequestUrl: null, error: null })),
        };
        const stored = await this.documents.put(CHANGESET_KIND, ordered[0].repository, `changeset:${randomUUID()}`, state as unknown as Record<string, unknown>);
        return { ...this.view(state), id: stored.key, createdAt: state.createdAt };
    }

    async publish(input: { id: string; repository: string; status: 'published' | 'failed' | 'skipped'; pullRequestUrl?: string; error?: string }): Promise<Changeset> {
        const document = await findById(this.documents, CHANGESET_KIND, input.id);
        if (!document) throw new NotFoundException('No changeset with that id');
        const state = viewOf<{ title: string; jobId: string | null; summary: string; repositories: Array<{ repository: string; dependsOn: string[]; instruction: string; baseRef: string | null; status: Exclude<RepoPublication, 'blocked'>; pullRequestUrl: string | null; error: string | null }> }>(document);
        const index = state.repositories.findIndex((entry) => entry.repository.toLowerCase() === input.repository.toLowerCase());
        if (index === -1) throw new BadRequestException(`${input.repository} is not part of this changeset`);
        const publication = changesetPublication(state.repositories);
        if (publication[index] === 'blocked') throw new BadRequestException(`${input.repository} is blocked: one of its dependencies failed, so it cannot publish`);
        const repositories = state.repositories.map((entry, at) => (at === index ? { ...entry, status: input.status, pullRequestUrl: input.pullRequestUrl ?? entry.pullRequestUrl, error: input.error ?? null } : entry));
        await this.documents.put(CHANGESET_KIND, document.scope, document.key, { ...state, repositories } as unknown as Record<string, unknown>);
        return { ...this.view({ ...state, repositories }), id: document.key, createdAt: (state as { createdAt?: string }).createdAt ?? document.createdAt };
    }
}
