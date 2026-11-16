/**
 * Failures grouped by kind, then by the reason in the message. Pure: the caller passes failed jobs from a window and
 * gets counts, the repositories they hit and recent examples. Cancellations never reach this module.
 */

export interface FailureSample {
    jobId: string;
    repository: string;
    role: string;
    failureKind?: string | null;
    failureMessage?: string | null;
    createdAt: string;
    harnessDocument?: string | null;
    harnessVersion?: number | null;
}

export interface FailureReason {
    reason: string;
    count: number;
}

export interface FailureRepository {
    repository: string;
    count: number;
}

export interface FailureExample {
    jobId: string;
    repository: string;
    role: string;
    at: string;
    reason: string;
    harness: string | null;
}

export interface FailureGroup {
    kind: string;
    count: number;
    share: number;
    repositories: FailureRepository[];
    reasons: FailureReason[];
    recent: FailureExample[];
}

export interface FailureTaxonomy {
    total: number;
    groups: FailureGroup[];
    /** Newest failures across every kind, newest first. */
    recent: FailureExample[];
    window: { from: string | null; to: string | null };
}

export interface FailureTaxonomyOptions {
    repositories?: number;
    reasons?: number;
    recentPerGroup?: number;
    recent?: number;
    reasonLength?: number;
}

const UNCLASSIFIED = 'unclassified';
const DEFAULT_OPTIONS: Required<FailureTaxonomyOptions> = {
    repositories: 5,
    reasons: 5,
    recentPerGroup: 3,
    recent: 10,
    reasonLength: 160,
};

const time = (value: string): number => {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
};

/** First line, whitespace collapsed, capped: stable enough to group, short enough to read. */
export const normalizeReason = (message: string | null | undefined, max = DEFAULT_OPTIONS.reasonLength): string => {
    const text = (message ?? '').replace(/\s+/g, ' ').trim();
    if (!text) return '';
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

const harnessOf = (sample: FailureSample): string | null => {
    const document = typeof sample.harnessDocument === 'string' && sample.harnessDocument.trim() ? sample.harnessDocument.trim() : null;
    if (document === null) return null;
    return typeof sample.harnessVersion === 'number' && sample.harnessVersion > 0 ? `${document}@${sample.harnessVersion}` : document;
};

export const buildFailureTaxonomy = (samples: readonly FailureSample[], options: FailureTaxonomyOptions = {}): FailureTaxonomy => {
    const limits = { ...DEFAULT_OPTIONS, ...options };
    const groups = new Map<string, FailureSample[]>();
    for (const sample of samples) {
        const kind = typeof sample.failureKind === 'string' && sample.failureKind.trim() ? sample.failureKind.trim() : UNCLASSIFIED;
        const group = groups.get(kind) ?? [];
        group.push(sample);
        groups.set(kind, group);
    }

    const ranked = [...groups.entries()]
        .map(([kind, group]) => {
            const repositories = new Map<string, number>();
            const reasons = new Map<string, number>();
            for (const sample of group) {
                repositories.set(sample.repository, (repositories.get(sample.repository) ?? 0) + 1);
                const reason = normalizeReason(sample.failureMessage, limits.reasonLength) || UNCLASSIFIED;
                reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
            }
            const recent: FailureExample[] = [...group]
                .sort((left, right) => time(right.createdAt) - time(left.createdAt))
                .slice(0, limits.recentPerGroup)
                .map((sample) => ({
                    jobId: sample.jobId,
                    repository: sample.repository,
                    role: sample.role,
                    at: sample.createdAt,
                    reason: normalizeReason(sample.failureMessage, limits.reasonLength) || UNCLASSIFIED,
                    harness: harnessOf(sample),
                }));
            return {
                kind,
                count: group.length,
                share: samples.length === 0 ? 0 : group.length / samples.length,
                repositories: [...repositories.entries()]
                    .map(([repository, count]) => ({ repository, count }))
                    .sort((left, right) => right.count - left.count || left.repository.localeCompare(right.repository))
                    .slice(0, limits.repositories),
                reasons: [...reasons.entries()]
                    .map(([reason, count]) => ({ reason, count }))
                    .sort((left, right) => right.count - left.count || left.reason.localeCompare(right.reason))
                    .slice(0, limits.reasons),
                recent,
            };
        })
        .sort((left, right) => right.count - left.count || left.kind.localeCompare(right.kind));

    const recent: FailureExample[] = [...samples]
        .sort((left, right) => time(right.createdAt) - time(left.createdAt))
        .slice(0, limits.recent)
        .map((sample) => ({
            jobId: sample.jobId,
            repository: sample.repository,
            role: sample.role,
            at: sample.createdAt,
            reason: normalizeReason(sample.failureMessage, limits.reasonLength) || UNCLASSIFIED,
            harness: harnessOf(sample),
        }));

    const times = samples.map((sample) => time(sample.createdAt)).filter((value) => value > 0);
    return {
        total: samples.length,
        groups: ranked,
        recent,
        window: times.length
            ? { from: new Date(Math.min(...times)).toISOString(), to: new Date(Math.max(...times)).toISOString() }
            : { from: null, to: null },
    };
};
