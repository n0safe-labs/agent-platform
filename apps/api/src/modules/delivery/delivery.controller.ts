import { Controller } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { deliveryContract } from '@agent-platform/api-contracts/modules/delivery';
import { actorLabel } from '@/core/auth/principal';
import { ChangesetsService, PreviewEnvironmentsService, ReleaseReadinessService, RollbackVerificationService, SecurityFixesService } from './delivery.services';

/**
 * Delivery: security fixes, release gates, pull-request previews, rollback rehearsals and multi-repository changesets.
 * Reads are open to members; starting work is an ordinary job and therefore follows the same session rules as any job.
 */
@Controller()
export class DeliveryController {
    constructor(
        private readonly securityFixes: SecurityFixesService,
        private readonly readiness: ReleaseReadinessService,
        private readonly previews: PreviewEnvironmentsService,
        private readonly rollbacks: RollbackVerificationService,
        private readonly changesets: ChangesetsService,
    ) {}

    @Implement(deliveryContract.listSecurityFixes)
    listSecurityFixes() {
        return implement(deliveryContract.listSecurityFixes).handler(async () => ({ fixes: await this.securityFixes.list() }));
    }

    @Implement(deliveryContract.createSecurityFix)
    createSecurityFix() {
        return implement(deliveryContract.createSecurityFix).handler(async ({ input }) => await this.securityFixes.create(input, actorLabel()));
    }

    @Implement(deliveryContract.listReadiness)
    listReadiness() {
        return implement(deliveryContract.listReadiness).handler(async ({ input }) => ({ reports: await this.readiness.list(input.limit) }));
    }

    @Implement(deliveryContract.evaluateReadiness)
    evaluateReadiness() {
        return implement(deliveryContract.evaluateReadiness).handler(async ({ input }) => ({ report: await this.readiness.evaluate(input) }));
    }

    @Implement(deliveryContract.listPreviews)
    listPreviews() {
        return implement(deliveryContract.listPreviews).handler(async ({ input }) => ({ previews: await this.previews.list(input.repository) }));
    }

    @Implement(deliveryContract.attachPreview)
    attachPreview() {
        return implement(deliveryContract.attachPreview).handler(async ({ input }) => ({ preview: await this.previews.attach(input, actorLabel()) }));
    }

    @Implement(deliveryContract.checkPreview)
    checkPreview() {
        return implement(deliveryContract.checkPreview).handler(async ({ input }) => ({ preview: await this.previews.check(input.id) }));
    }

    @Implement(deliveryContract.listRollbacks)
    listRollbacks() {
        return implement(deliveryContract.listRollbacks).handler(async () => ({ plans: await this.rollbacks.list() }));
    }

    @Implement(deliveryContract.planRollback)
    planRollback() {
        return implement(deliveryContract.planRollback).handler(async ({ input }) => ({ plan: await this.rollbacks.plan(input, actorLabel()) }));
    }

    @Implement(deliveryContract.reportRollback)
    reportRollback() {
        return implement(deliveryContract.reportRollback).handler(async ({ input }) => ({ plan: await this.rollbacks.report(input.id, input.assertions) }));
    }

    @Implement(deliveryContract.listChangesets)
    listChangesets() {
        return implement(deliveryContract.listChangesets).handler(async () => ({ changesets: await this.changesets.list() }));
    }

    @Implement(deliveryContract.proposeChangeset)
    proposeChangeset() {
        return implement(deliveryContract.proposeChangeset).handler(async ({ input }) => ({ changeset: await this.changesets.propose(input, actorLabel()) }));
    }

    @Implement(deliveryContract.publishChangeset)
    publishChangeset() {
        return implement(deliveryContract.publishChangeset).handler(async ({ input }) => ({ changeset: await this.changesets.publish(input) }));
    }
}
