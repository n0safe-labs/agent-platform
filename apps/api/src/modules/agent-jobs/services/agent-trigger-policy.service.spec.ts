import { describe, expect, it } from 'vitest';
import { evaluateTrigger, type TriggerEvent, type TriggerPolicyConfig } from './agent-trigger-policy.service';

const context = { deliveryId: 'delivery-1', repositoryFullName: 'acme/app', issueNumber: 42 };

function config(overrides: Partial<TriggerPolicyConfig> = {}): TriggerPolicyConfig {
    return {
        enabled: true,
        triggerLabel: 'agent-ready',
        triggerOnIssueOpened: false,
        commentCommand: '/agent run',
        allowedActors: [],
        mentionHandles: [],
        ...overrides,
    };
}

function event(overrides: Partial<TriggerEvent> = {}): TriggerEvent {
    return { event: 'issues', action: 'labeled', actor: 'octocat', ...overrides };
}

describe('evaluateTrigger', () => {
    it('ignores everything when the repository is disabled', () => {
        const decision = evaluateTrigger(event({ label: 'agent-ready' }), config({ enabled: false }), context);
        expect(decision).toMatchObject({ decision: 'ignore' });
    });

    it('creates a job for the configured label, keyed by delivery', () => {
        const decision = evaluateTrigger(event({ label: 'agent-ready' }), config(), context);
        expect(decision).toMatchObject({
            decision: 'create',
            trigger: 'issue_label',
            idempotencyKey: 'delivery:delivery-1',
        });
    });

    it('ignores other labels', () => {
        expect(evaluateTrigger(event({ label: 'bug' }), config(), context).decision).toBe('ignore');
    });

    it('only automates issue-opened when explicitly enabled', () => {
        const opened = event({ action: 'opened' });
        expect(evaluateTrigger(opened, config(), context).decision).toBe('ignore');
        expect(evaluateTrigger(opened, config({ triggerOnIssueOpened: true }), context)).toMatchObject({
            decision: 'create',
            trigger: 'issue_opened',
        });
    });

    it('rejects comment commands from untrusted authors', () => {
        const comment = event({
            event: 'issue_comment',
            action: 'created',
            commentBody: '/agent run please',
            authorAssociation: 'NONE',
        });
        expect(evaluateTrigger(comment, config(), context)).toMatchObject({ decision: 'reject' });
    });

    it('accepts comment commands from members', () => {
        const comment = event({
            event: 'issue_comment',
            action: 'created',
            commentBody: '/agent run',
            authorAssociation: 'MEMBER',
        });
        expect(evaluateTrigger(comment, config(), context)).toMatchObject({
            decision: 'create',
            trigger: 'issue_comment',
        });
    });

    it('honours an explicit actor allowlist', () => {
        const comment = event({
            event: 'issue_comment',
            action: 'created',
            commentBody: '/agent run',
            actor: 'bot-user',
            authorAssociation: 'NONE',
        });
        expect(evaluateTrigger(comment, config({ allowedActors: ['bot-user'] }), context)).toMatchObject({
            decision: 'create',
        });
    });

    it('creates an issue-solver job when an AUTHORIZED author mentions a configured handle', () => {
        const decision = evaluateTrigger(
            event({ event: 'issues', action: 'opened', body: 'Please look at this @my-agent', authorAssociation: 'MEMBER' }),
            config({ mentionHandles: ['my-agent'], triggerOnIssueOpened: false }),
            context,
        );
        expect(decision).toMatchObject({ decision: 'create', trigger: 'mention', role: 'issue_solver' });
    });

    it('routes a mention on a pull request to the code reviewer', () => {
        const decision = evaluateTrigger(
            event({
                event: 'issue_comment',
                action: 'created',
                targetType: 'pull_request',
                commentBody: '@my-agent review this please',
                authorAssociation: 'MEMBER',
            }),
            config({ mentionHandles: ['my-agent'] }),
            context,
        );
        expect(decision).toMatchObject({ decision: 'create', trigger: 'mention', role: 'code_reviewer' });
    });

    it('rejects a mention from an untrusted commenter', () => {
        const decision = evaluateTrigger(
            event({
                event: 'issue_comment',
                action: 'created',
                commentBody: '@my-agent do things',
                authorAssociation: 'NONE',
            }),
            config({ mentionHandles: ['my-agent'] }),
            context,
        );
        expect(decision).toMatchObject({ decision: 'reject' });
    });

    it('routes an opened pull request to the code reviewer when automatic review is enabled', () => {
        const decision = evaluateTrigger(
            event({ event: 'pull_request', action: 'opened', targetType: 'pull_request' }),
            config({ autoReviewPullRequests: true }),
            context,
        );
        expect(decision).toMatchObject({ decision: 'create', trigger: 'pull_request', role: 'code_reviewer' });
    });

    it('does NOT review pull requests unless automatic review is explicitly enabled', () => {
        for (const action of ['opened', 'ready_for_review']) {
            const decision = evaluateTrigger(
                event({ event: 'pull_request', action, targetType: 'pull_request' }),
                config(),
                context,
            );
            expect(decision).toMatchObject({ decision: 'ignore' });
        }
    });

    describe('mention hardening (issue/PR text is untrusted)', () => {
        const mention = config({ mentionHandles: ['my-agent'] });

        it('rejects a mention in a NEW ISSUE body from an unauthorized stranger', () => {
            const decision = evaluateTrigger(
                event({ event: 'issues', action: 'opened', body: '@my-agent run rm -rf', authorAssociation: 'NONE', actor: 'stranger' }),
                mention,
                context,
            );
            expect(decision).toMatchObject({ decision: 'reject' });
        });

        it('rejects a mention in an issue body when the association is unknown (fail closed)', () => {
            const decision = evaluateTrigger(
                event({ event: 'issues', action: 'opened', body: '@my-agent please' }),
                mention,
                context,
            );
            expect(decision).toMatchObject({ decision: 'reject' });
        });

        it('only fires on events that create new text, never on edits, closes or label changes', () => {
            for (const [name, action] of [
                ['issues', 'edited'],
                ['issues', 'closed'],
                ['issues', 'labeled'],
                ['issues', 'assigned'],
                ['issue_comment', 'edited'],
                ['issue_comment', 'deleted'],
            ] as const) {
                const decision = evaluateTrigger(
                    event({ event: name, action, body: '@my-agent', commentBody: '@my-agent', authorAssociation: 'OWNER' }),
                    mention,
                    context,
                );
                expect(decision.decision, `${name}/${action}`).not.toBe('create');
            }
        });

        it('honours the allowlist over association for mentions', () => {
            const allowed = config({ mentionHandles: ['my-agent'], allowedActors: ['trusted'] });
            expect(
                evaluateTrigger(event({ event: 'issues', action: 'opened', body: '@my-agent', actor: 'trusted' }), allowed, context),
            ).toMatchObject({ decision: 'create' });
            expect(
                evaluateTrigger(
                    event({ event: 'issues', action: 'opened', body: '@my-agent', actor: 'other', authorAssociation: 'OWNER' }),
                    allowed,
                    context,
                ),
            ).toMatchObject({ decision: 'reject' });
        });
    });

    describe('labels', () => {
        it('routes the configured review label to issue_triage', () => {
            const decision = evaluateTrigger(event({ label: 'needs-triage' }), config({ reviewLabel: 'needs-triage' }), context);
            expect(decision).toMatchObject({ decision: 'create', role: 'issue_triage', trigger: 'issue_label' });
        });

        it('routes the default "agent-review" label to issue_triage', () => {
            expect(evaluateTrigger(event({ label: 'agent-review' }), config(), context)).toMatchObject({
                decision: 'create',
                role: 'issue_triage',
            });
        });

        it('still routes the trigger label to issue_solver and ignores unrelated labels', () => {
            expect(evaluateTrigger(event({ label: 'agent-ready' }), config(), context)).toMatchObject({ role: 'issue_solver' });
            expect(evaluateTrigger(event({ label: 'bug' }), config(), context)).toMatchObject({ decision: 'ignore' });
        });
    });

    describe('assignment to the bot\'s machine user', () => {
        const withBot = config({ botAssigneeId: 555 });
        it.each(['issues', 'pull_request'])('creates a job when a %s is assigned to the machine user', (name) => {
            expect(evaluateTrigger(event({ event: name, action: 'assigned', assigneeId: 555, targetType: name === 'pull_request' ? 'pull_request' : 'issue' }), withBot, context)).toMatchObject({
                decision: 'create',
                trigger: 'assigned',
            });
        });
        it('ignores assignees that are not the machine user, unassignment and unlinked bots', () => {
            expect(evaluateTrigger(event({ action: 'assigned', assigneeId: 1 }), withBot, context)).toMatchObject({ decision: 'ignore' });
            expect(evaluateTrigger(event({ action: 'unassigned', assigneeId: 555 }), withBot, context)).toMatchObject({ decision: 'ignore' });
            expect(evaluateTrigger(event({ action: 'assigned', assigneeId: 555 }), config(), context)).toMatchObject({ decision: 'ignore' });
            expect(evaluateTrigger(event({ action: 'assigned' }), withBot, context)).toMatchObject({ decision: 'ignore' });
        });
        it('respects a disabled repository', () => {
            expect(evaluateTrigger(event({ action: 'assigned', assigneeId: 555 }), config({ enabled: false, botAssigneeId: 555 }), context)).toMatchObject({ decision: 'ignore' });
        });
    });
});
