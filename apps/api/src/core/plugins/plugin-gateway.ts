import { Injectable } from '@nestjs/common';
import type { CodeGateway, PullRequestRef, RepoAccess, ReviewPublisher, ScopeHint, TargetType, WorkGateway } from '@agent-platform/plugin-sdk';
import { PluginRegistry } from './plugin-registry.service';

type PullRequestInput = Parameters<CodeGateway['createPullRequest']>[1];
type Reaction = 'eyes' | 'rocket' | '+1' | 'confused' | 'hooray';

/**
 * The conversation half of whichever platform a work item lives on. Calls are resolved at the moment they are made,
 * so enabling, disabling or switching platforms needs no restart and no core change.
 */
@Injectable()
export class WorkGateways {
    constructor(private readonly registry: PluginRegistry) {}

    /** A gateway bound to one platform plugin id (the job's `sourcePlugin`). */
    for(pluginId: string): WorkGateway {
        const target = async () => (await this.registry.workSource(pluginId)).facet.gateway;
        return {
            upsertComment: async (scope: string, number: number, marker: string, body: string, hint?: ScopeHint, kind?: TargetType): Promise<number | null> =>
                (await target()).upsertComment(scope, number, marker, body, hint, kind),
            react: async (scope: string, to: { issueNumber: number; commentId?: number }, reaction: Reaction, hint?: ScopeHint, kind?: TargetType): Promise<void> =>
                (await target()).react(scope, to, reaction, hint, kind),
            createIssue: async (scope: string, input: { title: string; body: string }, hint?: ScopeHint) => (await target()).createIssue(scope, input, hint),
            getIssue: async (scope: string, number: number, hint?: ScopeHint, kind?: TargetType) => (await target()).getIssue(scope, number, hint, kind),
            // Formatting is synchronous and pure: fall back to a plain reference when the platform is unavailable.
            formatRef: (scope: string, number: number) => {
                const entry = this.registry.get(pluginId);
                const gateway = entry && 'workSource' in entry.plugin ? entry.plugin.workSource?.gateway : undefined;
                return gateway ? gateway.formatRef(scope, number) : `${scope}#${number}`;
            },
        };
    }
}

/** The code half of whichever platform hosts a repository (the job's `codePlugin`). */
@Injectable()
export class CodeGateways {
    constructor(private readonly registry: PluginRegistry) {}

    for(pluginId: string): CodeGateway {
        const target = async () => (await this.registry.codeHost(pluginId)).facet.gateway;
        // Optional capabilities are known synchronously from the registered plugin; calls still go through the enabled check.
        const entry = this.registry.get(pluginId);
        const known = entry && 'codeHost' in entry.plugin ? entry.plugin.codeHost?.gateway : undefined;
        const review = async (): Promise<ReviewPublisher> => {
            const publisher = (await target()).review;
            if (!publisher) throw new Error(`${pluginId} cannot publish reviews`);
            return publisher;
        };
        return {
            access: async (repo: string, mode: 'read' | 'write', hint?: ScopeHint): Promise<RepoAccess> => (await target()).access(repo, mode, hint),
            findOpenPullRequest: async (repo: string, head: string, hint?: ScopeHint): Promise<PullRequestRef | null> => (await target()).findOpenPullRequest(repo, head, hint),
            createPullRequest: async (repo: string, input: PullRequestInput, hint?: ScopeHint): Promise<PullRequestRef> => (await target()).createPullRequest(repo, input, hint),
            ...(known?.changeRef ? { changeRef: (number: number) => known.changeRef!(number) } : {}),
            // This used to be dropped here, so inline reviews and checks never reached the code host.
            ...(known?.review
                ? {
                      review: {
                          ...(known.review.diff ? { diff: async (...args: Parameters<NonNullable<ReviewPublisher['diff']>>) => (await review()).diff!(...args) } : {}),
                          publishReview: async (...args: Parameters<ReviewPublisher['publishReview']>) => (await review()).publishReview(...args),
                          ...(known.review.setCheck ? { setCheck: async (...args: Parameters<NonNullable<ReviewPublisher['setCheck']>>) => (await review()).setCheck!(...args) } : {}),
                      },
                  }
                : {}),
        };
    }
}
