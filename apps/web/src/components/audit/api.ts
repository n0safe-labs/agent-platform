import { apiBaseUrl } from '@/lib/api';
import type { AuditEntry, AuditQuery } from '@agent-platform/api-contracts/modules/audit';
import type { ProjectDigest } from '@agent-platform/api-contracts/modules/notifications';
import type { RunbookInput, RunbookView } from '@agent-platform/api-contracts/modules/runbooks';

/**
 * The new workspaces are not in the generated contract router yet (registration is owned elsewhere), so these pages
 * call their routes directly. Typed shapes still come from the contract files.
 */
async function call<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetch(`${apiBaseUrl}${path}`, { credentials: 'include', ...init });
    if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { message?: string };
        throw new Error(body.message ?? `${path} failed (${response.status})`);
    }
    return (await response.json()) as T;
}

const post = <T,>(path: string, body: unknown): Promise<T> => call<T>(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

const queryString = (values: Record<string, string | number | string[] | undefined>): string => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(values)) {
        if (value === undefined || value === '') continue;
        if (Array.isArray(value)) {
            for (const item of value) params.append(key, item);
        } else params.set(key, String(value));
    }
    const text = params.toString();
    return text ? `?${text}` : '';
};

export interface AuditResult {
    entries: AuditEntry[];
    total: number;
    counts: Record<AuditEntry['kind'], number>;
}

export const fetchAudit = (query: AuditQuery): Promise<AuditResult> =>
    call<AuditResult>(
        `/audit/query${queryString({
            kinds: query.kinds,
            project: query.project,
            jobId: query.jobId,
            actor: query.actor,
            q: query.q,
            from: query.from,
            to: query.to,
            limit: query.limit,
            offset: query.offset,
        })}`,
    );

export const exportAudit = (query: Omit<AuditQuery, 'limit' | 'offset'> & { limit?: number }): Promise<{ filename: string; csv: string; rows: number }> =>
    post('/audit/export', query);

export interface DigestResult {
    digests: ProjectDigest[];
    generatedAt: string;
    totals: { approvals: number; failures: number; projects: number };
    webhook: { configured: boolean };
}

export const fetchDigests = (input: { sinceHours: number; project?: string }): Promise<DigestResult> =>
    call<DigestResult>(`/notifications/digests${queryString({ sinceHours: input.sinceHours, project: input.project })}`);

export const sendDigests = (input: { sinceHours: number; project?: string }): Promise<{ sent: number; errors: string[] }> => post('/notifications/notify', input);

export const fetchRunbooks = (scope?: string): Promise<{ runbooks: RunbookView[]; problems: string[] }> =>
    call(`/runbooks/list${queryString({ scope })}`);

export const fetchRunbook = (key: string, scope: string): Promise<{ runbook: RunbookView }> => call(`/runbooks/get${queryString({ key, scope })}`);

export const saveRunbook = (input: RunbookInput): Promise<{ runbook: RunbookView }> => post('/runbooks/save', input);

export const removeRunbook = (key: string, scope: string): Promise<{ removed: number }> => post('/runbooks/remove', { key, scope });

export const runRunbook = (input: { key: string; scope: string; variables: Record<string, string>; confirmed: boolean }): Promise<{ jobId: string; created: boolean; rendered: string }> =>
    post('/runbooks/run', input);
