import type { AssistantCard } from '@agent-platform/api-contracts';
import type { ChecksReport, CommitSummary, PullRequestDetail, PullRequestSummary, ReleaseSummary } from '@/modules/insights/insights.types';
import { normalizeTarget, safeFacts, safeUrl, targetLabel, type EnvironmentLike, type JobLike, type ProjectCandidate } from './assistant-helpers';

/**
 * Pure builders for what the dashboard draws: a card per tool answer, a plain sentence per tool call, and the arguments of the
 * call trimmed so nothing secret is stored. Nothing here reads a database or the network.
 */

export type JobIntent = 'review' | 'test' | 'investigate' | 'lookup';

const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
const str = (value: unknown, max = 300): string | undefined => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined);

// ------------------------------------------------------------------- args

const SECRET_ARG_KEY = /token|secret|password|key/i;
const MAX_ARG_STRING = 120;

function trimValue(value: unknown, depth: number): unknown {
    if (typeof value === 'string') {
        const clean = /^https?:\/\//i.test(value) ? (safeUrl(value) ?? value) : value;
        return cut(clean, MAX_ARG_STRING);
    }
    if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
    if (Array.isArray(value)) return depth >= 2 ? `[${value.length} items]` : value.slice(0, 5).map((item) => trimValue(item, depth + 1));
    if (value && typeof value === 'object') return depth >= 2 ? '[object]' : trimArgs(value as Record<string, unknown>, depth + 1);
    return undefined;
}

/** The arguments of a call as the thread shows them: short strings, no key that looks like a secret, URLs without credentials. */
export function trimArgs(args: Record<string, unknown>, depth = 0): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(args)) {
        if (SECRET_ARG_KEY.test(key)) continue;
        const trimmed = trimValue(value, depth);
        if (trimmed !== undefined) out[key] = trimmed;
    }
    return out;
}

// ----------------------------------------------------------------- labels

const repoPhrase = (args: Record<string, unknown>): string => str(args.repository, 80) ?? 'the repository';

/** A target the model sent, as a short phrase ("pull request #103"); the model's own words when it cannot be read. */
function targetPhrase(raw: unknown): string {
    const target = normalizeTarget(raw);
    return target.ok ? targetLabel(target.target) : 'the repository';
}

/**
 * One plain sentence for a tool call. `running` is the present tense shown with the spinner, `done` the past tense kept in the
 * thread. Never includes anything but what the person already typed.
 */
