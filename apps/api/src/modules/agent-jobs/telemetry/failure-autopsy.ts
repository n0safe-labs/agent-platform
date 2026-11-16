/**
 * Failure autopsy: names the most likely cause from the recorded failure and the last events, says how sure it is,
 * suggests one next action and ranks similar past failures. Pure: the caller passes the job, its events and candidates.
 */

export type AutopsyCategory =
    | 'infrastructure'
    | 'provisioning'
    | 'timeout'
    | 'provider_auth'
    | 'provider_quota'
    | 'agent_loop'
    | 'validation'
    | 'publication'
    | 'cancelled'
    | 'unknown';

export interface AutopsyEvent {
    type: string;
    level?: string | null;
    message?: string | null;
    payload?: Record<string, unknown> | null;
    at?: string | number | null;
}

export interface AutopsyJob {
    id: string;
    state: string;
    failureKind?: string | null;
    failureMessage?: string | null;
    repositoryFullName: string;
    role: string;
    agentProvider?: string | null;
    agentModel?: string | null;
    attempts?: number | null;
    timeoutSeconds?: number | null;
    durationMs?: number | null;
}

export interface SimilarFailure {
    jobId: string;
    repositoryFullName: string;
    role: string;
    failureKind: string | null;
    failureMessage: string | null;
    createdAt: string;
    category: AutopsyCategory;
    score: number;
}

export interface FailureAutopsy {
    jobId: string;
    category: AutopsyCategory;
    label: string;
    confidence: number;
    evidence: string[];
    suggestedAction: string;
    retriable: boolean;
    similar: SimilarFailure[];
}

interface Rule {
    category: AutopsyCategory;
    label: string;
    action: string;
    retriable: boolean;
    kinds?: readonly string[];
    pattern: RegExp;
}

/** Ordered: the first matching rule wins, so the more specific infrastructure signals precede a generic timeout. */
const RULES: readonly Rule[] = [
    {
        category: 'infrastructure',
        label: 'Agent host or container failed',
        action: 'Check the worker host and the container logs, then retry once the host is healthy.',
        retriable: true,
        kinds: ['agent_host_unreachable', 'infrastructure_failure'],
        pattern: /host unreachable|container exited|no route to host|connection refused|econnrefused|out of memory|oom/i,
    },
    {
        category: 'provisioning',
        label: 'Worker could not start',
        action: 'Check the image, workspace seed and resource limits, then retry.',
        retriable: true,
        kinds: ['provisioning_failure'],
        pattern: /provision|image pull|workspace seed|checkout failed|resource limit/i,
    },
    {
        category: 'provider_auth',
        label: 'AI provider authentication failed',
        action: 'Reconnect or rotate the provider credentials for this project.',
        retriable: false,
        pattern: /unauthori[sz]ed|forbidden|invalid api key|token expired|401|403|authentication/i,
    },
    {
        category: 'provider_quota',
        label: 'AI provider quota or rate limit',
        action: 'Wait for the quota window or raise the provider limit, then retry.',
        retriable: true,
        pattern: /rate limit|quota|too many requests|429|insufficient_quota/i,
    },
    {
        category: 'timeout',
        label: 'The job ran out of time',
        action: 'Retry with a longer timeout or split the task into smaller jobs.',
        retriable: true,
        kinds: ['timeout'],
        pattern: /timed out|timeout|deadline exceeded/i,
    },
    {
        category: 'agent_loop',
        label: 'The agent got stuck',
        action: 'Steer or replay from the last good checkpoint with a narrower instruction.',
        retriable: true,
        pattern: /tool loop|repeated the same|no progress|stuck|context length|token limit/i,
    },
    {
        category: 'validation',
        label: 'The result failed validation',
        action: 'Read the validation findings and replay with feedback for the failing check.',
        retriable: true,
        kinds: ['artifact_rejected'],
        pattern: /validation|artifact rejected|failing check|test failed|checks failed/i,
    },
    {
        category: 'publication',
        label: 'The result could not be published',
        action: 'Check the branch, pull-request and token permissions, then retry.',
        retriable: true,
        kinds: ['publication_failure'],
        pattern: /publish|push rejected|pull request|merge conflict|permission denied/i,
    },
    {
        category: 'cancelled',
        label: 'The run was cancelled',
        action: 'Replay from the same task if the work is still wanted.',
        retriable: true,
        kinds: ['cancelled'],
        pattern: /cancelled by|cancelled/i,
    },
];

const CATEGORY_OF_KIND: Record<string, AutopsyCategory> = {
    agent_failure: 'unknown',
    controller_restart: 'infrastructure',
};

const LABELS: Record<AutopsyCategory, string> = {
    infrastructure: 'Infrastructure',
    provisioning: 'Worker start',
    timeout: 'Timeout',
    provider_auth: 'Provider credentials',
    provider_quota: 'Provider quota',
    agent_loop: 'Agent stuck',
    validation: 'Validation',
    publication: 'Publication',
    cancelled: 'Cancelled',
    unknown: 'Unclassified',
};

const clip = (value: string, max: number): string => (value.length > max ? `${value.slice(0, max - 1)}…` : value);
const words = (value: string | null | undefined): Set<string> =>
    new Set((value ?? '').toLowerCase().match(/[a-z0-9_]{3,}/g)?.filter((word) => !['the', 'and', 'for', 'with', 'from', 'this', 'that', 'job', 'failed'].includes(word)) ?? []);

