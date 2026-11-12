import { overlapsBetween } from './overlap';
import { jaccard, tokenize } from './similarity';

/**
 * What the global orchestrator decides, as a pure function of what is running right now.
 *
 * It watches every active job and looks for the two situations that waste work: two agents about to change the same files,
 * and two agents working on what is really the same problem. What it may DO about it depends on the mode:
 *
 *   off      nothing is watched.
 *   advise   it tells the agents involved (a message they see on their next run or when they ask for context) and logs it.
 *   act      advise, plus: a queued job that would collide is held until the other finishes, and a running job that has
 *            already changed the same files is stopped and queued again after the other one (once per job).
 *
 * Sub-agents of the same parent coordinate by design and are never flagged against each other.
 */
export const ORCHESTRATOR_MODES = ['off', 'advise', 'act'] as const;
export type OrchestratorMode = (typeof ORCHESTRATOR_MODES)[number];
export const isOrchestratorMode = (value: unknown): value is OrchestratorMode => typeof value === 'string' && (ORCHESTRATOR_MODES as readonly string[]).includes(value);

export interface ActiveJob {
    id: string;
    state: string;
    codePlugin: string;
    repository: string;
    /** `<platform>:<scope>`. */
    project: string;
    ref: string;
    title: string;
    /** Ticket text used to recognise the same problem written twice. */
    text: string;
    parentJobId: string | null;
    createdAt: number;
    startedAt: number | null;
    /** Files in the main checkout it has really changed so far. */
    touched: readonly string[];
    /** Files it said it is about to change. */
    claimed: readonly string[];
    /** Times the orchestrator already stopped it. */
    interventions: number;
}

export type ActionKind = 'note' | 'hold' | 'interrupt';

export interface Action {
    kind: ActionKind;
    reason: 'overlap' | 'duplicate';
    /** The job the action is about. */
    jobId: string;
    /** The other side. */
    otherJobId: string;
    message: string;
    paths?: string[];
}

export const DUPLICATE_THRESHOLD = 0.55;
const RUNNING = new Set(['RUNNING', 'STARTING', 'PROVISIONING', 'SCHEDULING']);
const isRunning = (job: ActiveJob) => RUNNING.has(job.state);

/** The one that came later is the one that should give way. */
const later = (a: ActiveJob, b: ActiveJob): [first: ActiveJob, second: ActiveJob] => {
    const timeA = a.startedAt ?? a.createdAt;
    const timeB = b.startedAt ?? b.createdAt;
    return timeA < timeB || (timeA === timeB && a.id < b.id) ? [a, b] : [b, a];
};

const list = (paths: readonly string[]) => paths.slice(0, 4).join(', ') + (paths.length > 4 ? ` and ${paths.length - 4} more` : '');

export function plan(jobs: readonly ActiveJob[], mode: OrchestratorMode): Action[] {
    if (mode === 'off') return [];
    const actions: Action[] = [];
    const sameFamily = (a: ActiveJob, b: ActiveJob) => a.parentJobId === b.id || b.parentJobId === a.id || (a.parentJobId !== null && a.parentJobId === b.parentJobId);

    for (let i = 0; i < jobs.length; i += 1) {
        for (let j = i + 1; j < jobs.length; j += 1) {
            const a = jobs[i];
            const b = jobs[j];
            if (a.codePlugin !== b.codePlugin || a.repository.toLowerCase() !== b.repository.toLowerCase() || sameFamily(a, b)) continue;
            const [first, second] = later(a, b);

            // Two agents after the same files. At least one must be running: two queued jobs have not started colliding yet.
            const shared = overlapsBetween([...first.touched, ...first.claimed], [...second.touched, ...second.claimed]);
            if ((isRunning(first) || isRunning(second)) && shared.length) {
                actions.push({
                    kind: 'note',
                    reason: 'overlap',
                    jobId: second.id,
                    otherJobId: first.id,
                    paths: shared,
                    message: `${first.ref} (${first.title}) is already working on ${list(shared)}. Avoid editing those files, or keep your change there minimal and say so in your summary; the two changes will have to merge.`,
                });
                actions.push({
                    kind: 'note',
                    reason: 'overlap',
                    jobId: first.id,
                    otherJobId: second.id,
                    paths: shared,
                    message: `${second.ref} (${second.title}) also wants ${list(shared)}. Expect a merge; keep your change there focused.`,
                });
                if (mode === 'act') {
                    if (!isRunning(second)) {
                        actions.push({ kind: 'hold', reason: 'overlap', jobId: second.id, otherJobId: first.id, paths: shared, message: `Held until ${first.ref} finishes: both change ${list(shared)}.` });
                    } else if (second.interventions === 0 && overlapsBetween(second.touched, [...first.touched, ...first.claimed]).length) {
                        // It has really edited files the other is working on: its work would conflict, so it starts over after.
                        actions.push({ kind: 'interrupt', reason: 'overlap', jobId: second.id, otherJobId: first.id, paths: shared, message: `Stopped and queued again after ${first.ref}: both changed ${list(shared)}, and the later change would have conflicted.` });
                    }
                }
                continue;
            }

            // The same problem written twice, as two tickets in the same repository.
            if (a.ref !== b.ref && jaccard(tokenize(a.text), tokenize(b.text)) >= DUPLICATE_THRESHOLD) {
                actions.push({ kind: 'note', reason: 'duplicate', jobId: second.id, otherJobId: first.id, message: `${first.ref} (${first.title}) looks like the same problem as yours and is already being worked on. Check it before you duplicate the work, and link the two in your summary.` });
                actions.push({ kind: 'note', reason: 'duplicate', jobId: first.id, otherJobId: second.id, message: `${second.ref} (${second.title}) looks like the same problem and was started after you. Carry on.` });
                if (mode === 'act' && !isRunning(second)) {
                    actions.push({ kind: 'hold', reason: 'duplicate', jobId: second.id, otherJobId: first.id, message: `Held until ${first.ref} finishes: it looks like the same problem.` });
                }
            }
        }
    }
    return actions;
}
