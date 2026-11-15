import { Controller } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { documentsContract } from '@agent-platform/api-contracts';
import { DocumentsService } from './documents.service';

/** Editable, versioned definitions used by harnesses, workflows, skills, prompts and evaluations. */
@Controller()
export class DocumentsController {
    constructor(private readonly documents: DocumentsService) {}

    @Implement(documentsContract.list)
    list() {
        return implement(documentsContract.list).handler(async ({ input }) => ({ documents: await this.documents.list(input.kind, input.scope) }));
    }

    @Implement(documentsContract.get)
    get() {
        return implement(documentsContract.get).handler(async ({ input }) => ({ document: await this.documents.get(input.kind, input.scope, input.key, input.version) }));
    }

    @Implement(documentsContract.versions)
    versions() {
        return implement(documentsContract.versions).handler(async ({ input }) => ({ documents: await this.documents.versions(input.kind, input.scope, input.key) }));
    }

    @Implement(documentsContract.put)
    put() {
        return implement(documentsContract.put).handler(async ({ input }) => ({ document: await this.documents.put(input.kind, input.scope, input.key, input.data) }));
    }

    @Implement(documentsContract.remove)
    remove() {
        return implement(documentsContract.remove).handler(async ({ input }) => ({ removed: await this.documents.remove(input.kind, input.scope, input.key) }));
    }
}
