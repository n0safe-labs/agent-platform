export interface SmokeCliOptions {
    baseUrl: string;
    token: string | undefined;
    only: string[] | undefined;
    json: boolean;
    skipExternal: boolean;
    timeoutMs: number;
    help: boolean;
}

export const USAGE = `Usage: bun scripts/smoke.ts [options]   (or: bun run smoke)

Calls every read-only (GET) procedure of the API contract on a running API and checks each response against its output schema.

Options:
  --only a,b        only these routers or procedures (prefixes), e.g. agentJobs,knowledge.docs
  --skip-external   leave out procedures that reach the code host or other outside systems
  --json            print the machine-readable report instead of the table
  --base-url URL    API address (default: SMOKE_API_URL or http://localhost:9005)
  --timeout MS      per-request timeout (default 15000)
  --help            this text

Environment: SMOKE_API_URL, SMOKE_TOKEN (an admin API token: People -> API tokens).
Exit code 1 when any procedure fails (http-error, schema-mismatch, network-error).`;

export function parseArgs(argv: string[], env: Record<string, string | undefined>): SmokeCliOptions {
    const options: SmokeCliOptions = {
        baseUrl: env.SMOKE_API_URL || 'http://localhost:9005',
        token: env.SMOKE_TOKEN || undefined,
        only: undefined,
        json: false,
        skipExternal: false,
        timeoutMs: 15000,
        help: false,
    };
    const value = (i: number, flag: string): string => {
        const v = argv[i + 1];
        if (v === undefined || v.startsWith('--')) throw new Error(`${flag} needs a value`);
        return v;
    };
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i]!;
        const [flag, inline] = arg.startsWith('--') && arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [arg, undefined];
        const next = (): string => {
            if (inline !== undefined) return inline;
            const v = value(i, flag);
            i += 1;
            return v;
        };
        switch (flag) {
            case '--only':
                options.only = next().split(',').map((s) => s.trim()).filter(Boolean);
                break;
            case '--base-url':
                options.baseUrl = next();
                break;
            case '--timeout': {
                const ms = Number(next());
                if (!Number.isFinite(ms) || ms <= 0) throw new Error('--timeout needs a positive number of milliseconds');
                options.timeoutMs = ms;
                break;
            }
            case '--json':
                options.json = true;
                break;
            case '--skip-external':
                options.skipExternal = true;
                break;
            case '--help':
            case '-h':
                options.help = true;
                break;
            default:
                throw new Error(`Unknown option ${arg}`);
        }
    }
    return options;
}
