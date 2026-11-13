import { Injectable, Logger } from '@nestjs/common';
import { sanitizeError } from '@/core/agent-runtime/utils/redaction';
import { projectOf } from './access';
import { ExtensionEventsService } from './extension-events.service';
import { ExtensionsRepository } from './extensions.repository';
import { aggregateUsage } from './usage-aggregate';

/** The ledger of how agent features are used. Recording never throws and never blocks the feature. */
@Injectable()
export class UsageService {
    private readonly logger = new Logger(UsageService.name);

    constructor(
        private readonly repo: ExtensionsRepository,
        private readonly events: ExtensionEventsService,
    ) {}

    async record(feature: string, job: { id?: string; sourcePlugin: string; sourceScope?: string | null; repositoryFullName: string }, detail?: string): Promise<void> {
        const project = projectOf(job);
        try {
            await this.repo.bumpUsage({ feature, project, jobId: job.id ?? null });
        } catch (error) {
            this.logger.warn(`Could not count "${feature}": ${sanitizeError(error)}`);
        }
        this.events.emit({ type: 'feature.used', at: new Date().toISOString(), jobId: job.id ?? '', project, feature, ...(detail ? { detail } : {}) });
    }

    async usage() {
        return aggregateUsage(await this.repo.usageRows());
    }
}
