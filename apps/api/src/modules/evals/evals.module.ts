import { Module, forwardRef } from '@nestjs/common';
import { AgentJobsModule } from '@/modules/agent-jobs/agent-jobs.module';
import { DocumentsModule } from '@/modules/documents/documents.module';
import { EvalsService } from './evals.service';
import { EvalsController } from './evals.controller';

/**
 * Evals (FEATURE): versioned suites and cases stored as documents, pure
 * check-based scoring, golden-baseline regressions, and A/B experiments run
 * through ordinary agent jobs.
 */
@Module({
    imports: [DocumentsModule, forwardRef(() => AgentJobsModule)],
    controllers: [EvalsController],
    providers: [EvalsService],
    exports: [EvalsService],
})
export class EvalsModule {}
