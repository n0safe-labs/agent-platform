import { Injectable, Logger } from '@nestjs/common';
import { sanitizeError } from '@/core/agent-runtime/utils/redaction';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { mayServeJob, projectOf, type JobLike } from './access';
import { ExtensionsService } from './extensions.service';
import { cap, withTimeout } from './util';

export const PROMPT_TEXT_MAX_CHARS = 1_500;
export const PROMPT_TIMEOUT_MS = 3_000;

/** Text extensions with the `prompt` permission add to a job's instructions. */
@Injectable()
export class PromptContextService {
    private readonly logger = new Logger(PromptContextService.name);

    constructor(
        private readonly extensions: ExtensionsService,
        private readonly registry: PluginRegistry,
    ) {}

    async forJob(job: JobLike & { id: string; role: string; repositoryFullName: string }): Promise<Array<{ extension: string; text: string }>> {
        const project = projectOf(job);
        const results = await Promise.all(
            this.extensions.extensions().map(async (plugin): Promise<{ extension: string; text: string } | null> => {
                const id = plugin.manifest.id;
                if (!plugin.promptContext) return null;
                try {
                    const [enabled, access] = await Promise.all([this.registry.isEnabled(id), this.extensions.access(id)]);
                    const effective = await this.extensions.effective(plugin, access);
                    if (!effective.includes('prompt') || !mayServeJob({ effective, enabled, access, job: { role: job.role, project } })) return null;
                    const ctx = await this.extensions.context(plugin, access);
                    const text = await withTimeout(() => plugin.promptContext!(ctx, { jobId: job.id, role: job.role, project, repository: job.repositoryFullName }), PROMPT_TIMEOUT_MS, 'promptContext()');
                    const trimmed = typeof text === 'string' ? text.trim() : '';
                    return trimmed ? { extension: id, text: cap(trimmed, PROMPT_TEXT_MAX_CHARS) } : null;
                } catch (error) {
                    this.logger.warn(`Extension "${id}" gave no prompt text: ${sanitizeError(error)}`);
                    return null;
                }
            }),
        );
        return results.filter((entry): entry is { extension: string; text: string } => entry !== null);
    }
}