export function toolLabel(name: string, args: Record<string, unknown>, phase: 'running' | 'done' = 'done'): string {
    const done = phase === 'done';
    const q = str(args.query, 80);
    switch (name) {
        case 'find_projects': return q ? `${done ? 'Looked up' : 'Looking up'} projects matching “${q}”` : done ? 'Listed projects' : 'Listing projects';
        case 'list_environments': {
            const project = str(args.project, 80);
            return project ? `${done ? 'Listed' : 'Listing'} environments of ${project}` : done ? 'Listed environments' : 'Listing environments';
        }
        case 'get_environment': return `${done ? 'Read' : 'Reading'} environment ${str(args.name, 60) ?? ''}`.trim();
        case 'start_review': return `${done ? 'Started' : 'Starting'} a review of ${targetPhrase(args.target)}`;
        case 'start_test': {
            const env = str(args.environment, 40);
            return `${done ? 'Started' : 'Starting'} a test${args.target !== undefined ? ` of ${targetPhrase(args.target)}` : ''}${env ? ` on ${env}` : ''}`;
        }
        case 'start_investigation': {
            const what = str(args.instruction, 60);
            return `${done ? 'Started' : 'Starting'} an investigation${what ? ` into “${what}”` : ''}`;
        }
        case 'list_jobs': {
            const state = str(args.state, 30);
            return `${done ? 'Listed' : 'Listing'} ${state ? `${state.toUpperCase()} ` : 'recent '}jobs`;
        }
        case 'get_job': return `${done ? 'Read' : 'Reading'} job ${(str(args.id, 80) ?? '').slice(0, 8)}`.trim();
        case 'message_job': return `${done ? 'Sent' : 'Sending'} a message to job ${(str(args.id, 80) ?? '').slice(0, 8)}`.trim();
        case 'search_knowledge': return `${done ? 'Searched' : 'Searching'} the knowledge base for “${q ?? ''}”`;
        case 'save_environment': return `${done ? 'Saved' : 'Saving'} environment ${str(args.name, 60) ?? ''}`.trim();
        case 'remember': return `${done ? 'Saved' : 'Saving'} a note${str(args.title, 60) ? ` “${str(args.title, 60)}”` : ''} in the shared memory`;
        case 'list_pull_requests': return `${done ? 'Listed' : 'Listing'} pull requests of ${repoPhrase(args)}`;
        case 'get_pull_request': return `${done ? 'Read' : 'Reading'} pull request ${args.number ? `#${String(args.number)} ` : ''}of ${repoPhrase(args)}`.replace(/\s+/g, ' ');
        case 'list_commits': return `${done ? 'Listed' : 'Listing'} commits of ${repoPhrase(args)}`;
        case 'list_releases': return `${done ? 'Listed' : 'Listing'} releases of ${repoPhrase(args)}`;
        case 'list_branches': return `${done ? 'Listed' : 'Listing'} branches of ${repoPhrase(args)}`;
        case 'get_checks': return `${done ? 'Read' : 'Reading'} the checks of ${str(args.ref, 40) ?? 'a commit'} in ${repoPhrase(args)}`;
        case 'get_job_log': return `${done ? 'Read' : 'Reading'} the log of job ${(str(args.id, 80) ?? '').slice(0, 8)}`.trim();
        case 'cancel_job': return `${done ? 'Cancelled' : 'Cancelling'} job ${(str(args.id, 80) ?? '').slice(0, 8)}`.trim();
        case 'retry_job': return `${done ? 'Retried' : 'Retrying'} job ${(str(args.id, 80) ?? '').slice(0, 8)}`.trim();
        case 'list_inbox': return done ? 'Checked what is waiting' : 'Checking what is waiting';
        case 'platform_stats': return `${done ? 'Read' : 'Reading'} the platform numbers for ${args.period === 'week' ? 'the week' : 'today'}`;
        case 'list_test_runs': return `${done ? 'Listed' : 'Listing'} test runs${str(args.environment, 40) ? ` on ${str(args.environment, 40)}` : ''}`;
        case 'list_knowledge_sources': return done ? 'Listed knowledge sources' : 'Listing knowledge sources';
        case 'list_playbooks': return q ? `${done ? 'Listed' : 'Listing'} playbooks matching “${q}”` : done ? 'Listed playbooks' : 'Listing playbooks';
        case 'run_playbook': return `${done ? 'Ran' : 'Running'} the playbook ${str(args.slug, 60) ?? ''}`.trim();
        case 'propose_action': return `${done ? 'Proposed' : 'Proposing'}: ${str(args.title, 80) ?? 'an action'}`;
        case 'propose_job': return `${done ? 'Drafted' : 'Drafting'} a job${str(args.title, 80) ? `: ${str(args.title, 80)}` : ''}`;
        default: return `${done ? 'Ran' : 'Running'} ${name}`;
    }
}

// ------------------------------------------------------------------ cards

const SECRET_VALUE = /^(sk|pk|rk|ghp|gho|ghs|github_pat|glpat|xox[abps]|AKIA|eyJ)[-_A-Za-z0-9.]{8,}$|^[A-Fa-f0-9]{32,}$|^Bearer\s/;

/** Facts for a card: keys that look secret and values that look like keys are masked. */
export function cardFacts(facts: Record<string, string> | null | undefined): Array<{ key: string; value: string }> {
    return Object.entries(safeFacts(facts)).map(([key, value]) => ({ key, value: SECRET_VALUE.test(value.trim()) ? '[hidden]' : value }));
}

export function projectsCard(query: string | undefined, found: ProjectCandidate[]): AssistantCard {
    return {
        type: 'projects',
        query: query ?? '',
        // The same string is never repeated: the label is the name, scope and repository only show when they say something else.
        items: found.map((p) => {
            const scope = p.scope && p.id !== p.label ? p.id : null;
            const repository = p.repository && p.id !== p.label && p.id !== scope ? p.id : null;
            return { label: p.label, scope, platform: p.platform, repository, note: p.scope && p.repository ? 'Work project and code repository' : p.scope ? 'Work project' : 'Code repository' };
        }),
    };
}

