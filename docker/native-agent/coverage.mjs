// Reading coverage reports without a coverage library: the percentage a project's own command prints, and a baseline
// file in the handful of shapes people write (a number, a JSON object, or a line of report text). Unsupported is a
// first-class answer, never a guessed number.

const percent = (value) => {
    const number = typeof value === 'number' ? value : Number.parseFloat(String(value ?? '').replace('%', ''));
    return Number.isFinite(number) && number >= 0 && number <= 100 ? Math.round(number * 100) / 100 : null;
};

/** The overall coverage percentage in a text report, or null when none can be read. */
export function parseCoveragePercent(output) {
    const text = String(output ?? '').replace(/\u001b\[[0-9;]*m/g, '');
    const patterns = [
        /^\s*All files\s*\|\s*([\d.]+)/im,
        /^\s*TOTAL\s+[^\n%]*?([\d.]+)\s*%/im,
        /^\s*TOTAL\s*\|\s*([\d.]+)/im,
        /^\s*(?:Statements|Lines|Line Coverage|Coverage)\s*[:|]\s*([\d.]+)\s*%/im,
        /\bcoverage[^\n%]{0,80}?([\d.]+)\s*%/i,
        /([\d.]+)\s*%\s*(?:coverage|covered)/i,
    ];
    for (const pattern of patterns) {
        const match = pattern.exec(text);
        const value = match ? percent(match[1]) : null;
        if (value !== null) return value;
    }
    return null;
}

/** A baseline file as a percentage: a plain number, {percent|coverage}, {total:{lines:{pct}}}, or "84.5%". */
export function parseCoverageBaseline(content) {
    if (typeof content === 'number') return percent(content);
    const body = String(content ?? '').trim();
    if (!body) return null;
    try {
        const parsed = JSON.parse(body);
        if (typeof parsed === 'number') return percent(parsed);
        if (parsed && typeof parsed === 'object') {
            return percent(parsed.percent ?? parsed.coverage ?? parsed.percent_covered ?? parsed.totals?.percent_covered ?? parsed.total?.percent_covered ?? parsed.total?.lines?.pct ?? parsed.total?.statements?.pct ?? parsed.total?.lines?.percentage);
        }
    } catch { /* fall through to a text report line */ }
    return parseCoveragePercent(body) ?? percent(body);
}

export const DEFAULT_BASELINE_FILES = ['coverage-baseline.json', '.coverage-baseline.json', 'coverage/baseline.json', '.coverage/baseline.json'];

/** The comparison report the model reads. `delta` is null when there is no baseline. */
export function coverageDeltaReport({ command, exitCode, timedOut, seconds, current, baseline, baselineFile }) {
    const delta = baseline === null ? null : Math.round((current - baseline) * 100) / 100;
    return JSON.stringify({
        command,
        exit_code: exitCode,
        ...(timedOut ? { timed_out: true, timeout_s: seconds } : {}),
        coverage_percent: current,
        baseline_percent: baseline,
        delta_percent: delta,
        ...(delta === null ? { note: 'No coverage baseline file was found; this run is only a snapshot.' } : { improved: delta > 0, regressed: delta < 0, baseline_file: baselineFile }),
    });
}
