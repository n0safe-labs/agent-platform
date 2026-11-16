import { Controller } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { auditContract } from '@agent-platform/api-contracts/modules/audit';
import { AuditService } from './audit.service';

/** Read-only: every member may inspect what was granted, called, changed and approved. */
@Controller()
export class AuditController {
    constructor(private readonly audit: AuditService) {}

    @Implement(auditContract.query)
    query() {
        return implement(auditContract.query).handler(async ({ input }) => await this.audit.query(input));
    }

    @Implement(auditContract.exportCsv)
    exportCsv() {
        return implement(auditContract.exportCsv).handler(async ({ input }) => await this.audit.exportCsv(input));
    }
}