export function environmentsCard(rows: EnvironmentLike[]): AssistantCard {
    return {
        type: 'environments',
        items: rows.map((env) => {
            const urls: Array<{ label: string; url: string }> = [];
            const base = safeUrl(env.baseUrl);
            if (base) urls.push({ label: 'Base', url: base });
            const api = safeUrl(env.apiUrl ?? null);
            if (api) urls.push({ label: 'API', url: api });
            for (const endpoint of (env.endpoints ?? []).slice(0, 10)) {
                const url = safeUrl(endpoint.url);
                if (url) urls.push({ label: endpoint.name, url });
            }
            return {
                name: env.name,
                kind: env.kind,
                status: env.status,
                protected: env.protected ?? env.kind === 'production',
                urls,
                facts: cardFacts(env.facts),
                lastResult: env.lastResult ?? 'unknown',
            };
        }),
    };
}

export function jobCardOf(job: JobLike): { id: string; title: string; state: string; role: string; href: string; summary: string | null; repository: string | null } {
    return {
        id: job.id,
        title: job.issueTitle ?? `${job.repositoryFullName}#${job.issueNumber ?? ''}`,
        state: job.state,
        role: job.role ?? 'agent',
        href: `/jobs/${job.id}`,
        summary: null,
        repository: job.repositoryFullName || null,
    };
}

export function jobCard(job: JobLike, intent: JobIntent, withSummary = false): AssistantCard {
    const card = jobCardOf(job);
    if (withSummary) card.summary = (job.resultSummary ?? '').trim().slice(0, 400) || null;
    return { type: 'job', job: card, intent };
}

export const jobsCard = (jobs: JobLike[]): AssistantCard => ({ type: 'jobs', items: jobs.map(jobCardOf) });

export function knowledgeCard(query: string, hits: Array<{ title: string; sourceName: string; url?: string | null; snippet: string }>): AssistantCard {
    return { type: 'knowledge', query, hits: hits.map((hit) => ({ title: hit.title, source: hit.sourceName, url: hit.url ?? null, snippet: cut(hit.snippet.replace(/\s+/g, ' ').trim(), 220) })) };
}

export const savedCard = (what: 'environment' | 'memory' | 'message', title: string, detail: string): AssistantCard => ({ type: 'saved', what, title, detail });
export const refusedCard = (reason: string): AssistantCard => ({ type: 'refused', reason });

// ------------------------------------------------------------ insight cards

const prItem = (pr: PullRequestSummary) => ({ number: pr.number, title: cut(pr.title, 200), author: pr.author, state: pr.state, draft: pr.draft, updatedAt: pr.updatedAt, url: safeUrl(pr.url) ?? '', headRef: pr.headRef, baseRef: pr.baseRef, checks: pr.checks, labels: pr.labels.slice(0, 8) });

export const pullRequestsCard = (repository: string, state: string, items: PullRequestSummary[]): AssistantCard => ({ type: 'pull_requests', repository, state, items: items.map(prItem) });

export const pullRequestCard = (repository: string, pr: PullRequestDetail): AssistantCard => ({
    type: 'pull_request',
    repository,
    item: prItem(pr),
    body: cut(pr.body ?? '', 1500),
    additions: pr.additions,
    deletions: pr.deletions,
    changedFiles: pr.changedFiles,
    mergeable: pr.mergeable,
    reviewers: pr.reviewers.slice(0, 10),
});

export const commitsCard = (repository: string, ref: string, items: CommitSummary[]): AssistantCard => ({
    type: 'commits',
    repository,
    ref,
    items: items.map((c) => ({ sha: c.sha.slice(0, 12), message: cut(c.message.split('\n')[0] ?? '', 200), author: c.author, date: c.date, url: safeUrl(c.url) ?? '' })),
});

export const releasesCard = (repository: string, items: ReleaseSummary[]): AssistantCard => ({ type: 'releases', repository, items: items.map((r) => ({ tag: r.tag, name: r.name, date: r.date, prerelease: r.prerelease, url: safeUrl(r.url) ?? '' })) });

export const checksCard = (repository: string, report: ChecksReport): AssistantCard => ({
    type: 'checks',
    repository,
    ref: report.ref,
    state: report.state,
    items: report.items.slice(0, 30).map((c) => ({ name: c.name, status: c.status, url: c.url ? safeUrl(c.url) : null, summary: c.summary ? cut(c.summary, 200) : null })),
});

