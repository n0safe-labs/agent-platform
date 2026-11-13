import { Controller, NotFoundException } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { environmentsContract } from '@agent-platform/api-contracts';
import { RequireRole } from '@/core/auth/decorators';
import { actorLabel } from '@/core/auth/principal';
import type { AgentEnvironmentLinkRow, AgentEnvironmentRequestRow, AgentEnvironmentRow, AgentTestRunRow } from '@/config/drizzle/schema';
import { isProtected } from '../utils/environments';
import { EnvironmentsService } from '../services/environments.service';

export const linkView = (row: AgentEnvironmentLinkRow) => ({
    id: row.id,
    environmentId: row.environmentId,
    targetKind: row.targetKind as 'note' | 'knowledge_source' | 'knowledge_doc' | 'memory',
    targetId: row.targetId,
    title: row.title,
    body: row.body,
    createdAt: row.createdAt.toISOString(),
});

export const environmentView = (row: AgentEnvironmentRow, links: readonly AgentEnvironmentLinkRow[] = []) => ({
    id: row.id,
    scope: row.scope,
    name: row.name,
    kind: row.kind,
    baseUrl: row.baseUrl,
    apiUrl: row.apiUrl,
    endpoints: row.endpoints,
    notes: row.notes,
    facts: row.facts,
    appliesTo: row.appliesTo,
    protected: isProtected(row),
    allowWrites: row.allowWrites,
    links: links.map(linkView),
    status: row.status as 'proposed' | 'confirmed' | 'retired',
    source: row.source,
    sourceJobId: row.sourceJobId,
    lastVerifiedAt: row.lastVerifiedAt?.toISOString() ?? null,
    lastResult: (['pass', 'fail'].includes(row.lastResult) ? row.lastResult : 'unknown') as 'pass' | 'fail' | 'unknown',
    updatedAt: row.updatedAt.toISOString(),
});

const requestView = (row: AgentEnvironmentRequestRow) => ({
    id: row.id,
    scope: row.scope,
    jobId: row.jobId,
    need: row.need,
    reason: row.reason,
    status: row.status as 'open' | 'resolved' | 'declined',
    resolvedBy: row.resolvedBy,
    createdAt: row.createdAt.toISOString(),
});

export const testRunView = (row: AgentTestRunRow) => ({
    id: row.id,
    jobId: row.jobId,
    scope: row.scope,
    environmentName: row.environmentName,
    summary: row.summary,
    checks: row.checks,
    passed: row.passed,
    failed: row.failed,
    skipped: row.skipped,
    createdAt: row.createdAt.toISOString(),
});

/** Environments: everyone can look, administrators register and confirm. */
@Controller()
export class EnvironmentsController {
    constructor(private readonly environments: EnvironmentsService) {}

    @Implement(environmentsContract.overview)
    overview() {
        return implement(environmentsContract.overview).handler(async () => {
            const [environments, requests, runs] = await Promise.all([this.environments.list(), this.environments.requests(), this.environments.runs(40)]);
            const links = await this.environments.linksByEnvironment(environments.map((row) => row.id));
            return { environments: environments.map((row) => environmentView(row, links.get(row.id) ?? [])), requests: requests.map(requestView), runs: runs.map(testRunView) };
        });
    }

    @RequireRole('admin')
    @Implement(environmentsContract.create)
    create() {
        return implement(environmentsContract.create).handler(async ({ input }) => ({ environment: environmentView(await this.environments.create(input, actorLabel())) }));
    }

    @RequireRole('admin')
    @Implement(environmentsContract.update)
    update() {
        return implement(environmentsContract.update).handler(async ({ input }) => {
            const { id, ...patch } = input;
            const row = await this.environments.update(id, patch);
            if (!row) throw new NotFoundException('Environment not found');
            const links = await this.environments.linksByEnvironment([row.id]);
            return { environment: environmentView(row, links.get(row.id) ?? []) };
        });
    }

    @RequireRole('admin')
    @Implement(environmentsContract.remove)
    remove() {
        return implement(environmentsContract.remove).handler(async ({ input }) => ({ removed: await this.environments.remove(input.id) }));
    }

    @RequireRole('admin')
    @Implement(environmentsContract.addLink)
    addLink() {
        return implement(environmentsContract.addLink).handler(async ({ input }) => {
            const link = await this.environments.addLink(input);
            if (!link) throw new NotFoundException('Environment not found');
            return { link: linkView(link) };
        });
    }

    @RequireRole('admin')
    @Implement(environmentsContract.removeLink)
    removeLink() {
        return implement(environmentsContract.removeLink).handler(async ({ input }) => ({ removed: await this.environments.removeLink(input.id) }));
    }

    @RequireRole('admin')
    @Implement(environmentsContract.resolveRequest)
    resolveRequest() {
        return implement(environmentsContract.resolveRequest).handler(async ({ input }) => ({ resolved: Boolean(await this.environments.resolveRequest(input.id, input.status, actorLabel(), input.environmentId)) }));
    }
}
