import { oc } from '@orpc/contract';
import { z } from 'zod';

/**
 * Audit workspace: one query over grants, tool calls, policy (setting) changes and approval decisions, with a CSV
 * export. Read-only; every row keeps its source and a link to the job it belongs to.
 * Routes: /audit/*
 */
export const auditKindSchema = z.enum(['grant', 'tool-call', 'policy-change', 'approval']);
export type AuditKind = z.infer<typeof auditKindSchema>;

export const auditEntrySchema = z.object({
    id: z.string(),
    kind: auditKindSchema,
    at: z.string(),
    project: z.string(),
    jobId: z.string().nullable(),
    actor: z.string().nullable(),
    summary: z.string(),
    /** allowed | denied | needs-approval | granted | revoked | changed | approved | denied | pending ... */
    outcome: z.string().nullable(),
    detail: z.record(z.string(), z.unknown()),
});
export type AuditEntry = z.infer<typeof auditEntrySchema>;

const isoDate = z.string().trim().max(40).optional();

export const auditQuerySchema = z.object({
    kinds: z.array(auditKindSchema).max(4).optional(),
    project: z.string().trim().max(300).optional(),
    jobId: z.string().trim().max(80).optional(),
    actor: z.string().trim().max(200).optional(),
    /** Free text over the summary, actor and project. */
    q: z.string().trim().max(200).optional(),
    from: isoDate,
    to: isoDate,
    limit: z.coerce.number().int().min(1).max(200).default(50),
    offset: z.coerce.number().int().min(0).default(0),
});
export type AuditQuery = z.infer<typeof auditQuerySchema>;

export const auditOutputSchema = z.object({
    entries: z.array(auditEntrySchema),
    total: z.number().int().nonnegative(),
    counts: z.object({ grant: z.number().int(), 'tool-call': z.number().int(), 'policy-change': z.number().int(), approval: z.number().int() }),
});

export const auditExportOutputSchema = z.object({
    filename: z.string(),
    csv: z.string(),
    rows: z.number().int().nonnegative(),
});

export const auditContract = oc.tag('Audit').prefix('/audit').router({
    query: oc
        .route({ method: 'GET', path: '/query', summary: 'Grants, tool calls, policy changes and approvals with filters' })
        .input(auditQuerySchema)
        .output(auditOutputSchema),
    exportCsv: oc
        .route({ method: 'POST', path: '/export', summary: 'The same query as a CSV file (up to 5,000 rows)' })
        .input(auditQuerySchema.omit({ limit: true, offset: true }).extend({ limit: z.coerce.number().int().min(1).max(5_000).default(5_000) }))
        .output(auditExportOutputSchema),
});

export type AuditContract = typeof auditContract;
