import { randomUUID } from 'crypto';
import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { CiCompletion, HostEvent } from '@agent-platform/plugin-sdk';
import type { DocumentView } from '@agent-platform/api-contracts/modules/documents';
import type {
    Automation,
    AutomationConfig,
    AutomationEvent,
    AutomationInput,
    AutomationRun,
} from '@agent-platform/api-contracts/modules/automations';
import { DocumentsService } from '@/modules/documents/documents.service';
import { ActionsService } from '@/modules/actions/actions.service';
import { PlaybooksService } from '@/modules/playbooks/playbooks.service';
import { slugify } from '@/modules/playbooks/utils/playbook-validate';
import { AgentJobsRepository } from '@/modules/agent-jobs/repositories/agent-jobs.repository';
import { validateCron } from '@/modules/schedules/utils/cron';
import { sanitizeError } from '@/core/agent-runtime/utils/redaction';
import type { AutomationEvents } from './automation-events';
import {
    AUTOMATION_KIND,
    AUTOMATION_LINK,
    AUTOMATION_RUN_KIND,
    AUTOMATION_SCOPE,
    automationProblem,
    automationView,
    ciAutomationEvent,
    issueAutomationEvent,
    jobAutomationEvent,
    matchAutomation,
    normaliseAutomation,
    storedConfig,
    storedRun,
    utcDayStart,
} from './utils/automation-rules';

export interface StoredAutomation {
    document: DocumentView;
    config: AutomationConfig;
}

const describeAction = (config: AutomationConfig): string =>
    config.action.kind === 'playbook' ? `playbook ${config.action.id.slice(0, 8)}` : `action ${config.action.id}`;

/**
 * Automations: match an event to a rule, dedupe by rule + subject revision, enforce a daily cap, then run the rule's
 * action through the same actions and playbooks services people use. Rules are versioned `automation` documents and every
 * decision is an `automation-run` document, so no migration is needed for either.
 */
@Injectable()
export class AutomationsService implements AutomationEvents {
    private readonly logger = new Logger(AutomationsService.name);

    constructor(
        private readonly documents: DocumentsService,
        private readonly actions: ActionsService,
        private readonly playbooks: PlaybooksService,
        private readonly jobs: AgentJobsRepository,
    ) {}

    /** Every readable definition, in most-recently-changed order. */
    async definitions(): Promise<StoredAutomation[]> {
        const rows = await this.documents.list(AUTOMATION_KIND, AUTOMATION_SCOPE);
        return rows.flatMap((document) => {
            const config = storedConfig(document);
            return config ? [{ document, config }] : [];
        });
    }

    private async definition(id: string): Promise<StoredAutomation> {
        const found = (await this.definitions()).find((entry) => entry.document.key === id);
        if (!found) throw new NotFoundException(`No automation “${id}” exists`);
        return found;
    }

    private async check(config: AutomationConfig): Promise<void> {
        const problem = automationProblem(config);
        if (problem) throw new BadRequestException(problem);
        if (config.schedule) {
            const check = validateCron(config.schedule.cron, config.schedule.timezone);
            if (!check.valid) throw new BadRequestException(check.error);
        }
    }

    async list(): Promise<Automation[]> {
        const [definitions, runs] = await Promise.all([this.definitions(), this.runHistory()]);
        return definitions.map(({ document, config }) => automationView(document, config, runs.find((run) => run.automationId === document.key && !run.dryRun) ?? null));
    }

    async get(id: string): Promise<Automation> {
        const { document, config } = await this.definition(id);
        const runs = await this.runHistory();
        return automationView(document, config, runs.find((run) => run.automationId === id && !run.dryRun) ?? null);
    }

    private async freeId(wanted: string): Promise<string> {
        const taken = new Set((await this.definitions()).map((entry) => entry.document.key));
        let base = wanted || slugify('automation');
        if (base.length < 2) base = 'automation';
        if (!taken.has(base)) return base;
        for (let n = 2; ; n += 1) {
            const candidate = `${base.slice(0, 55)}-${n}`;
            if (!taken.has(candidate)) return candidate;
        }
    }

    async create(input: AutomationInput): Promise<Automation> {
        const config = normaliseAutomation(input);
        await this.check(config);
        const id = input.id ? input.id : await this.freeId(slugify(config.name));
        if (input.id && (await this.definitions()).some((entry) => entry.document.key === input.id)) {
            throw new BadRequestException(`There is already an automation called “${input.id}”`);
        }
        const document = await this.documents.put(AUTOMATION_KIND, AUTOMATION_SCOPE, id, config);
        return automationView(document, config, null);
    }

