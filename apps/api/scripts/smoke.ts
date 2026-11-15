/**
 * API contract smoke test: calls every read-only procedure of the contract on a running API and validates each response
 * against its output schema. Run with `bun scripts/smoke.ts` (see `bun run smoke` and the README).
 */
import { formatReport, parseArgs, runSmoke, TOKEN_HELP, USAGE } from '../src/core/smoke';

async function main(): Promise<number> {
    let options;
    try {
        options = parseArgs(process.argv.slice(2), process.env);
    } catch (error) {
        console.error(`${(error as Error).message}\n\n${USAGE}`);
        return 2;
    }
    if (options.help) {
        console.log(USAGE);
        return 0;
    }
    if (!options.token) {
        console.error(TOKEN_HELP);
        return 2;
    }
    const report = await runSmoke({
        baseUrl: options.baseUrl,
        token: options.token,
        only: options.only,
        skipExternal: options.skipExternal,
        timeoutMs: options.timeoutMs,
    });
    console.log(options.json ? JSON.stringify(report, null, 2) : formatReport(report));
    return report.passed ? 0 : 1;
}

main().then(
    (code) => process.exit(code),
    (error) => {
        console.error(error);
        process.exit(1);
    },
);
