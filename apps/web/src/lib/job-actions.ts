/** Pure helpers behind the job failure/handoff actions: who is eligible, and what the assistant or fixer is told. No UI. */
import { handoffIdempotencyKey } from '@agent-platform/api-contracts';

export { handoffIdempotencyKey };

/** The states where "explain this failure" makes sense. CANCELLED is a decision, not a failure to diagnose. */
const EXPLAINABLE = ['FAILED', 'TIMED_OUT'];

export interface JobActionJob {
    id: string;
    state: string;
    role?: string | null;
    repositoryFullName?: string;
    sourceRef?: string;
    issueTitle?: string | null;
    failureKind?: string | null;
    failureMessage?: string | null;
    branchName?: string | null;
    pullRequestUrl?: string | null;
    agentProvider?: string | null;
    agentModel?: string | null;
    resultSummary?: string | null;
}

export interface ToolError {
    name: string;
    message: string;
}

export interface ExplainEvidence {
    /** Absolute link to the job page, so the assistant can read the events. */
    jobUrl?: string | null;
    /** The last failed tool calls, most recent first. */
    toolErrors?: ToolError[];
    /** The failure classification, when the observability API could build one. */
    autopsy?: { label?: string; confidence?: number; suggestedAction?: string; evidence?: string[] } | null;
}

export const canExplainFailure = (job: Pick<JobActionJob, 'state'>): boolean => EXPLAINABLE.includes(job.state);

/** A fixer takes an investigation that finished, or a job that failed; anything else has nothing to hand over. */
export const canHandOff = (job: Pick<JobActionJob, 'state' | 'role' | 'resultSummary'>): boolean =>
    canExplainFailure(job) || (job.state === 'SUCCEEDED' && job.role === 'investigator' && Boolean(job.resultSummary?.trim()));

/** The failed tool calls from a transcript, newest first. */
export function latestToolErrors(items: Array<{ kind: string; tool?: { name: string; isError?: boolean; output?: string } }>, limit = 5): ToolError[] {
    return items
        .filter((item) => item.kind === 'tool' && item.tool?.isError)
        .slice(-limit)
        .reverse()
        .map((item) => ({ name: item.tool?.name ?? 'tool', message: (item.tool?.output ?? '').trim() }));
}

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}…` : text);

/** What "Explain this failure" asks the assistant: the evidence first, then exactly what to answer. */
export function failureExplanationPrompt(job: JobActionJob, evidence: ExplainEvidence = {}): string {
    const provider = [job.agentProvider, job.agentModel].filter(Boolean).join(' · ');
    const errors = (evidence.toolErrors ?? []).filter((error) => error.name || error.message);
    const autopsy = evidence.autopsy;
    const lines = [
        'Explain precisely why this agent job failed, using the evidence below, and say what to change. Do not modify the repository.',
        '',
        `Failed job: ${evidence.jobUrl || job.id}`,
        `Repository: ${job.repositoryFullName ?? 'unknown'}`,
        job.issueTitle ? `Task: ${job.issueTitle}` : null,
        job.sourceRef ? `Reference: ${job.sourceRef}` : null,
        `Role: ${job.role ?? 'unknown'}`,
        `State: ${job.state}`,
        `Failure: ${[job.failureKind, job.failureMessage ? clip(job.failureMessage, 2000) : null].filter(Boolean).join(' — ') || 'no failure message recorded'}`,
        `Provider/model: ${provider || 'unknown'}`,
        job.branchName ? `Branch on failure: ${job.branchName}` : null,
        job.pullRequestUrl ? `Pull request: ${job.pullRequestUrl}` : null,
        ...(errors.length ? ['', 'Last tool errors (most recent first):', ...errors.map((error) => `- ${error.name || 'tool'}: ${clip(error.message || 'no output', 600)}`)] : []),
        ...(autopsy
            ? [
                  '',
                  `Autopsy: ${autopsy.label ?? 'unclassified'}${typeof autopsy.confidence === 'number' ? ` (${Math.round(autopsy.confidence * 100)}% confident)` : ''}`,
                  ...(autopsy.suggestedAction ? [`Suggested action: ${clip(autopsy.suggestedAction, 600)}`] : []),
                  ...(autopsy.evidence?.length ? ['Evidence:', ...autopsy.evidence.slice(0, 6).map((item) => `- ${clip(item, 300)}`)] : []),
              ]
            : []),
        '',
        'Answer with: (1) the root cause, (2) the evidence that supports it, (3) the smallest fix and how to verify it.',
        'If the evidence is not enough, say exactly what to inspect next instead of guessing.',
    ];
    return lines.filter((line): line is string => line !== null).join('\n');
}

/** The failure as one line, for "Copy failure". */
export function failureCopyText(job: JobActionJob, url?: string | null): string {
    const head = [job.state, job.failureKind].filter(Boolean).join(' · ');
    const message = job.failureMessage?.trim() || 'no failure message recorded';
    return [head, message, job.repositoryFullName, url || job.id].filter(Boolean).join('\n');
}