    async update(id: string, patch: Partial<AutomationInput>): Promise<Automation> {
        const current = await this.definition(id);
        const fields: Partial<AutomationInput> = { ...patch };
        delete fields.id;
        const defined = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as Partial<AutomationConfig>;
        const config = normaliseAutomation({ ...current.config, ...defined } as AutomationInput);
        await this.check(config);
        const document = await this.documents.put(AUTOMATION_KIND, AUTOMATION_SCOPE, id, config);
        const runs = await this.runHistory();
        return automationView(document, config, runs.find((run) => run.automationId === id && !run.dryRun) ?? null);
    }

    async remove(id: string): Promise<boolean> {
        return (await this.documents.remove(AUTOMATION_KIND, AUTOMATION_SCOPE, id)) > 0;
    }

    /** Every recorded decision, newest first. */
    async runHistory(): Promise<AutomationRun[]> {
        // ponytail: dedupe and caps read the newest 500 run documents the documents API returns; add a run table when a
        // busy install can exceed that between two evaluations.
        const rows = await this.documents.list(AUTOMATION_RUN_KIND, AUTOMATION_SCOPE);
        return rows
            .flatMap((document) => {
                const run = storedRun(document);
                return run ? [run] : [];
            })
            .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    }

    async runs(automationId?: string, limit = 30): Promise<AutomationRun[]> {
        const all = await this.runHistory();
        return all.filter((run) => !automationId || run.automationId === automationId).slice(0, limit);
    }

    private async record(input: Omit<AutomationRun, 'id' | 'at' | 'links'> & { links?: AutomationRun['links']; at?: string }): Promise<AutomationRun> {
        const at = input.at ?? new Date().toISOString();
        const id = randomUUID();
        const run: AutomationRun = {
            ...input,
            id,
            at,
            links: input.links ?? { job: input.jobId ? `/jobs/${input.jobId}` : null, automation: AUTOMATION_LINK },
        };
        const key = `${input.automationId.slice(0, 45)}-${Date.now().toString(36)}-${id.slice(0, 8)}`;
        await this.documents.put(AUTOMATION_RUN_KIND, AUTOMATION_SCOPE, key, run);
        return run;
    }

    private async dispatch(id: string, config: AutomationConfig, event: AutomationEvent): Promise<string | null> {
        const actor = `automation:${id}`;
        const variables = { ...config.variables, ...config.action.variables };
        if (event.subject.repository && !variables.repository) variables.repository = event.subject.repository;
        if (config.action.kind === 'playbook') {
            const result = await this.playbooks.run({ playbookId: config.action.id, variables, actor });
            return result.jobId;
        }
        const result = await this.actions.run(
            {
                action: config.action.id,
                project: event.subject.project ?? undefined,
                repository: event.subject.repository ?? undefined,
                job: event.subject.kind === 'job' ? event.subject.id : undefined,
                variables,
            },
            actor,
        );
        return result.jobId;
    }

    /** One definition against one event: the only path that records a run. */
    private async evaluateOne(
        entry: StoredAutomation,
        event: AutomationEvent,
        now: Date,
        history: AutomationRun[],
        forceDryRun = false,
    ): Promise<AutomationRun> {
        const { document, config } = entry;
        const dryRun = forceDryRun || config.dryRun;
        const base = {
            automationId: document.key,
            trigger: event.trigger,
            subjectId: event.subject.id,
            revision: event.subject.revision,
            dryRun,
        };
        const unmatched = matchAutomation(config, event);
        if (unmatched) {
            return await this.record({ ...base, at: now.toISOString(), status: 'skipped', message: `Skipped: ${unmatched}`, jobId: null });
        }

        // ponytail: dedupe is a read of the recorded runs, so two replicas evaluating the same event at the same instant can
        // both dispatch. Add an atomic claim row (unique on rule + subject + revision) when the API runs multi-replica.
        const prior = history.find(
            (run) =>
                run.automationId === document.key &&
                !run.dryRun &&
                (run.status === 'ran' || run.status === 'failed') &&
                run.subjectId === event.subject.id &&
                run.revision === event.subject.revision,
        );
        const ranToday = history.filter(
            (run) => run.automationId === document.key && !run.dryRun && run.status === 'ran' && Date.parse(run.at) >= utcDayStart(now).getTime(),
        ).length;
        const capped = ranToday >= config.caps.perDay;

        if (dryRun) {
            if (prior) return await this.record({ ...base, at: now.toISOString(), status: 'skipped', message: `Dry run: would skip, this revision was already handled${prior.jobId ? ` as job ${prior.jobId}` : ''}`, jobId: null });
            if (capped) return await this.record({ ...base, at: now.toISOString(), status: 'skipped', message: `Dry run: would skip, the daily cap of ${config.caps.perDay} is reached`, jobId: null });
            return await this.record({ ...base, at: now.toISOString(), status: 'matched', message: `Dry run: would run ${describeAction(config)}`, jobId: null });
        }
        if (prior) return await this.record({ ...base, at: now.toISOString(), status: 'skipped', message: `Skipped: this revision was already handled${prior.jobId ? ` as job ${prior.jobId}` : ''}`, jobId: null });
        if (capped) return await this.record({ ...base, at: now.toISOString(), status: 'skipped', message: `Skipped: the daily cap of ${config.caps.perDay} is reached`, jobId: null });

        try {
            const jobId = await this.dispatch(document.key, config, event);
            return await this.record({
                ...base,
                at: now.toISOString(),
                status: 'ran',
                message: `Ran ${describeAction(config)}${jobId ? ` as job ${jobId}` : ''}`,
                jobId,
            });
        } catch (error) {
            const message = sanitizeError(error);
            this.logger.warn(`Automation ${document.key} failed: ${message}`);
            return await this.record({ ...base, at: now.toISOString(), status: 'failed', message: `Failed: ${message}`, jobId: null });
        }
    }