const textOf = (event: AutopsyEvent): string =>
    [event.type, event.message, event.payload && JSON.stringify(event.payload)].filter(Boolean).join(' ');

const classifyText = (text: string): Rule | null => RULES.find((rule) => rule.pattern.test(text) || (rule.kinds ?? []).some((kind) => text.includes(kind))) ?? null;

/** The failure kind is the strongest signal; events explain it and can override a generic `agent_failure`. */
export const classifyFailure = (job: AutopsyJob, events: readonly AutopsyEvent[] = []): { category: AutopsyCategory; confidence: number; evidence: string[] } => {
    const evidence: string[] = [];
    const kind = job.failureKind?.trim() ?? '';
    const direct = RULES.find((rule) => (rule.kinds ?? []).includes(kind));
    const message = `${job.failureMessage ?? ''} ${kind}`.trim();
    const fromMessage = classifyText(message);
    const errorEvents = events.filter((event) => event.level === 'error' || event.level === 'warn').slice(-20);
    const fromEvents = errorEvents.map((event) => ({ event, rule: classifyText(textOf(event)) })).find((entry) => entry.rule) ?? null;

    const chosen = direct ?? fromMessage ?? fromEvents?.rule ?? null;
    let confidence = chosen ? 0.45 : 0.2;
    if (direct && chosen === direct) {
        confidence += 0.3;
        evidence.push(`Failure kind is ${kind}.`);
    } else if (fromMessage && chosen === fromMessage) {
        confidence += 0.2;
    }
    if (fromEvents?.rule === chosen) {
        confidence += 0.15;
        evidence.push(`Event ${fromEvents.event.type}: ${clip(fromEvents.event.message ?? 'no message', 160)}`);
    }
    if (job.failureMessage) evidence.push(clip(job.failureMessage, 240));
    if (job.attempts && job.attempts > 1) {
        confidence += 0.05;
        evidence.push(`Attempt ${job.attempts} of the run failed the same way.`);
    }
    if (!chosen && kind) evidence.push(`Failure kind ${kind} has no specific pattern yet.`);
    return {
        category: chosen?.category ?? CATEGORY_OF_KIND[kind] ?? 'unknown',
        confidence: Math.min(0.95, Math.round(confidence * 100) / 100),
        evidence: [...new Set(evidence)].slice(0, 5),
    };
};

/** Jaccard overlap of the message words: short, stable and good enough to surface a known failure. */
export const similarityScore = (job: AutopsyJob, candidate: Pick<AutopsyJob, 'failureKind' | 'failureMessage' | 'repositoryFullName' | 'role'>): number => {
    let score = 0;
    if (candidate.failureKind && candidate.failureKind === job.failureKind) score += 2;
    if (candidate.repositoryFullName === job.repositoryFullName) score += 1.5;
    if (candidate.role === job.role) score += 0.75;
    const left = words(job.failureMessage);
    const right = words(candidate.failureMessage);
    const union = new Set([...left, ...right]);
    const overlap = union.size ? [...left].filter((word) => right.has(word)).length / union.size : 0;
    return Math.round((score + overlap * 2) * 100) / 100;
};

export interface AutopsyCandidate extends Pick<AutopsyJob, 'id' | 'failureKind' | 'failureMessage' | 'repositoryFullName' | 'role'> {
    createdAt: string;
}

export const buildFailureAutopsy = (
    job: AutopsyJob,
    events: readonly AutopsyEvent[] = [],
    candidates: readonly AutopsyCandidate[] = [],
    options: { similar?: number; minScore?: number } = {},
): FailureAutopsy => {
    const classification = classifyFailure(job, events);
    const rule = RULES.find((entry) => entry.category === classification.category) ?? null;
    const minScore = options.minScore === undefined ? 2 : options.minScore;
    const similar = candidates
        .filter((candidate) => candidate.id !== job.id)
        .map((candidate) => {
            const score = similarityScore(job, candidate);
            return {
                jobId: candidate.id,
                repositoryFullName: candidate.repositoryFullName,
                role: candidate.role,
                failureKind: candidate.failureKind ?? null,
                failureMessage: candidate.failureMessage ?? null,
                createdAt: candidate.createdAt,
                category: classifyFailure({ ...job, id: candidate.id, failureKind: candidate.failureKind, failureMessage: candidate.failureMessage }, []).category,
                score,
            };
        })
        .filter((candidate) => candidate.score >= minScore)
        .sort((left, right) => right.score - left.score || right.createdAt.localeCompare(left.createdAt))
        .slice(0, options.similar ?? 5);

    return {
        jobId: job.id,
        category: classification.category,
        label: LABELS[classification.category],
        confidence: classification.confidence,
        evidence: classification.evidence,
        suggestedAction:
            rule?.action ??
            (job.state === 'TIMED_OUT'
                ? 'Retry with a longer timeout or split the task into smaller jobs.'
                : 'Read the last error events, then retry or replay from the last good checkpoint.'),
        retriable: rule?.retriable ?? job.state !== 'CANCELLED',
        similar,
    };
};
