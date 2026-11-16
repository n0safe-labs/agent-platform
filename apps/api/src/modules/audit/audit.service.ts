import { Injectable } from '@nestjs/common';
import type { AuditQuery } from '@agent-platform/api-contracts/modules/audit';
import { auditCsv, auditFilename, queryAudit } from './audit-query';
import { AuditRepository } from './audit.repository';

/** Read-only audit queries. The source limit is per table; the pure query then filters and pages the merge. */
@Injectable()
export class AuditService {
    constructor(private readonly repository: AuditRepository) {}

    async query(input: AuditQuery) {
        return queryAudit(await this.repository.all(Math.min(5_000, input.offset + input.limit + 100)), input);
    }

    async exportCsv(input: Omit<AuditQuery, 'limit' | 'offset'> & { limit: number }) {
        const result = queryAudit(await this.repository.all(input.limit), { ...input, offset: 0, limit: input.limit });
        return { filename: auditFilename(), csv: auditCsv(result.entries), rows: result.entries.length };
    }
}
