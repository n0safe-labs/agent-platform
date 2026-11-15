/**
 * Failure clustering by kind, repo, model, tool and prompt version. Pure and deterministic; example lists are bounded.
 */

export const FAILURE_DIMENSIONS = ['kind', 'repo', 'model', 'tool', 'promptVersion'] as const;
export type FailureDimension = (typeof FAILURE_DIMENSIONS)[number];

export const UNKNOWN_DIMENSION_VALUE = 'unknown';

export interface FailureRecord {
    id?: string;
    kind: string;
    repo?: string;
    model?: string;
    tool?: string;
    promptVersion?: string;
    message?: string;
    at?: number;
}

export interface FailureCluster {
    key: string;
    dimensions: Partial<Record<FailureDimension, string>>;
    count: number;
    share: number;
    examples: FailureRecord[];
    firstSeen?: number;
    lastSeen?: number;
}

export interface FailureDimensionCount {
    value: string;
    count: number;
}

export interface FailureClustering {
    total: number;
    clusters: FailureCluster[];
    byDimension: Partial<Record<FailureDimension, FailureDimensionCount[]>>;
    truncatedClusters: number;
}

export interface FailureClusterOptions {
    dimensions?: readonly FailureDimension[];
    maxExamples?: number;
    maxClusters?: number;
}

const isDimension = (value: unknown): value is FailureDimension => FAILURE_DIMENSIONS.includes(value as FailureDimension);

const dimensionValue = (record: FailureRecord, dimension: FailureDimension): string => {
    const value = record[dimension];
    if (value === undefined) return UNKNOWN_DIMENSION_VALUE;
    if (typeof value !== 'string') throw new TypeError(`failure ${dimension} must be a string`);
    const trimmed = value.trim();
    return trimmed === '' ? UNKNOWN_DIMENSION_VALUE : trimmed;
};

const positiveInteger = (value: number, name: string): number => {
    if (!Number.isInteger(value) || value <= 0) throw new RangeError(`${name} must be a positive integer`);
    return value;
};

export const clusterFailures = (records: readonly FailureRecord[], options: FailureClusterOptions = {}): FailureClustering => {
    if (!Array.isArray(records)) throw new TypeError('failure records must be an array');
    const dimensions = [...new Set(options.dimensions ?? FAILURE_DIMENSIONS)];
    if (dimensions.length === 0) throw new RangeError('at least one cluster dimension is required');
    for (const dimension of dimensions) {
        if (!isDimension(dimension)) throw new TypeError(`unknown failure dimension "${String(dimension)}"`);
    }
    const maxExamples = options.maxExamples === undefined ? 3 : positiveInteger(options.maxExamples, 'maxExamples');
    const maxClusters = options.maxClusters === undefined ? 200 : positiveInteger(options.maxClusters, 'maxClusters');

    const groups = new Map<string, FailureCluster>();
    for (const [index, record] of records.entries()) {
        if (!record || typeof record !== 'object') throw new TypeError(`failure record at index ${index} must be an object`);
        if (typeof record.kind !== 'string' || record.kind.trim() === '') {
            throw new TypeError(`failure record at index ${index} needs a non-empty kind`);
        }
        if (record.at !== undefined && (typeof record.at !== 'number' || !Number.isFinite(record.at))) {
            throw new TypeError(`failure record at index ${index} at must be finite`);
        }
        const values = Object.fromEntries(dimensions.map((dimension) => [dimension, dimensionValue(record, dimension)])) as Partial<
            Record<FailureDimension, string>
        >;
        const key = dimensions.map((dimension) => `${dimension}=${encodeURIComponent(values[dimension] ?? '')}`).join('&');
        const existing = groups.get(key);
        if (existing) {
            existing.count += 1;
            if (record.at !== undefined) {
                existing.firstSeen = existing.firstSeen === undefined ? record.at : Math.min(existing.firstSeen, record.at);
                existing.lastSeen = existing.lastSeen === undefined ? record.at : Math.max(existing.lastSeen, record.at);
            }
            if (existing.examples.length < maxExamples) existing.examples.push({ ...record });
        } else {
            groups.set(key, {
                key,
                dimensions: values,
                count: 1,
                share: 0,
                examples: [{ ...record }],
                ...(record.at === undefined ? {} : { firstSeen: record.at, lastSeen: record.at }),
            });
        }
    }

    const total = records.length;
    const all = [...groups.values()]
        .map((cluster) => ({ ...cluster, share: total === 0 ? 0 : cluster.count / total }))
        .sort((left, right) => right.count - left.count || left.key.localeCompare(right.key));

    const byDimension: Partial<Record<FailureDimension, FailureDimensionCount[]>> = {};
    for (const dimension of dimensions) {
        const counts = new Map<string, number>();
        for (const record of records) {
            const value = dimensionValue(record, dimension);
            counts.set(value, (counts.get(value) ?? 0) + 1);
        }
        byDimension[dimension] = [...counts.entries()]
            .map(([value, count]) => ({ value, count }))
            .sort((left, right) => right.count - left.count || left.value.localeCompare(right.value));
    }

    return {
        total,
        clusters: all.slice(0, maxClusters),
        byDimension,
        truncatedClusters: Math.max(0, all.length - maxClusters),
    };
};
