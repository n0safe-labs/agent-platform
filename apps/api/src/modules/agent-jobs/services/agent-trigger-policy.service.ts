import type { AgentRole } from '../utils/roles';
import { inferRole } from '../utils/roles';
import { isMentioned, matchedHandles } from '../utils/mention';

export type AgentJobTrigger =
    | 'issue_label'
    | 'assigned'
    | 'issue_opened'
    | 'issue_comment'
    | 'manual'
    | 'retry'
    | 'mention'
    | 'pull_request'
    | 'sub_agent'
    | 'ci_fix';

/**
 * Trigger policy evaluation. Pure and unit tested: given a GitHub event and a
 * repository config, decide whether to create a job, ignore it, or reject it for
 * authorization reasons, and which role the job should run as.
 *
 * The default posture is safe: nothing runs unless explicitly enabled.
 */

export interface TriggerPolicyConfig {
    enabled: boolean;
    triggerLabel: string;
    triggerOnIssueOpened: boolean;
    commentCommand: string;
    allowedActors: string[];
    /** Handles that trigger a job when mentioned, e.g. ["@my-agent"]. */
    mentionHandles: string[];
    /** Label that routes an issue to the triage role (default "agent-review"). */
    reviewLabel?: string;
    /** Review every opened / ready pull request without being asked. Off by default. */
    autoReviewPullRequests?: boolean;
    /** Id of the account whose assignment hands the work to the bot (the linked machine user on GitHub, the bot's own account elsewhere). */
    botAssigneeId?: string | number | null;
}

export interface TriggerEvent {
    /** GitHub event name. */
    event: 'issues' | 'issue_comment' | 'pull_request' | 'pull_request_review_comment' | string;
    action: string;
    actor: string;
    label?: string;
    commentBody?: string;
    /** Issue or PR body (for mention detection). */
    body?: string;
    /** Target kind; pull requests route to the code reviewer. */
    targetType?: 'issue' | 'pull_request';
    authorAssociation?: string;
    /** Id of the account an `assigned` event assigned the item to. */
    assigneeId?: string | number;
}

export interface TriggerContext {
    deliveryId: string;
    repositoryFullName: string;
    issueNumber: number;
}

export type TriggerDecision =
    | { decision: 'create'; trigger: AgentJobTrigger; role: AgentRole; idempotencyKey: string; mentionedHandles: string[] }
    | { decision: 'ignore'; reason: string }
    | { decision: 'reject'; reason: string };

const TRUSTED_ASSOCIATIONS = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);

export function isAuthorizedActor(event: TriggerEvent, config: TriggerPolicyConfig): boolean {
    if (config.allowedActors.length > 0) {
        return config.allowedActors.includes(event.actor);
    }
    if (event.authorAssociation) {
        return TRUSTED_ASSOCIATIONS.has(event.authorAssociation.toUpperCase());
    }
    return false;
}

function targetTypeOf(event: TriggerEvent): 'issue' | 'pull_request' {
    if (event.targetType) return event.targetType;
    return event.event.startsWith('pull_request') ? 'pull_request' : 'issue';
}

/** Whether a comment starts with the configured command, as a whole word and regardless of case. */
export function isCommand(body: string, command: string): boolean {
    const wanted = command.trim().toLowerCase();
    if (!wanted) return false;
    const text = body.trim().toLowerCase();
    if (!text.startsWith(wanted)) return false;
    const next = text.charAt(wanted.length);
    return !next || /\s/.test(next);
}

/** Events that create new user-authored text and may therefore carry a mention. */
function isMentionEvent(event: TriggerEvent): boolean {
    switch (event.event) {
        case 'issue_comment':
        case 'pull_request_review_comment':
            return event.action === 'created';
        case 'issues':
            return event.action === 'opened';
        case 'pull_request':
            return event.action === 'opened' || event.action === 'ready_for_review';
        default:
            return false;
    }
}

export function evaluateTrigger(
    event: TriggerEvent,
    config: TriggerPolicyConfig,
    context: TriggerContext,
): TriggerDecision {
    const deliveryKey = `delivery:${context.deliveryId}`;
    const targetType = targetTypeOf(event);

    if (!config.enabled) {
        return { decision: 'ignore', reason: 'repository agent execution is disabled' };
    }

    const create = (
        trigger: AgentJobTrigger,
        mentioned: string[],
    ): TriggerDecision => ({
        decision: 'create',
        trigger,
        role: inferRole({ targetType, action: event.action, label: event.label, reviewLabel: config.reviewLabel }),
        idempotencyKey: deliveryKey,
        mentionedHandles: mentioned,
    });

    // Mention trigger ("@my-agent ...") takes precedence, like tagging a bot. It only fires on
    // events that CREATE new text (never on edits, closes, label changes ...), and the author is
    // always authorized: issue and comment text is untrusted input on public repositories.
    const text = event.commentBody ?? event.body ?? '';
    if (config.mentionHandles.length && isMentioned(text, config.mentionHandles) && isMentionEvent(event)) {
        if (!isAuthorizedActor(event, config)) {
            return { decision: 'reject', reason: `actor "${event.actor}" is not authorized to invoke the agent` };
        }
        return create('mention', matchedHandles(text, config.mentionHandles));
    }

    // Assigning the issue/PR to the bot's linked machine user hands the work over. Only people with
    // triage/write access on the repository can assign, so (like labelling) the actor is already trusted.
    if ((event.event === 'issues' || event.event === 'pull_request') && event.action === 'assigned') {
        if (config.botAssigneeId !== null && config.botAssigneeId !== undefined && event.assigneeId !== undefined && String(event.assigneeId) === String(config.botAssigneeId)) {
            return create('assigned', []);
        }
        return { decision: 'ignore', reason: 'assigned to someone other than the bot' };
    }

    if (event.event === 'issues' && event.action === 'labeled') {
        // Applying a label already requires triage permission on the repository.
        if (event.label === config.triggerLabel) {
            return create('issue_label', []);
        }
        if (event.label && event.label === (config.reviewLabel ?? 'agent-review')) {
            return create('issue_label', []);
        }
        return { decision: 'ignore', reason: `label "${event.label ?? ''}" does not match a trigger label` };
    }

    if (event.event === 'issues' && event.action === 'opened') {
        if (!config.triggerOnIssueOpened) {
            return { decision: 'ignore', reason: 'issue-opened automation is not enabled' };
        }
        return create('issue_opened', []);
    }

    if (event.event === 'pull_request' && (event.action === 'opened' || event.action === 'ready_for_review')) {
        if (!config.autoReviewPullRequests) {
            return { decision: 'ignore', reason: 'automatic pull request review is not enabled' };
        }
        return create('pull_request', []);
    }

    if (event.event === 'issue_comment' && event.action === 'created') {
        const body = (event.commentBody ?? '').trim();
        if (!isCommand(body, config.commentCommand)) {
            return { decision: 'ignore', reason: 'comment does not start with the agent command' };
        }
        if (!isAuthorizedActor(event, config)) {
            return { decision: 'reject', reason: `actor "${event.actor}" is not authorized to run agent commands` };
        }
        return create('issue_comment', []);
    }

    return { decision: 'ignore', reason: `event ${event.event}/${event.action} is not a trigger` };
}
