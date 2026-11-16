import { ACTIVE_STATES } from '@/modules/agent-jobs/interfaces/agent-job-state';
import { jaccard, tokenize } from '@/modules/agent-jobs/utils/similarity';

/**
 * Pure decisions behind the contextual action registry: what a project's health means, what a knowledge refresh turns
 * into, and when a monthly onboarding schedule already exists.
 */

export const MONTHLY_CRON = '0 9 1 * *';
export const REFRESH_SECTION = '## What changed';

export interface JobLike {
    id: string;
    state: string;
    title?: string | null;
    createdAt: Date | string;
    finishedAt?: Date | string | null;
}

const at = (value: Date | string | null | undefined): number => {
    if (!value) return 0;
    const time = value instanceof Date ? value.getTime() : Date.parse(value);
    return Number.isFinite(time) ? time : 0;
};

const isTerminalJob = (state: string): boolean => ['SUCCEEDED', 'FAILED', 'CANCELLED', 'TIMED_OUT'].includes(state);
const isLive = (state: string): boolean => state === 'QUEUED' || (ACTIVE_STATES as readonly string[]).includes(state);

/** The health numbers of a project's recent jobs. Unfinished and cancelled runs never pad the success rate. */
export function summariseJobs(jobs: readonly JobLike[], now = new Date()): { lastJob: JobLike | null; successRate30d: number | null; jobs30d: number; activeJobs: number } {
    const latest = [...jobs].sort((a, b) => at(b.createdAt) - at(a.createdAt))[0] ?? null;
    const since = now.getTime() - 30 * 24 * 3_600_000;
    let succeeded = 0;
    let failed = 0;
    for (const job of jobs) {
        if (!isTerminalJob(job.state) || at(job.createdAt) < since) continue;
        if (job.state === 'SUCCEEDED') succeeded += 1;
        if (job.state === 'FAILED' || job.state === 'TIMED_OUT') failed += 1;
    }
    const decided = succeeded + failed;
    return {
        lastJob: latest,
        successRate30d: decided ? succeeded / decided : null,
        jobs30d: decided,
        activeJobs: jobs.filter((job) => isLive(job.state)).length,
    };
}

export interface RefreshMemory {
    id: string;
    title: string;
    body: string;
    author?: string | null;
    pinned?: boolean | null;
    updatedAt?: Date | string | null;
}

const similarMemory = (a: RefreshMemory, b: RefreshMemory): boolean => jaccard(tokenize(`${a.title} ${a.body}`), tokenize(`${b.title} ${b.body}`)) >= 0.8;
const removable = (row: RefreshMemory): boolean => !row.pinned && (row.author === 'agent' || row.author == null);

/**
 * Repository memories that say nearly the same thing: keep one (pinned first, then a person's, then the newest) and
 * remove only agent-written duplicates. Pure so the refresh can report exactly what it will delete.
 */
export function dedupeMemories<T extends RefreshMemory>(rows: readonly T[]): { kept: T[]; removeIds: string[] } {
    const sorted = [...rows].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || Number(removable(a)) - Number(removable(b)) || at(b.updatedAt) - at(a.updatedAt));
    const kept: T[] = [];
    const removeIds: string[] = [];
    for (const row of sorted) {
        if (kept.some((entry) => similarMemory(entry, row))) {
            if (removable(row)) removeIds.push(row.id);
            else kept.push(row);
            continue;
        }
        kept.push(row);
    }
    return { kept, removeIds };
}

const bareRepository = (value: string): string => {
    const trimmed = value.trim();
    const colon = trimmed.indexOf(':');
    return colon > 0 ? trimmed.slice(colon + 1) : trimmed;
};

/** A pull request from `12`, `#12`, `owner/name#12` or a pull/merge link, restricted to this repository. */
export function pullRequestNumber(value: string | null | undefined, repository: string): { number: number } | { error: string } {
    const text = value?.trim() ?? '';
    if (!text) return { error: 'Give a pull request (for example owner/name#12) in variables.pullRequest' };
    const ref = /^(?:([^#\s]+)#)?#?(\d+)$/.exec(text);
    if (ref) {
        if (ref[1] && bareRepository(ref[1]).toLowerCase() !== bareRepository(repository).toLowerCase()) return { error: `${ref[1]} is outside this project's repository (${repository})` };
        return { number: Number(ref[2]) };
    }
    let url: URL;
    try {
        url = new URL(text);
    } catch {
        return { error: 'variables.pullRequest must be a number, owner/name#12, or a pull request link' };
    }
    const match = /\/([^/]+)\/([^/]+)\/(?:pull|pulls|merge_requests)\/(\d+)(?:\/|$)/.exec(url.pathname);
    if (!match) return { error: 'variables.pullRequest must be a pull request link' };
    if (`${match[1]}/${match[2]}`.toLowerCase() !== bareRepository(repository).toLowerCase()) return { error: `${match[1]}/${match[2]} is outside this project's repository (${repository})` };
    return { number: Number(match[3]) };
}

export function profileTitle(repository: string): string {
    return `Repository profile: ${repository}`.slice(0, 120);
}

export interface RefreshPlan {
    title: string;
    mode: 'create' | 'append';
    /** Agent-written duplicate memories the refresh may delete (never a person's or a pinned one). */
    removeIds: string[];
    /** Instructions appended to the onboarding playbook: compare, append one section, do not duplicate memories. */
    addendum: string;
}

/** How a refresh differs from a first onboarding: compare with the existing page and never save a known memory twice. */
export function planRefresh(input: { repository: string; page: { title: string; body: string } | null; memories: readonly RefreshMemory[] }): RefreshPlan {
    const title = profileTitle(input.repository);
    const { kept, removeIds } = dedupeMemories(input.memories);
    const known = kept.slice(0, 8).map((memory) => `- ${memory.title}`);
    const previous = input.page
        ? `A profile page already exists ("${input.page.title}", ${input.page.body.length} characters). Read it first with knowledge_list and knowledge_read; do not create a second one.`
        : 'No profile page exists yet: create it once, as the steps above say.';
    const addendum = [
        '',
        'REFRESH, NOT A FIRST ONBOARDING',
        previous,
        input.page
            ? `When you have checked the repository, call knowledge_write with mode "append", page "${title}" and a body that starts with "${REFRESH_SECTION}" (what is new, what changed, what is no longer true, and the evidence for it). Keep it under 4000 characters and leave the rest of the page untouched. If you found nothing new, say so and leave the page as it was.`
            : `Call knowledge_write once with mode "create" and title "${title}", as the steps above say.`,
        'Before calling memory_save, call memory_search for each fact. Do not save a fact that is already remembered; update it only when it changed.',
        known.length ? `These repository memories already exist:\n${known.join('\n')}` : 'No repository memory is stored yet.',
        '',
    ].join('\n');
    return { title, mode: input.page ? 'append' : 'create', removeIds, addendum };
}

/** A monthly onboarding schedule is the same one when it runs the same playbook for the same project and repository. */
export function sameMonthlySchedule(
    row: { playbookId: string | null; scope: string | null; repository: string | null; variables?: Record<string, string> },
    input: { playbookId: string; scope: string; repository: string },
): boolean {
    return row.playbookId === input.playbookId && row.scope === input.scope && row.repository === input.repository && (row.variables?.repository ?? '') === input.repository;
}