// ---------------------------------------------------------- platform cards

export type InboxItem = Extract<AssistantCard, { type: 'inbox' }>['items'][number];
export const inboxCard = (items: InboxItem[]): AssistantCard => ({ type: 'inbox', items });

export interface JobStatsInput {
    started: number;
    succeeded: number;
    failed: number;
    waiting: number;
    avgSeconds: number | null;
    busiest: { project: string; count: number } | null;
    pendingRequests: number;
}

export function formatDuration(seconds: number | null): string {
    if (seconds === null || !Number.isFinite(seconds)) return 'n/a';
    const s = Math.round(seconds);
    if (s < 60) return `${s}s`;
    if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
    return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

export function statsCard(period: 'today' | 'week', stats: JobStatsInput): AssistantCard {
    return {
        type: 'stats',
        title: period === 'week' ? 'Last 7 days' : 'Today',
        items: [
            { label: 'Jobs started', value: String(stats.started), hint: null },
            { label: 'Succeeded', value: String(stats.succeeded), hint: null },
            { label: 'Failed', value: String(stats.failed), hint: stats.failed ? 'failed or timed out' : null },
            { label: 'Waiting for input', value: String(stats.waiting), hint: null },
            { label: 'Average duration', value: formatDuration(stats.avgSeconds), hint: null },
            { label: 'Busiest project', value: stats.busiest?.project ?? 'none', hint: stats.busiest ? `${stats.busiest.count} jobs` : null },
            { label: 'Pending requests', value: String(stats.pendingRequests), hint: stats.pendingRequests ? 'approvals and capability requests' : null },
        ],
    };
}

export interface TestRunLike {
    jobId: string;
    environmentName: string;
    summary: string;
    passed: number;
    failed: number;
    skipped: number;
    createdAt: Date | string;
}

export function testRunsCard(environment: string | undefined, runs: TestRunLike[]): AssistantCard {
    const passed = runs.reduce((n, r) => n + r.passed, 0);
    const failed = runs.reduce((n, r) => n + r.failed, 0);
    const skipped = runs.reduce((n, r) => n + r.skipped, 0);
    const last = runs[0];
    return {
        type: 'stats',
        title: environment ? `Test runs on ${environment}` : 'Test runs',
        items: [
            { label: 'Runs', value: String(runs.length), hint: null },
            { label: 'Checks passed', value: String(passed), hint: null },
            { label: 'Checks failed', value: String(failed), hint: failed ? 'across the runs listed' : null },
            { label: 'Checks skipped', value: String(skipped), hint: null },
            { label: 'Last run', value: last ? new Date(last.createdAt).toISOString().slice(0, 16).replace('T', ' ') : 'none', hint: last ? last.environmentName || null : null },
        ],
    };
}

// ------------------------------------------------------------------ proposal

export interface ProposalInput {
    kind: string;
    title: string;
    summary: string;
    details: Array<{ label: string; value: string }>;
}

export const proposalCard = (input: ProposalInput, status: 'pending' | 'confirmed' | 'cancelled' | 'failed' = 'pending', extra: { jobId?: string | null; error?: string | null } = {}): AssistantCard => ({
    type: 'proposal',
    kind: input.kind,
    title: cut(input.title, 160),
    summary: cut(input.summary, 600),
    details: input.details.slice(0, 12).map((d) => ({ label: cut(d.label, 60), value: cut(d.value, 300) })),
    status,
    jobId: extra.jobId ?? null,
    error: extra.error ?? null,
});

// ---------------------------------------------------------------- job draft

export interface JobDraftInput {
    repository: string;
    title: string;
    prompt: string;
    harness: 'review' | 'test' | 'investigate';
}

/** A job the person edits in place and confirms; the prompt is the person's own words, kept as they are. */
export const jobDraftCard = (input: JobDraftInput, status: 'pending' | 'created' | 'failed' = 'pending', extra: { jobId?: string | null; error?: string | null } = {}): AssistantCard => ({
    type: 'job_draft',
    repository: cut(input.repository.trim(), 300),
    title: cut(input.title.trim(), 160),
    prompt: cut(input.prompt.trim(), 5000),
    harness: input.harness,
    status,
    jobId: extra.jobId ?? null,
    error: extra.error ?? null,
});
