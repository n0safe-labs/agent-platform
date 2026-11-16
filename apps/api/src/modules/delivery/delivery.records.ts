import type { DocumentsService, DocumentView } from '@/modules/documents/documents.service';

/** Documents kept by the delivery features. They are records of what happened; no new tables, no migrations. */
export const SECURITY_FIX_KIND = 'delivery_security_fix';
export const READINESS_REPORT_KIND = 'delivery_readiness_report';
export const PREVIEW_KIND = 'delivery_preview';
export const ROLLBACK_PLAN_KIND = 'delivery_rollback_plan';
export const CHANGESET_KIND = 'delivery_changeset';

/** A record's document key is its stable external id (it survives versions); the row id does not. */
export const recordView = <T extends { id: string }>(document: DocumentView): T => ({ ...(document.data as unknown as T), id: document.key });

/** The stored data as-is (no identity), for reading before the next version is written. */
export const viewOf = <T>(document: DocumentView): T => document.data as unknown as T;

export async function findById(documents: DocumentsService, kind: string, id: string): Promise<DocumentView | null> {
    const rows = await documents.list(kind);
    return rows.find((row) => row.key === id) ?? null;
}

export const short = (value: string, max = 300): string => (value.length > max ? `${value.slice(0, max - 1)}…` : value);
