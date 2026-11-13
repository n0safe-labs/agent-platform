import { Controller } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { insightsContract } from '@agent-platform/api-contracts';
import { describeInsightError, InsightsService } from './insights.service';
import type { RepositoryRef } from './insights.types';

/** Read-only repository insight. Any member reads; nothing writes. A host problem never becomes a 500: it comes back as `error`. */
@Controller()
export class InsightsController {
    constructor(private readonly insights: InsightsService) {}

    /** The list, or an empty one with the reason (a throw, or a host that cannot answer). */
    private async items<T>(ref: RepositoryRef, load: () => Promise<T[]>): Promise<{ items: T[]; error: string | null }> {
        try {
            const items = await load();
            return { items, error: items.length ? null : await this.insights.explain(ref) };
        } catch (error) {
            return { items: [], error: describeInsightError(error) };
        }
    }

    @Implement(insightsContract.pullRequests)
    pullRequests() {
        return implement(insightsContract.pullRequests).handler(async ({ input }) => await this.items(input, () => this.insights.listPullRequests(input)));
    }

    @Implement(insightsContract.commits)
    commits() {
        return implement(insightsContract.commits).handler(async ({ input }) => await this.items(input, () => this.insights.listCommits(input)));
    }

    @Implement(insightsContract.releases)
    releases() {
        return implement(insightsContract.releases).handler(async ({ input }) => await this.items(input, () => this.insights.listReleases(input)));
    }

    @Implement(insightsContract.branches)
    branches() {
        return implement(insightsContract.branches).handler(async ({ input }) => await this.items(input, () => this.insights.listBranches(input)));
    }

    @Implement(insightsContract.checks)
    checks() {
        return implement(insightsContract.checks).handler(async ({ input }) => {
            try {
                const report = await this.insights.checksFor(input);
                if (report) return { state: report.state, items: report.items, error: null };
                return { state: 'none' as const, items: [], error: await this.insights.explain(input) };
            } catch (error) {
                return { state: 'none' as const, items: [], error: describeInsightError(error) };
            }
        });
    }
}
