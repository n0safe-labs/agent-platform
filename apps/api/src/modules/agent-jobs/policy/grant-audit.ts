import { describeCapability, type CapabilityPayload } from '../utils/capability-requests';

/**
 * Audit rows for capability grants. A grant is active until its expiry, and a revoked grant keeps its row (with `revokedAt` in
 * the payload) so the export can show what was withdrawn and by whom. Pure, so the CSV format is unit tested.
 */

export type GrantStatus = 'active' | 'expired' | 'revoked';

export interface GrantAuditRow {
    id: string;
    scope: string;
    jobId: string | null;
    kind: string;
    payload: Record<string, unknown>;
    grantedBy: string;
    expiresAt: Date | string | null;
    createdAt: Date | string;
}

const dateOf = (value: Date | string | null | undefined): Date | null => {
    if (!value) return null;
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
};

export function grantStatus(row: Pick<GrantAuditRow, 'payload' | 'expiresAt'>, now = new Date()): GrantStatus {
    const revokedAt = (row.payload as { revokedAt?: unknown }).revokedAt;
    if (typeof revokedAt === 'string' && revokedAt) return 'revoked';
    const expiresAt = dateOf(row.expiresAt);
    return expiresAt && expiresAt <= now ? 'expired' : 'active';
}

const csvCell = (value: unknown): string => {
    const text = String(value ?? '');
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

/** Active, expired and revoked grants as CSV, oldest first. */
export function grantsCsv(rows: ReadonlyArray<GrantAuditRow>, now = new Date()): string {
    const header = 'id,status,kind,scope,job_id,subject,granted_by,expires_at,created_at,revoked_at,revoked_by';
    const lines = [...rows]
        .sort((a, b) => (dateOf(a.createdAt)?.getTime() ?? 0) - (dateOf(b.createdAt)?.getTime() ?? 0))
        .map((row) => {
            const payload = row.payload as CapabilityPayload & { revokedAt?: string; revokedBy?: string };
            return [
                row.id,
                grantStatus(row, now),
                row.kind,
                row.scope,
                row.jobId ?? '',
                describeCapability(row.kind, payload),
                row.grantedBy,
                dateOf(row.expiresAt)?.toISOString() ?? '',
                dateOf(row.createdAt)?.toISOString() ?? '',
                payload.revokedAt ?? '',
                payload.revokedBy ?? '',
            ]
                .map(csvCell)
                .join(',');
        });
    return [header, ...lines].join('\n') + '\n';
}