    /** Evaluates every enabled rule for one event. Records skipped rules too, so the reason is visible. */
    async evaluate(event: AutomationEvent, now = new Date()): Promise<AutomationRun[]> {
        const [definitions, history] = await Promise.all([this.definitions(), this.runHistory()]);
        const runs: AutomationRun[] = [];
        for (const entry of definitions) {
            if (!entry.config.enabled || entry.config.trigger !== event.trigger) continue;
            runs.push(await this.evaluateOne(entry, event, now, history));
        }
        return runs;
    }

    /** Never throws: a webhook or a background tick must not fail because an automation did. */
    async ingest(event: AutomationEvent, now = new Date()): Promise<AutomationRun[]> {
        try {
            return await this.evaluate(event, now);
        } catch (error) {
            this.logger.warn(`Could not evaluate ${event.trigger} for automations: ${sanitizeError(error)}`);
            return [];
        }
    }

    async handleCiCompleted(ci: CiCompletion, source: string): Promise<void> {
        await this.ingest(ciAutomationEvent(ci, source));
    }

    async handleIssueEvent(event: Extract<HostEvent, { type: 'work' }>, source: string): Promise<void> {
        const automationEvent = issueAutomationEvent(event, source);
        if (automationEvent) await this.ingest(automationEvent);
    }

    /** The most recent real event a dry run can use when the caller sends none. */
    private async sampleEvent(id: string, config: AutomationConfig, now: Date): Promise<AutomationEvent | null> {
        if (config.trigger === 'schedule') {
            return {
                trigger: 'schedule',
                subject: {
                    kind: 'schedule',
                    id: `${id}:schedule`,
                    revision: `dry:${now.toISOString()}`,
                    project: config.filters.project,
                    repository: config.filters.repository,
                    role: null,
                    labels: [],
                    conclusion: null,
                    url: null,
                    title: config.name,
                },
            };
        }
        const state = config.trigger === 'job.succeeded' ? 'SUCCEEDED' : config.trigger === 'job.failed' ? 'FAILED' : null;
        if (!state) return null;
        const { jobs } = await this.jobs.list({ state, sortBy: 'finishedAt', sortOrder: 'desc', limit: 1 });
        const job = jobs[0];
        return job ? jobAutomationEvent(job) : null;
    }

    /** Evaluates one rule with its action suppressed, even when the rule itself is not in dry-run mode. */
    async dryRun(id: string, event?: AutomationEvent, now = new Date()): Promise<{ run: AutomationRun | null; message: string }> {
        const entry = await this.definition(id);
        const sample = event ?? (await this.sampleEvent(id, entry.config, now));
        if (!sample) return { run: null, message: 'No recent event of this trigger to test against. Send an “event” in the request body.' };
        if (sample.trigger !== entry.config.trigger) {
            return { run: null, message: `That is a ${sample.trigger} event; this automation listens for ${entry.config.trigger}.` };
        }
        const history = await this.runHistory();
        const run = await this.evaluateOne(entry, sample, now, history, true);
        return { run, message: run.message };
    }
}
