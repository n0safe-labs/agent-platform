import { apiBaseUrl } from '@/lib/api';

/** Plain REST calls to /delivery/*: the page works without the generated contract (registered separately). */
export interface SecurityFix {
    id: string;
    repository: string;
    alertSource: 'dependabot' | 'code_scanning' | 'secret_scanning';
    alertNumber: number;
    title: string;
    severity: 'critical' | 'high' | 'medium' | 'low' | 'unknown';
    url: string | null;
    jobId: string | null;
    checklist: Array<{ item: string; done: boolean }>;
    createdAt: string;
}

export interface ReadinessCheck {
    id: 'evaluations' | 'checks' | 'approvals' | 'incidents' | 'preview';
    label: string;
    status: 'pass' | 'block' | 'skip';
    detail: string;
    evidence: string | null;
}

export interface ReadinessReport {
    id: string;
    repository: string;
    ref: string | null;
    pullRequest: number | null;
    verdict: 'pass' | 'block';
    checks: ReadinessCheck[];
    createdAt: string;
}

export interface Preview {
    id: string;
    repository: string;
    pullRequest: number;
    ref: string | null;
    jobId: string | null;
    url: string;
    environmentId: string | null;
    health: 'unknown' | 'healthy' | 'unreachable' | 'unsafe';
    healthDetail: string;
    checkedAt: string | null;
    createdAt: string;
}

export interface RollbackPlan {
    id: string;
    repository: string;
    environment: string | null;
    baseRef: string | null;
    fromVersion: string | null;
    toVersion: string | null;
    jobId: string | null;
    steps: Array<{ order: number; name: string; detail: string; assertion: string }>;
    verdict: 'pending' | 'pass' | 'block';
    assertions: Array<{ name: string; status: 'pass' | 'fail' | 'skipped'; detail: string; evidence?: string }>;
    createdAt: string;
}

export type RepoStatus = 'pending' | 'published' | 'failed' | 'skipped' | 'blocked';

export interface Changeset {
    id: string;
    title: string;
    jobId: string | null;
    state: 'proposed' | 'partial' | 'published' | 'failed';
    repositories: Array<{ repository: string; dependsOn: string[]; order: number; status: RepoStatus; pullRequestUrl: string | null; error: string | null }>;
    createdAt: string;
}

async function call<T>(path: string, init?: { method?: 'GET' | 'POST'; body?: unknown }): Promise<T> {
    const response = await fetch(`${apiBaseUrl}/delivery${path}`, {
        method: init?.method ?? 'GET',
        credentials: 'include',
        headers: init?.body === undefined ? undefined : { 'content-type': 'application/json' },
        body: init?.body === undefined ? undefined : JSON.stringify(init.body),
    });
    const payload = (await response.json().catch(() => ({}))) as T & { message?: string };
    if (!response.ok) throw new Error(payload.message ?? `Request failed (${response.status})`);
    return payload;
}

export const deliveryApi = {
    securityFixes: () => call<{ fixes: SecurityFix[] }>('/security-fix'),
    createSecurityFix: (body: { repository: string; alertSource: SecurityFix['alertSource']; alertNumber: number }) => call<{ fix: SecurityFix; created: boolean }>('/security-fix', { method: 'POST', body }),
    readiness: (limit = 20) => call<{ reports: ReadinessReport[] }>(`/readiness?limit=${limit}`),
    evaluateReadiness: (body: Record<string, unknown>) => call<{ report: ReadinessReport }>('/readiness', { method: 'POST', body }),
    previews: (repository?: string) => call<{ previews: Preview[] }>(`/preview${repository ? `?repository=${encodeURIComponent(repository)}` : ''}`),
    attachPreview: (body: { repository: string; pullRequest: number; url?: string; jobId?: string; resolve?: boolean }) => call<{ preview: Preview }>('/preview', { method: 'POST', body }),
    checkPreview: (id: string) => call<{ preview: Preview }>('/preview/check', { method: 'POST', body: { id } }),
    rollbacks: () => call<{ plans: RollbackPlan[] }>('/rollback'),
    planRollback: (body: Record<string, unknown>) => call<{ plan: RollbackPlan }>('/rollback', { method: 'POST', body }),
    reportRollback: (id: string, assertions: RollbackPlan['assertions']) => call<{ plan: RollbackPlan }>('/rollback/report', { method: 'POST', body: { id, assertions } }),
    changesets: () => call<{ changesets: Changeset[] }>('/changesets'),
    proposeChangeset: (body: Record<string, unknown>) => call<{ changeset: Changeset }>('/changesets', { method: 'POST', body }),
    publishChangeset: (body: { id: string; repository: string; status: 'published' | 'failed' | 'skipped'; pullRequestUrl?: string; error?: string }) =>
        call<{ changeset: Changeset }>('/changesets/publish', { method: 'POST', body }),
};
