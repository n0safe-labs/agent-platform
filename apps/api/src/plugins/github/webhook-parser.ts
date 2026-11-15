import type { CiConclusion, HostEvent, TargetType, TriggerEvent } from '@agent-platform/plugin-sdk';

/** Events that change what the platform can see, not what it should do. They refresh the directory. */
const DIRECTORY_EVENTS = new Set([
    'installation',
    'installation_repositories',
    'installation_target',
    'github_app_authorization',
    'repository',
    'member',
    'membership',
    'team',
    'projects_v2',
]);

export interface GithubWebhookInput {
    event: string;
    deliveryId: string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    payload: Record<string, any>;
    /** Logins the bot itself writes under (the App's `<slug>[bot]` and a connected speaking account). */
    botLogins: readonly string[];
}

const lc = (value: string) => value.toLowerCase();

/** Translate one GitHub delivery into platform events. Pure: no I/O, so every real payload shape is unit tested. */
export function parseGithubWebhook(input: GithubWebhookInput): HostEvent[] {
    const { event, deliveryId, payload } = input;

    if (event === 'ping') return [{ type: 'ignored', deliveryId, reason: 'ping' }];
    if (DIRECTORY_EVENTS.has(event)) {
        return [{ type: 'directory-changed', deliveryId, reason: `${event}${payload.action ? `.${payload.action}` : ''}` }];
    }

    if (event === 'check_suite' || event === 'workflow_run') return [parseCi(input)];

    const repositoryFullName = (payload.repository?.full_name as string | undefined) ?? null;
    const number = (payload.issue?.number as number | undefined) ?? (payload.pull_request?.number as number | undefined);
    if (!repositoryFullName || !number) {
        return [{ type: 'ignored', deliveryId, reason: 'event carries no repository/issue context' }];
    }

    // Never react to bots: the bot's own comments could quote its handle and re-trigger forever.
    const senderLogin = (payload.sender?.login as string | undefined) ?? '';
    const ownLogins = new Set(input.botLogins.map(lc));
    if (payload.sender?.type === 'Bot' || senderLogin.endsWith('[bot]') || ownLogins.has(lc(senderLogin))) {
        return [{ type: 'ignored', deliveryId, reason: 'event authored by a bot' }];
    }

    // GitHub delivers comments on a pull request as `issue_comment` with the PR marker on `payload.issue.pull_request`
    // (there is no top-level `payload.pull_request`).
    const targetType: TargetType =
        event.startsWith('pull_request') || payload.pull_request || payload.issue?.pull_request ? 'pull_request' : 'issue';

    const trigger: TriggerEvent = {
        event,
        action: (payload.action as string | undefined) ?? '',
        actor: senderLogin || 'unknown',
        label: payload.label?.name as string | undefined,
        commentBody: payload.comment?.body as string | undefined,
        body: (payload.issue?.body as string | undefined) ?? (payload.pull_request?.body as string | undefined),
        targetType,
        assigneeId: typeof payload.assignee?.id === 'number' ? payload.assignee.id : undefined,
        // Comment events carry the commenter's association; issue/PR events carry the author's.
        authorAssociation:
            (payload.comment?.author_association as string | undefined) ??
            (payload.issue?.author_association as string | undefined) ??
            (payload.pull_request?.author_association as string | undefined),
    };

    return [
        {
            type: 'work',
            deliveryId,
            trigger,
            work: {
                scope: repositoryFullName,
                number,
                targetType,
                title: (payload.issue?.title as string | undefined) ?? (payload.pull_request?.title as string | undefined),
                url: (payload.issue?.html_url as string | undefined) ?? (payload.pull_request?.html_url as string | undefined),
                commentId: typeof payload.comment?.id === 'number' ? payload.comment.id : undefined,
                labels: labelNames((payload.issue ?? payload.pull_request)?.labels),
            },
        },
    ];
}

function labelNames(labels: unknown): string[] {
    if (!Array.isArray(labels)) return [];
    return labels
        .map((label) => (typeof label === 'string' ? label : (label as { name?: unknown } | null)?.name))
        .filter((name): name is string => typeof name === 'string' && name.length > 0);
}

const CI_CONCLUSIONS = new Set<string>(['success', 'failure', 'cancelled', 'timed_out', 'neutral', 'skipped', 'action_required', 'stale', 'startup_failure']);

/** `check_suite` and `workflow_run` deliveries: a finished run on an agent branch (follow-up) or the default branch (investigation). */
function parseCi(input: GithubWebhookInput): HostEvent {
    const { event, deliveryId, payload } = input;
    const ignored = (reason: string): HostEvent => ({ type: 'ignored', deliveryId, reason });
    if (payload.action !== 'completed') return ignored(`${event} ${payload.action ?? 'event'} is not a finished run`);
    const run = (event === 'check_suite' ? payload.check_suite : payload.workflow_run) as Record<string, any> | undefined; // eslint-disable-line @typescript-eslint/no-explicit-any
    const repository = payload.repository?.full_name as string | undefined;
    const branch = run?.head_branch as string | undefined;
    const headSha = run?.head_sha as string | undefined;
    if (!run || !repository || !branch || !headSha) return ignored(`${event} carries no repository/branch/commit`);
    const defaultBranch = typeof payload.repository?.default_branch === 'string' ? payload.repository.default_branch : null;
    // Agent branches continue an agent's pull request; the default branch is what automatic investigations watch.
    if (!branch.startsWith('agent/') && branch !== defaultBranch) return ignored(`${event} on neither an agent branch nor the default branch`);
    const conclusion = run.conclusion as string | null | undefined;
    if (!conclusion || !CI_CONCLUSIONS.has(conclusion)) return ignored(`${event} finished without a usable conclusion`);
    const prNumbers = Array.isArray(run.pull_requests)
        ? run.pull_requests.map((pr: { number?: unknown }) => pr?.number).filter((n: unknown): n is number => typeof n === 'number')
        : [];
    return {
        type: 'ci_completed',
        deliveryId,
        repository,
        branch,
        headSha,
        conclusion: conclusion as CiConclusion,
        prNumbers,
        url:
            (run.html_url as string | undefined) ??
            (typeof payload.repository?.html_url === 'string' ? `${payload.repository.html_url}/commit/${headSha}/checks` : null),
        source: event,
        ...(typeof run.name === 'string' ? { name: run.name } : {}),
        runId: typeof run.id === 'number' ? run.id : null,
        runAttempt: typeof run.run_attempt === 'number' ? run.run_attempt : 1,
        defaultBranch,
    };
}
