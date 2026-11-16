import { Module } from '@nestjs/common';
import { AuditController } from './audit.controller';
import { AuditRepository } from './audit.repository';
import { AuditService } from './audit.service';

/**
 * Audit workspace (FEATURE): one query and CSV export over grants, tool calls, policy changes and approvals.
 * Registration lives in app.module (owned elsewhere).
 */
@Module({
    controllers: [AuditController],
    providers: [AuditRepository, AuditService],
    exports: [AuditService],
})
export class AuditModule {}
