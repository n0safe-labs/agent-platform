/** Stored conformance runs live under this document kind, one document per harness key. */
export const HARNESS_CONFORMANCE_KIND = 'harness-conformance';

/** Points kept per harness; older runs stay in the document history but drop out of the trend. */
export const MAX_CONFORMANCE_POINTS = 50;

/** One recorded conformance run, tied to the harness version it exercised. */
export interface HarnessConformanceRunPoint {
    /** ISO timestamp of the run. */
    at: string;
    /** The stored harness version the run used. */
    documentVersion: number;
    score: number;
    total: number;
    passed: number;
    failed: number;
    regressions: number;
}

export interface HarnessConformanceTrend {
    harnessKey: string;
    /** Oldest first, newest last. */
    points: HarnessConformanceRunPoint[];
    latest: HarnessConformanceRunPoint | null;
    previous: HarnessConformanceRunPoint | null;
    /** Latest score minus the previous score; 0 when there is no previous run. */
    delta: number;
    /** The score dropped, or the run has more regressions than the one before it. */
    regressed: boolean;
    runs: number;
}

const isPoint = (value: unknown): value is HarnessConformanceRunPoint => {
    if (!value || typeof value !== 'object') return false;
    const point = value as Record<string, unknown>;
    return (
        typeof point.at === 'string' &&
        typeof point.documentVersion === 'number' &&
        typeof point.score === 'number' &&
        typeof point.total === 'number' &&
        typeof point.passed === 'number' &&
        typeof point.failed === 'number'
    );
};

/** Drop malformed stored rows rather than failing the whole trend request. */
export function parseConformancePoints(value: unknown): HarnessConformanceRunPoint[] {
    if (!Array.isArray(value)) return [];
    return value.filter(isPoint).map((point) => ({
        at: point.at,
        documentVersion: point.documentVersion,
        score: point.score,
        total: point.total,
        passed: point.passed,
        failed: point.failed,
        regressions: typeof point.regressions === 'number' ? point.regressions : 0,
    }));
}

/** Pure trend view: score history, the newest point, the delta and the regression flag. */
export function buildHarnessConformanceTrend(harnessKey: string, points: readonly HarnessConformanceRunPoint[]): HarnessConformanceTrend {
    const ordered = [...points].sort((left, right) => left.at.localeCompare(right.at));
    const latest = ordered.at(-1) ?? null;
    const previous = ordered.length > 1 ? ordered.at(-2)! : null;
    const delta = latest && previous ? latest.score - previous.score : 0;
    const regressed = latest !== null && previous !== null && (delta < 0 || latest.regressions > previous.regressions);
    return { harnessKey, points: ordered, latest, previous, delta, regressed, runs: ordered.length };
}

/** Append a point, keeping the newest `MAX_CONFORMANCE_POINTS`; the document history keeps the rest. */
export function appendConformancePoint(
    points: readonly HarnessConformanceRunPoint[],
    point: HarnessConformanceRunPoint,
): HarnessConformanceRunPoint[] {
    return [...points, point].slice(-MAX_CONFORMANCE_POINTS);
}
