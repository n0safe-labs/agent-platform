/** Shape of a stored eval run (mirrors `EvalRunDefinition` plus the document envelope) and the run filters. */

export interface CheckResult {
    index: number;
    type: string;
    passed: boolean;
    weight: number;
    actual: unknown;
    expected: unknown;
}

export interface CaseResult {
    caseId: string;
    passed: boolean;
    score: number;
    weight: number;
    checks: CheckResult[];
    missing: boolean;
    output?: unknown;
    cost?: number;
    durationMs?: number;
    tokens?: number;
}

export interface RunSummary {
    cases: CaseResult[];
    passed: number;
    failed: number;
    total: number;
    passRate: number;
    score: number;
}

export interface RegressionCase {
    caseId: string;
    status: string;
    baselineScore: number | null;
    currentScore: number | null;
    scoreDelta: number;
}

export interface RegressionReport {
    regressed: boolean;
    scoreDelta: number;
    passRateDelta: number;
    newlyFailed: string[];
    fixed: string[];
    added: string[];
    removed: string[];
    cases: RegressionCase[];
    reasons: string[];
}

export interface EvalRun {
    key: string;
    scope: string;
    version?: number;
    suiteKey: string;
    caseKey?: string | null;
    jobId?: string | null;
    experimentKey?: string | null;
    variant?: string | null;
    harness?: string | null;
    model?: string | null;
    summary?: RunSummary;
    regression?: RegressionReport | null;
    createdAt?: string;
    updatedAt?: string;
}

export type RunOutcome = 'pass' | 'fail' | 'unscored';
export type OutcomeFilter = 'all' | 'pass' | 'fail';

/** A run passes when its suite summary recorded no failed case; older runs without a summary are unscored. */
export function runOutcome(run: EvalRun): RunOutcome {
    if (!run.summary) return 'unscored';
    return run.summary.failed === 0 ? 'pass' : 'fail';
}

export function filterRuns(runs: EvalRun[], options: { suiteKey?: string; outcome?: OutcomeFilter } = {}): EvalRun[] {
    const { suiteKey = '', outcome = 'all' } = options;
    return runs.filter((run) => (suiteKey === '' || run.suiteKey === suiteKey) && (outcome === 'all' || runOutcome(run) === outcome));
}

/** One-line rendering of a check's actual or expected value; long JSON is clipped. */
export function valueText(value: unknown, max = 120): string {
    if (typeof value === 'string') return value.length > max ? `${value.slice(0, max)}…` : value;
    if (value === undefined) return 'undefined';
    let text: string;
    try {
        text = JSON.stringify(value) ?? String(value);
    } catch {
        text = String(value);
    }
    return text.length > max ? `${text.slice(0, max)}…` : text;
}

export const CSV_COLUMNS = ['suite', 'case', 'score', 'outcome', 'harness', 'model', 'variant', 'date'] as const;

/** Quotes a cell and neutralises leading characters that spreadsheets would run as a formula. */
const csvCell = (value: unknown): string => {
    const text = value === null || value === undefined ? '' : String(value);
    const safe = /^[=+\-@]/.test(text) ? `'${text}` : text;
    return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};

export function runsToCsv(runs: EvalRun[]): string {
    const rows = runs.map((run) => [
        run.suiteKey,
        run.caseKey ?? '',
        run.summary?.score ?? '',
        runOutcome(run),
        run.harness ?? '',
        run.model ?? '',
        run.variant ?? '',
        run.updatedAt ?? run.createdAt ?? '',
    ]);
    return [CSV_COLUMNS, ...rows].map((row) => row.map(csvCell).join(',')).join('\n');
}

/** Browser-only: hands the CSV to the browser as a download. */
export function downloadCsv(filename: string, csv: string): void {
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    URL.revokeObjectURL(url);
}
