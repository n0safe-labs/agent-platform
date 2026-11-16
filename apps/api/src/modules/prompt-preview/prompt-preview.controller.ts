import { Controller } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { promptPreviewContract } from '@agent-platform/api-contracts';
import { actorLabel } from '@/core/auth/principal';
import { PromptPreviewService } from './prompt-preview.service';
import { PromptSectionsService } from './prompt-sections.service';

/** Read-only preview except the section toggles: any member reads, a writer changes what their project keeps. */
@Controller()
export class PromptPreviewController {
    constructor(
        private readonly preview: PromptPreviewService,
        private readonly sections: PromptSectionsService,
    ) {}

    @Implement(promptPreviewContract.forJob)
    forJob() {
        return implement(promptPreviewContract.forJob).handler(async ({ input }) => await this.preview.forJob(input.jobId));
    }

    @Implement(promptPreviewContract.preview)
    forInput() {
        return implement(promptPreviewContract.preview).handler(async ({ input }) => await this.preview.preview(input));
    }

    @Implement(promptPreviewContract.sections)
    sectionsFor() {
        return implement(promptPreviewContract.sections).handler(async ({ input }) => ({ scope: input.scope, toggles: await this.sections.forScope(input.scope) }));
    }

    @Implement(promptPreviewContract.setSections)
    setSections() {
        return implement(promptPreviewContract.setSections).handler(async ({ input }) => ({ scope: input.scope, toggles: await this.sections.save(input.scope, input.toggles, actorLabel()) }));
    }
}
