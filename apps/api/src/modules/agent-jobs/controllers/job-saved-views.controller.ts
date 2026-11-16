import { Controller } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import {
    jobSavedViewCreateContract,
    jobSavedViewRemoveContract,
    jobSavedViewsListContract,
    jobSavedViewUpdateContract,
} from '@agent-platform/api-contracts';
import { actorLabel, currentPrincipal } from '@/core/auth/principal';
import { JobSavedViewsService } from '../services/job-saved-views.service';

const isAdmin = () => currentPrincipal()?.role === 'admin';

/** Saved job views. Every member sees shared views and their own; only the owner or an administrator changes one. */
@Controller()
export class JobSavedViewsController {
    constructor(private readonly views: JobSavedViewsService) {}

    @Implement(jobSavedViewsListContract)
    list() {
        return implement(jobSavedViewsListContract).handler(async () => ({ views: await this.views.list(actorLabel(), isAdmin()) }));
    }

    @Implement(jobSavedViewCreateContract)
    create() {
        return implement(jobSavedViewCreateContract).handler(async ({ input }) => ({ view: await this.views.create(input, actorLabel()) }));
    }

    @Implement(jobSavedViewUpdateContract)
    update() {
        return implement(jobSavedViewUpdateContract).handler(async ({ input }) => {
            const { id, ...rest } = input;
            return { view: await this.views.update(id, rest, actorLabel(), isAdmin()) };
        });
    }

    @Implement(jobSavedViewRemoveContract)
    remove() {
        return implement(jobSavedViewRemoveContract).handler(async ({ input }) => ({ removed: await this.views.remove(input.id, actorLabel(), isAdmin()) }));
    }
}
