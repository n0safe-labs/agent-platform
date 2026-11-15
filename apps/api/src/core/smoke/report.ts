import type { SmokeReport, SmokeResult } from './runner';

const pad = (text: string, width: number): string => (text.length >= width ? text : text + ' '.repeat(width - text.length));

export const TOKEN_HELP = [
    'No API token. The smoke test calls the API as an admin API token (read-only requests only).',
    '  1. Open the dashboard, go to People -> API tokens, create a token with the admin role.',
    '     (Or from a shell: docker compose exec -T api bun run --cwd apps/api cli mint-token smoke admin 1 | tail -1)',
    '  2. Copy it (it is shown once) and run:  SMOKE_TOKEN=<token> bun run smoke',
    '     The API address defaults to http://localhost:9005; change it with SMOKE_API_URL or --base-url.',
].join('\n');

export const UNAUTHORIZED_HELP = [
    'The API answered 401 Unauthorized: the token is wrong, revoked or expired, or SMOKE_API_URL points at another API.',
    '  1. Open the dashboard, go to People -> API tokens, and create a new admin token.',
    '  2. Run:  SMOKE_TOKEN=<token> bun run smoke   (check SMOKE_API_URL / --base-url too)',
].join('\n');

function line(result: SmokeResult): string {
    const tag = `${result.external ? '*' : ' '}${pad(result.status.toUpperCase(), 15)}`;
    const code = pad(result.httpStatus === undefined ? '-' : String(result.httpStatus), 4);
    const ms = pad(result.ms === undefined ? '-' : `${result.ms}ms`, 8);
    const head = `${tag} ${code} ${ms} ${pad(result.method, 5)} ${result.name}  ${result.path}`;
    const extra: string[] = [];
    if (result.status === 'http-error' || result.status === 'network-error' || result.status === 'skipped') {
        if (result.detail) extra.push(`      ${result.detail.replace(/\s+/g, ' ')}`);
    }
    for (const issue of result.issues ?? []) extra.push(`      - ${issue.path}: ${issue.message}`);
    return [head, ...extra].join('\n');
}

/** Human-readable report: one line per procedure (failure details under it) and a summary table. */
export function formatReport(report: SmokeReport): string {
    const s = report.summary;
    const lines = [`API contract smoke test against ${report.baseUrl}`, '', ...report.results.map(line), ''];
    lines.push('Summary');
    lines.push(`  ok               ${s.ok}`);
    lines.push(`  http-error       ${s.httpError}`);
    lines.push(`  schema-mismatch  ${s.schemaMismatch}`);
    lines.push(`  network-error    ${s.networkError}`);
    lines.push(
        `  skipped          ${s.skipped}  (not safe: ${s.skippedBy.unsafe}, needs input: ${s.skippedBy['needs-input']}, external: ${s.skippedBy.external}` +
            (s.skippedBy.aborted ? `, aborted: ${s.skippedBy.aborted}` : '') +
            ')',
    );
    lines.push(`  total            ${s.total}`);
    if (s.externalProcedures.length > 0) {
        lines.push('', `External procedures (marked * above; they reach the code host or other outside systems; skip with --skip-external): ${s.externalProcedures.join(', ')}`);
    }
    if (report.unauthorized) lines.push('', UNAUTHORIZED_HELP);
    lines.push('', report.passed ? 'PASS' : 'FAIL');
    return lines.join('\n');
}
