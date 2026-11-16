/** What the person may want to do after an answer: one-click next steps chosen from the reply and the jobs it touched. Pure. */

export type NextActionKind = 'run_playbook' | 'open_job' | 'learn_repository' | 'compare_jobs' | 'triage_issue';

export interface NextAction {
    /** Stable key, so React and tests can address it. */
    id: string;
    kind: NextActionKind;
    label: string;
    /** Sent as the next message; absent for an action that only opens a page. */
    prompt?: string;
    /** A dashboard page the action opens; absent for one that sends a prompt. */
    href?: string;
}

export interface NextActionInput {
    /** The assistant's answer. */
    content?: string | null;
    /** The conversation's project, `owner/name`, when it has one. */
    repository?: string | null;
    /** Jobs the answer touched, best one first. */
    jobs?: ReadonlyArray<{ id: string; title?: string | null }>;
    /** Whether any playbook is available to run. */
    hasPlaybook?: boolean;
    /** At most this many actions; 4 by default. */
    limit?: number;
}

const FAILURE = /\b(fail(?:ed|ure)?|broke|broken|error|regression|crash(?:ed)?|timed out|why)\b/i;
const REVIEW = /\b(review|pull request|merge)\b/i;
const TEST = /\b(test|staging|environment|deploy)\b/i;

const cleanRepo = (value: string | null | undefined): string | null => {
    const repo = value?.trim() ?? '';
    return /^[\w.-]+\/[\w.-]+$/.test(repo) ? repo : null;
};

/** Ordered, deduped next steps; nothing when there is no context to base one on. */
export function selectNextActions(input: NextActionInput): NextAction[] {
    const content = input.content ?? '';
    const repo = cleanRepo(input.repository);
    const jobs = (input.jobs ?? []).filter((job) => Boolean(job.id)).slice(0, 3);
    const first = jobs[0];
    const actions: NextAction[] = [];
    const add = (action: NextAction) => {
        if (!actions.some((entry) => entry.kind === action.kind)) actions.push(action);
    };

    if (FAILURE.test(content)) {
        add({
            id: 'triage_issue',
            kind: 'triage_issue',
            label: 'Triage the failure',
            prompt: first ? `Investigate why “${(first.title ?? 'this job').slice(0, 80)}” failed${repo ? ` in ${repo}` : ''} and suggest a fix.` : `Investigate this failure${repo ? ` in ${repo}` : ''} and suggest a fix.`,
        });
    }
    if (jobs.length >= 2) {
        add({ id: 'compare_jobs', kind: 'compare_jobs', label: `Compare ${jobs.length} jobs`, prompt: `Compare these jobs and point out what differs: ${jobs.map((job) => job.id).join(', ')}.` });
    }
    if (first) {
        add({ id: `open_job:${first.id}`, kind: 'open_job', label: 'Open the job', href: `/jobs/${encodeURIComponent(first.id)}` });
    }
    if (repo) {
        add({ id: 'learn_repository', kind: 'learn_repository', label: `Learn ${repo}`, prompt: `Learn how ${repo} is built: its stack, tests and conventions. Remember the essentials.` });
    }
    if (input.hasPlaybook !== false && (REVIEW.test(content) || TEST.test(content) || Boolean(repo))) {
        add({
            id: 'run_playbook',
            kind: 'run_playbook',
            label: REVIEW.test(content) ? 'Run the review playbook' : TEST.test(content) ? 'Run the test playbook' : 'Run a playbook',
            prompt: REVIEW.test(content) ? `Run the review playbook${repo ? ` on ${repo}` : ''}.` : TEST.test(content) ? `Run the test playbook${repo ? ` on ${repo}` : ''}.` : `List the playbooks I can run${repo ? ` for ${repo}` : ''}.`,
        });
    }
    return actions.slice(0, input.limit ?? 4);
}
