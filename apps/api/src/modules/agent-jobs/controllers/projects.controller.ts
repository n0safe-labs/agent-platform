import { Controller } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { projectsContract } from '@agent-platform/api-contracts';
import { RequireRole } from '@/core/auth/decorators';
import { actorLabel } from '@/core/auth/principal';
import type { AgentRepoAccessRequest, AgentScopeRepository } from '../repositories/agent-project-access.repository';
import { ProjectAccessService } from '../services/project-access.service';

const access = (value: string) => (value === 'write' ? 'write' : 'read') as 'read' | 'write';

const repositoryView = (row: AgentScopeRepository) => ({
    id: row.id,
    sourcePlugin: row.sourcePlugin,
    sourceScope: row.sourceScope,
    codePlugin: row.codePlugin,
    repository: row.repository,
    access: access(row.access),
    purpose: row.purpose,
    baseBranch: row.baseBranch,
    updatedBy: row.updatedBy,
    updatedAt: row.updatedAt.toISOString(),
});

const requestView = (row: AgentRepoAccessRequest) => ({
    id: row.id,
    jobId: row.jobId,
    sourcePlugin: row.sourcePlugin,
    sourceScope: row.sourceScope,
    codePlugin: row.codePlugin,
    repository: row.repository,
    access: access(row.access),
    reason: row.reason,
    status: (['pending', 'approved', 'denied'].includes(row.status) ? row.status : 'pending') as 'pending' | 'approved' | 'denied',
    remember: row.remember,
    decidedBy: row.decidedBy,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
});

/** What each project's agent may read or change, and the access it asked for. Reads are open to members; changes are admin. */
@Controller()
export class ProjectsController {
    constructor(private readonly projects: ProjectAccessService) {}

    @Implement(projectsContract.listRepositories)
    listRepositories() {
        return implement(projectsContract.listRepositories).handler(async ({ input }) => ({
            repositories: (await this.projects.listRepositories(input.sourcePlugin, input.sourceScope)).map(repositoryView),
        }));
    }

    @RequireRole('admin')
    @Implement(projectsContract.saveRepository)
    saveRepository() {
        return implement(projectsContract.saveRepository).handler(async ({ input }) => ({
            repository: repositoryView(await this.projects.saveRepository(input, actorLabel())),
        }));
    }

    @RequireRole('admin')
    @Implement(projectsContract.removeRepository)
    removeRepository() {
        return implement(projectsContract.removeRepository).handler(async ({ input }) => ({ removed: await this.projects.removeRepository(input.id) }));
    }

    @Implement(projectsContract.listAccessRequests)
    listAccessRequests() {
        return implement(projectsContract.listAccessRequests).handler(async ({ input }) => ({
            requests: (await this.projects.listRequests(input.status)).map(requestView),
        }));
    }

    @Implement(projectsContract.jobAccessRequests)
    jobAccessRequests() {
        return implement(projectsContract.jobAccessRequests).handler(async ({ input }) => ({
            requests: (await this.projects.requestsForJob(input.jobId)).map(requestView),
        }));
    }

    @RequireRole('admin')
    @Implement(projectsContract.decideAccessRequest)
    decideAccessRequest() {
        return implement(projectsContract.decideAccessRequest).handler(async ({ input }) => ({
            request: requestView(await this.projects.decide(input.id, { approve: input.approve, remember: input.remember }, actorLabel())),
        }));
    }
}
