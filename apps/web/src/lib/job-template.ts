/**
 * Job templates: the fields worth repeating from a finished job (repository, item, prompt, harness/provider, role) and a
 * stable idempotency key so a double-click cannot start the same re-run twice. Pure.
 */
import { TERMINAL_STATES } from './format';

export type TemplateSource = {
    id: string;
    state: string;
    issueNumber: number;
    issueTitle?: string | null;
    issueUrl?: string | null;
    repositoryFullName: string;
    prompt?: string | null;
    agentProvider?: string | null;
    role?: string | null;
    targetType?: string | null;
    baseRef?: string | null;
    priority?: number;
};

export type JobTemplate = {
    repositoryFullName: string;
    issueNumber: number;
    issueTitle: string;
    issueUrl: string;
    /** The instructions the source job ran with; editable before creating. */
    prompt: string;
    /** The agent harness/provider the source job used. */
    agentProvider: string;
    role: 'issue_solver' | 'code_reviewer' | 'issue_triage' | 'qa_tester' | 'investigator';
    targetType: 'issue' | 'pull_request';
    baseRef: string;
    priority: number;
};

const ROLES = ['issue_solver', 'code_reviewer', 'issue_triage', 'qa_tester', 'investigator'] as const;
const roleOf = (value: string | null | undefined): JobTemplate['role'] => (ROLES as readonly string[]).includes(value ?? '') ? (value as JobTemplate['role']) : 'issue_solver';

/** Only a finished job is a template: a running one still has no result worth repeating. */
export const canTemplate = (job: Pick<TemplateSource, 'state'>): boolean => TERMINAL_STATES.includes(job.state);

/** The prefilled payload, or null when the source cannot be turned into a manual job. */
export function templateFromJob(job: TemplateSource): JobTemplate | null {
    if (!canTemplate(job) || !Number.isInteger(job.issueNumber) || job.issueNumber <= 0 || !job.repositoryFullName) return null;
    return {
        repositoryFullName: job.repositoryFullName,
        issueNumber: job.issueNumber,
        issueTitle: (job.issueTitle ?? '').slice(0, 500),
        issueUrl: job.issueUrl ?? '',
        prompt: (job.prompt ?? '').slice(0, 20_000),
        agentProvider: (job.agentProvider ?? '').slice(0, 64),
        role: roleOf(job.role),
        targetType: job.targetType === 'pull_request' ? 'pull_request' : 'issue',
        baseRef: (job.baseRef ?? '').slice(0, 255),
        priority: Number.isFinite(job.priority) ? Math.max(-1000, Math.min(1000, Math.trunc(job.priority!))) : 0,
    };
}

/** FNV-1a over the template: the same source and the same edits give the same key, so retries dedupe. */
export function templateIdempotencyKey(sourceJobId: string, template: JobTemplate): string {
    const text = [sourceJobId, template.repositoryFullName, template.issueNumber, template.targetType, template.agentProvider, template.role, template.prompt].join('\u0000');
    let hash = 0x811c9dc5;
    for (let index = 0; index < text.length; index += 1) {
        hash ^= text.charCodeAt(index);
        hash = Math.imul(hash, 0x01000193);
    }
    return `job-template-${sourceJobId.slice(0, 40)}-${(hash >>> 0).toString(16)}`;
}

export type JobCreatePayload = {
    platform?: string;
    repositoryFullName: string;
    issueNumber: number;
    targetType: 'issue' | 'pull_request';
    issueTitle?: string;
    issueUrl?: string;
    baseRef?: string;
    prompt?: string;
    agentProvider?: string;
    role: JobTemplate['role'];
    priority: number;
    idempotencyKey: string;
};

/** The contract input, with empty optional values omitted instead of sent as blanks. */
export function templateCreatePayload(sourceJobId: string, template: JobTemplate): JobCreatePayload {
    return {
        repositoryFullName: template.repositoryFullName,
        issueNumber: template.issueNumber,
        targetType: template.targetType,
        role: template.role,
        priority: template.priority,
        idempotencyKey: templateIdempotencyKey(sourceJobId, template),
        ...(template.issueTitle ? { issueTitle: template.issueTitle } : {}),
        ...(template.issueUrl ? { issueUrl: template.issueUrl } : {}),
        ...(template.baseRef ? { baseRef: template.baseRef } : {}),
        ...(template.prompt ? { prompt: template.prompt } : {}),
        ...(template.agentProvider ? { agentProvider: template.agentProvider } : {}),
    };
}
