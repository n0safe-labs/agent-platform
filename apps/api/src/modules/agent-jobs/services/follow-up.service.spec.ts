import { describe, expect, it, vi } from 'vitest';
import { FollowUpService } from './follow-up.service';

const job = (patch: Record<string, unknown> = {}) =>
    ({ id: 'abcdef12-0000', repositoryFullName: 'acme/app', sourcePlugin: 'github', sourceScope: 'acme/app', codePlugin: 'github', issueNumber: 7, role: 'issue_solver', triggerCommentId: 99, agentProvider: '9router', agentModel: 'm', policySnapshot: { followUp: 'status' }, ...patch }) as never;

function make() {
    const gateway = { upsertComment: vi.fn().mockResolvedValue(1), react: vi.fn().mockResolvedValue(undefined), formatRef: (scope: string, number: number) => `${scope}#${number}` };
    const forSource = vi.fn(() => gateway);
    const registry = { platform: async () => ({ plugin: { getBot: async () => ({ name: 'Atlas' }) }, ctx: { urls: { web: 'http://dash' } } }) };
    return { gateway, forSource, registry, service: new FollowUpService(registry as never, { for: forSource } as never) };
}

describe('FollowUpService', () => {
    it('queued: 👀 on the triggering comment and one status comment under the job marker', async () => {
        const { service, gateway } = make();
        await service.queued(job());
        expect(gateway.react).toHaveBeenCalledWith('acme/app', { issueNumber: 7, commentId: 99 }, 'eyes', undefined, undefined);
        expect(gateway.upsertComment).toHaveBeenCalledWith('acme/app', 7, '<!-- agent-platform:job:abcdef12-0000 -->', expect.stringContaining('picked this up'), undefined, undefined);
    });

    it('reacts on the item itself when the request was not a comment', async () => {
        const { service, gateway } = make();
        await service.queued(job({ triggerCommentId: null }));
        expect(gateway.react).toHaveBeenCalledWith('acme/app', { issueNumber: 7, commentId: undefined }, 'eyes', undefined, undefined);
    });

    it('says nothing at level off', async () => {
        const { service, gateway } = make();
        const quiet = job({ policySnapshot: { followUp: 'off' } });
        await service.queued(quiet);
        await service.running(quiet);
        await service.failed(quiet, 'x');
        expect(gateway.react).not.toHaveBeenCalled();
        expect(gateway.upsertComment).not.toHaveBeenCalled();
    });

    it('a review or triage is its comment: it is posted even at level off', async () => {
        const { service, gateway } = make();
        await service.succeeded(job({ role: 'code_reviewer', policySnapshot: { followUp: 'off' } }), { summary: 'LGTM' });
        expect(gateway.upsertComment).toHaveBeenCalledWith('acme/app', 7, expect.any(String), expect.stringContaining('LGTM'), undefined, undefined);
        gateway.upsertComment.mockClear();
        await service.succeeded(job({ policySnapshot: { followUp: 'off' } }), { summary: 'x' });
        expect(gateway.upsertComment).not.toHaveBeenCalled();
    });

    it('failed: scrubs secrets from the reason and marks the request', async () => {
        const { service, gateway } = make();
        await service.failed(job(), 'clone failed with token ghp_abcdefghijklmnopqrstuvwxyz0123456789');
        const body = gateway.upsertComment.mock.calls[0][3] as string;
        expect(body).toContain('could not finish');
        expect(body).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz0123456789');
        expect(gateway.react).toHaveBeenCalledWith('acme/app', { issueNumber: 7, commentId: 99 }, 'confused', undefined, undefined);
    });

    it('never throws when the host refuses a comment, unless asked to be strict', async () => {
        const { service, gateway } = make();
        gateway.upsertComment.mockRejectedValue(new Error('403'));
        await expect(service.running(job())).resolves.toBeUndefined();
        await expect(service.succeeded(job(), { summary: 's' })).resolves.toBeUndefined();
        await expect(service.succeeded(job(), { summary: 's' }, { strict: true })).rejects.toThrow('403');
    });

    it('refused: one edited comment per item, 😕 on the request, silent at level off', async () => {
        const { service, gateway } = make();
        await service.refused({ source: 'github', scope: 'acme/app', number: 7, commentId: 5 }, 'Blocked by the “wip” label', 'status');
        expect(gateway.react).toHaveBeenCalledWith('acme/app', { issueNumber: 7, commentId: 5 }, 'confused', undefined, undefined);
        expect(gateway.upsertComment).toHaveBeenCalledWith('acme/app', 7, '<!-- agent-platform:refused:github:acme/app#7 -->', expect.stringContaining('wip'), undefined, undefined);
        gateway.upsertComment.mockClear();
        await service.refused({ source: 'github', scope: 'acme/app', number: 7 }, 'x', 'off');
        expect(gateway.upsertComment).not.toHaveBeenCalled();
    });

    it('needsInput: asks every question in the status comment, and stays silent at level off', async () => {
        const { service, gateway } = make();
        await service.needsInput(job(), ['Which branch should I target?', 'Should I update the docs too?']);

        const body = gateway.upsertComment.mock.calls[0][3] as string;
        expect(gateway.upsertComment).toHaveBeenCalledWith('acme/app', 7, '<!-- agent-platform:job:abcdef12-0000 -->', body, undefined, undefined);
        expect(body).toContain('The agent needs more information before it can continue:');
        expect(body).toContain('1. Which branch should I target?');
        expect(body).toContain('2. Should I update the docs too?');
        expect(body).toContain('Answer from the job page in the dashboard to continue, or just reply here.');

        // A guided form points at the form and still invites a plain reply.
        gateway.upsertComment.mockClear();
        await service.needsInput(job(), ['Mode'], true);
        expect(gateway.upsertComment.mock.calls[0][3] as string).toContain('Answer in the short form on the job page');
        expect(gateway.upsertComment.mock.calls[0][3] as string).toContain('or just reply here in your own words');

        gateway.upsertComment.mockClear();
        await service.needsInput(job({ policySnapshot: { followUp: 'off' } }), ['Hidden?']);
        expect(gateway.upsertComment).not.toHaveBeenCalled();
    });

    it('needsInput never throws when the host refuses the comment', async () => {
        const { service, gateway } = make();
        gateway.upsertComment.mockRejectedValue(new Error('403'));
        await expect(service.needsInput(job(), ['Why?'])).resolves.toBeUndefined();
    });

    it('answers on the job\'s SOURCE platform and scope, not on the repository where the code lives (a Jira ticket solved on GitHub)', async () => {
        const { service, gateway, forSource } = make();
        const ticket = job({ repositoryFullName: 'acme/app', sourcePlugin: 'jira', sourceScope: 'PROJ', codePlugin: 'github', issueNumber: 12, triggerCommentId: null });
        await service.queued(ticket);
        await service.succeeded(ticket, { summary: 'done', pullRequestUrl: 'https://github.com/acme/app/pull/3' });
        expect(forSource).toHaveBeenCalledWith('jira');
        expect(forSource).not.toHaveBeenCalledWith('github');
        expect(gateway.react).toHaveBeenCalledWith('PROJ', { issueNumber: 12, commentId: undefined }, 'eyes', undefined, undefined);
        expect(gateway.upsertComment).toHaveBeenCalledWith('PROJ', 12, expect.any(String), expect.stringContaining('pull/3'), undefined, undefined);
        expect(gateway.upsertComment.mock.calls.some((call: unknown[]) => call[0] === 'acme/app')).toBe(false);
    });

    it('notices name the source platform and use its own way of writing a reference', async () => {
        const { gateway, registry } = make();
        const publish = vi.fn();
        const service = new FollowUpService(registry as never, { for: () => gateway } as never, { publish } as never);
        await service.queued(job({ sourcePlugin: 'jira', sourceScope: 'PROJ', issueNumber: 12 }));
        expect(publish).toHaveBeenCalledWith(expect.objectContaining({ type: 'job.queued', source: 'jira', repository: 'PROJ', number: 12, title: expect.stringContaining('PROJ#12') }));
    });

    it('defaults to status when the snapshot has no valid level', () => {
        const { service } = make();
        expect(service.levelOf({ policySnapshot: null })).toBe('status');
        expect(service.levelOf({ policySnapshot: { followUp: 'loud' } })).toBe('status');
    });
});
