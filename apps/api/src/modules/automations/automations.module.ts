import { Module } from '@nestjs/common';
import { AgentJobsModule } from '@/modules/agent-jobs/agent-jobs.module';
import { ActionsModule } from '@/modules/actions/actions.module';
import { DocumentsModule } from '@/modules/documents/documents.module';
import { PlaybooksModule } from '@/modules/playbooks/playbooks.module';
import { AUTOMATION_EVENTS } from './automation-events';
import { AutomationsController } from './automations.controller';
import { AutomationsRunner } from './automations.runner';
import { AutomationsService } from './automations.service';

/**
 * Automations (FEATURE): event-driven rules that run an action or a playbook. Rules live in versioned `automation`
 * documents and each decision in an `automation-run` document, so neither needs a table or a migration.
 */
@Module({
    imports: [AgentJobsModule, ActionsModule, DocumentsModule, PlaybooksModule],
    controllers: [AutomationsController],
    providers: [AutomationsService, AutomationsRunner, { provide: AUTOMATION_EVENTS, useExisting: AutomationsService }],
    exports: [AutomationsService, AUTOMATION_EVENTS],
})
export class AutomationsModule {}
