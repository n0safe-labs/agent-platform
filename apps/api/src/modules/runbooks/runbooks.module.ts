import { Module } from '@nestjs/common';
import { AgentJobsModule } from '@/modules/agent-jobs/agent-jobs.module';
import { DocumentsModule } from '@/modules/documents/documents.module';
import { RunbooksController } from './runbooks.controller';
import { RunbooksService } from './runbooks.service';

/**
 * Runbooks (FEATURE): versioned executable instructions stored as documents, with required variables, a confirmation
 * and one supervised job per run. Registration lives in app.module (owned elsewhere).
 */
@Module({
    imports: [DocumentsModule, AgentJobsModule],
    controllers: [RunbooksController],
    providers: [RunbooksService],
    exports: [RunbooksService],
})
export class RunbooksModule {}
