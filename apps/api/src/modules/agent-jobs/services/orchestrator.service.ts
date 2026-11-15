import { Injectable, Logger } from '@nestjs/common';
import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { EnvService } from '@/config/env/env.module';
import { sanitizeError } from '@/core/agent-runtime/utils/redaction';
import { AgentCoordinationRepository } from '../repositories/agent-coordination.repository';
import { AgentJobsRepository } from '../repositories/agent-jobs.repository';
import { ActivityService } from './activity.service';
import { AgentJobsService } from './agent-jobs.service';
import { AgentJobEventsService } from './agent-job-events.service';
import { isOrchestratorMode, plan, type Action, type ActiveJob, type OrchestratorMode } from '../utils/orchestration';

/** How long a held job waits before the orchestrator looks again; a collision that persists extends it. */
const HOLD_MS = 3 * 60_000;
/** The same observation is not repeated (message, log) for this long. */
const REPEAT_MS = 30 * 60_000;

/**
 * The global supervisor. Every tick it looks at all active jobs across all projects, finds agents about to change the same
 * files or working on the same problem, and (depending on the mode) tells them, holds the later one, or stops it and queues
 * it again behind the other. It never edits anything and never fails a job; the dashboard shows everything it did.
 */
@Injectable()
export class OrchestratorService implements OnModuleInit, OnModuleDestroy {
    private readonly logger = new Logger(OrchestratorService.name);
    private timer?: ReturnType<typeof setInterval>;
    private ticking = false;
    private readonly seen = new Map<string, number>();

    constructor(
        private readonly env: EnvService,
        private readonly activity: ActivityService,
        private readonly coordination: AgentCoordinationRepository,
        private readonly jobsRepository: AgentJobsRepository,
        private readonly jobs: AgentJobsService,
        private readonly events: AgentJobEventsService,
    ) {}

    onModuleInit(): void {
        if (!this.env.get('AGENT_ENABLED')) return;
        const seconds = Math.max(10, Number.parseInt(process.env.ORCHESTRATOR_INTERVAL_SECONDS ?? '', 10) || 30);
        this.timer = setInterval(() => void this.tick(), seconds * 1000);
        this.timer.unref?.();
        this.logger.log(`Orchestrator started (every ${seconds}s, mode ${process.env.ORCHESTRATOR_MODE ?? 'advise'} unless changed in the dashboard)`);
    }

    onModuleDestroy(): void {
        if (this.timer) clearInterval(this.timer);
    }

    /** The mode a person picked in the dashboard, else the environment, else `advise`. */
    async mode(): Promise<OrchestratorMode> {
        const stored = await this.coordination.mode().catch(() => null);
        if (isOrchestratorMode(stored)) return stored;
        return isOrchestratorMode(process.env.ORCHESTRATOR_MODE) ? process.env.ORCHESTRATOR_MODE : 'advise';
    }

    async setMode(mode: OrchestratorMode, actor: string): Promise<void> {
        await this.coordination.setMode(mode, actor);
        await this.coordination.appendLog({ level: 'info', kind: 'mode', message: `Mode set to ${mode} by ${actor}`, jobIds: [], payload: null });
    }

    /** A person speaks to one agent (or to everyone in a project). The agent hears it the next time it asks what is going on. */
    async say(input: { toJobId: string | null; scope: string; body: string; kind: string }, actor: string): Promise<void> {
        await this.coordination.createMessage({ fromJobId: null, toJobId: input.toJobId, scope: input.scope, kind: input.kind, body: input.body.slice(0, 1000), source: 'user' });
        await this.coordination.appendLog({ level: 'info', kind: 'note', message: `${actor} wrote: ${input.body.slice(0, 160)}`, jobIds: input.toJobId ? [input.toJobId] : [], payload: null });
        // A message aimed at one job is also an event on its session: the dashboard shows it live, not only after a restart.
        if (input.toJobId) {
            await this.events.record(input.toJobId, 'job.message_received', {
                level: input.kind === 'warning' ? 'warn' : 'info',
                message: `${actor} wrote: ${input.body.slice(0, 500)}`,
                payload: { actor, kind: input.kind, body: input.body.slice(0, 1000) },
            });
        }
    }

