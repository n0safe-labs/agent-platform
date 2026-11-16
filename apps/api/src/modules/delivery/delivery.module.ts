import { Module, forwardRef } from '@nestjs/common';
import { AgentJobsModule } from '@/modules/agent-jobs/agent-jobs.module';
import { DocumentsModule } from '@/modules/documents/documents.module';
import { EvalsModule } from '@/modules/evals/evals.module';
import { GithubPluginModule } from '@/plugins/github/github-plugin.module';
import { DeliveryController } from './delivery.controller';
import { DeliveryGitHubService } from './delivery-github.service';
import { ChangesetsService, PreviewEnvironmentsService, ReleaseReadinessService, RollbackVerificationService, SecurityFixesService } from './delivery.services';

/**
 * Delivery (FEATURE): fixing what a security alert found, a release-readiness gate over evals, checks, approvals and
 * incidents, pull-request previews attached to jobs, rollback rehearsals, and multi-repository changesets. Records are
 * documents; the work is ordinary agent jobs.
 */
@Module({
    imports: [DocumentsModule, forwardRef(() => AgentJobsModule), forwardRef(() => EvalsModule), GithubPluginModule],
    controllers: [DeliveryController],
    providers: [DeliveryGitHubService, SecurityFixesService, ReleaseReadinessService, PreviewEnvironmentsService, RollbackVerificationService, ChangesetsService],
})
export class DeliveryModule {}
