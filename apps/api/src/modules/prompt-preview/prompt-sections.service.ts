import { Injectable } from '@nestjs/common';
import type { PromptSectionToggles } from '@agent-platform/api-contracts';
import { DEFAULT_PROMPT_SECTIONS, normalizeToggles } from './prompt-preview.logic';
import { PromptSectionsRepository } from './prompt-sections.repository';

/**
 * Which prompt sections a project keeps. Read before a job's prompt is assembled, so a section switched off is never
 * built (no extension call, no memory query, no environment render) and the prompt says plainly that it is off.
 */
@Injectable()
export class PromptSectionsService {
    constructor(private readonly repository: PromptSectionsRepository) {}

    async forScope(scope: string): Promise<PromptSectionToggles> {
        try {
            return normalizeToggles(await this.repository.read(scope));
        } catch {
            // A preview or a run never fails because the toggle store is unavailable: everything stays on.
            return { ...DEFAULT_PROMPT_SECTIONS };
        }
    }

    forJob(job: { sourcePlugin: string; sourceScope?: string | null; repositoryFullName: string }): Promise<PromptSectionToggles> {
        return this.forScope(`${job.sourcePlugin}:${job.sourceScope ?? job.repositoryFullName}`);
    }

    async save(scope: string, toggles: PromptSectionToggles, actor: string): Promise<PromptSectionToggles> {
        const normalized = normalizeToggles(toggles);
        await this.repository.write(scope, normalized, actor);
        return normalized;
    }
}