    async tick(): Promise<void> {
        if (this.ticking) return;
        this.ticking = true;
        try {
            const mode = await this.mode();
            if (mode === 'off') return;
            const snapshot = await this.activity.snapshot();
            if (snapshot.length < 2) return;
            await this.apply(plan(snapshot, mode), snapshot);
            this.forget();
        } catch (error) {
            this.logger.warn(`Orchestrator tick failed: ${sanitizeError(error)}`);
        } finally {
            this.ticking = false;
        }
    }

    private fresh(key: string): boolean {
        const at = this.seen.get(key);
        if (at && Date.now() - at < REPEAT_MS) return false;
        this.seen.set(key, Date.now());
        return true;
    }

    private forget(): void {
        const cutoff = Date.now() - REPEAT_MS;
        for (const [key, at] of this.seen) if (at < cutoff) this.seen.delete(key);
    }

    private async apply(actions: readonly Action[], snapshot: readonly ActiveJob[]): Promise<void> {
        const projectOf = (id: string) => snapshot.find((job) => job.id === id)?.project ?? '';
        // Holds and interruptions go first: a job that is held or stopped does not need a note about the same collision.
        const acted = new Set<string>();
        for (const action of actions.filter((entry) => entry.kind !== 'note')) {
            try {
                if (action.kind === 'hold') {
                    const job = await this.jobsRepository.findById(action.jobId);
                    if (!job || job.state !== 'QUEUED') continue;
                    const already = job.nextAttemptAt && job.nextAttemptAt.getTime() > Date.now();
                    await this.jobsRepository.patch(job.id, { nextAttemptAt: new Date(Date.now() + HOLD_MS) });
                    acted.add(action.jobId);
                    if (!already) await this.report('hold', action, projectOf(action.jobId), 'action');
                } else if (action.kind === 'interrupt' && this.fresh(`interrupt:${action.jobId}`)) {
                    const job = await this.jobsRepository.findById(action.jobId);
                    if (!job || !['RUNNING', 'STARTING'].includes(job.state)) continue;
                    const note = `The platform stopped your previous run because it and another agent changed the same files (${(action.paths ?? []).join(', ')}). ${action.message} Start from the current state of the repository; if the other agent's change already covers part of this, do not redo it.`;
                    await this.jobs.cancel(job.id, 'the orchestrator stopped it: another agent is changing the same files', 'orchestrator');
                    const retried = await this.jobs.retry(job.id, 'orchestrator', { note });
                    // The new run waits for the other one, like any held job.
                    await this.jobsRepository.patch(retried.job.id, { nextAttemptAt: new Date(Date.now() + HOLD_MS) });
                    acted.add(action.jobId);
                    await this.report('interrupt', action, projectOf(action.jobId), 'action');
                }
            } catch (error) {
                this.logger.warn(`Orchestrator action ${action.kind} on ${action.jobId} failed: ${sanitizeError(error)}`);
            }
        }
        for (const action of actions.filter((entry) => entry.kind === 'note')) {
            if (acted.has(action.jobId) || !this.fresh(`note:${action.reason}:${action.jobId}:${action.otherJobId}`)) continue;
            try {
                await this.coordination.createMessage({ fromJobId: null, toJobId: action.jobId, scope: projectOf(action.jobId), kind: 'warning', body: action.message, source: 'orchestrator' });
                await this.report(action.reason, action, projectOf(action.jobId), 'warn');
            } catch (error) {
                this.logger.warn(`Orchestrator note to ${action.jobId} failed: ${sanitizeError(error)}`);
            }
        }
    }

    private async report(kind: string, action: Action, _project: string, level: 'info' | 'warn' | 'action'): Promise<void> {
        await this.coordination.appendLog({ level, kind, message: action.message, jobIds: [action.jobId, action.otherJobId], payload: action.paths ? { paths: action.paths } : null });
        await this.events.record(action.jobId, 'orchestrator.action', { level: level === 'action' ? 'warn' : 'info', message: `Orchestrator: ${action.message}`, payload: { kind, otherJobId: action.otherJobId, paths: action.paths ?? [] } }).catch(() => undefined);
    }
}
