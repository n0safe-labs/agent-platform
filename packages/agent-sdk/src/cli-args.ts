/** CLI argument parsing, kept pure so it can be unit-tested without touching the network or `process`. */

export class UsageError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'UsageError';
    }
}

export interface GlobalOptions {
    baseUrl: string;
    token: string | undefined;
    json: boolean;
}

export type CliCommand =
    | { group: 'help' }
    | { group: 'jobs'; action: 'list'; state?: string; repository?: string; query?: string; limit?: number; offset?: number }
    | { group: 'jobs'; action: 'get' | 'watch'; jobId: string; afterSeq?: number }
    | { group: 'jobs'; action: 'create'; file: string }
    | { group: 'jobs'; action: 'steer'; jobId: string; text: string }
    | { group: 'jobs'; action: 'pause'; jobId: string; reason?: string }
    | { group: 'jobs'; action: 'resume'; jobId: string }
    | { group: 'jobs'; action: 'priority'; jobId: string; priority: number }
    | { group: 'jobs'; action: 'replay'; jobId: string; note?: string }
    | { group: 'docs'; action: 'list'; kind?: string; scope?: string }
    | { group: 'docs'; action: 'get'; kind: string; key: string; scope?: string; version?: number }
    | { group: 'docs'; action: 'put'; kind: string; key: string; scope?: string; file: string }
    | { group: 'docs'; action: 'versions' | 'remove'; kind: string; key: string; scope?: string }
    | { group: 'assistant'; action: 'send'; text: string; conversationId?: string; scope?: string }
    | { group: 'assistant'; action: 'watch'; conversationId: string; intervalMs: number }
    | { group: 'assistant'; action: 'branch'; messageId: string; title?: string };

export interface ParsedCli {
    global: GlobalOptions;
    command: CliCommand;
}

export const USAGE = `Usage: bun apps/api/scripts/agent-cli.ts <group> <action> [arguments] [options]

Groups:
  jobs list [--state S] [--repository OWNER/REPO] [--query TEXT] [--limit N] [--offset N]
  jobs get <jobId>
  jobs create --file job.json
  jobs watch <jobId> [--after SEQ]
  jobs steer <jobId> --text "..." [--kind note|question|warning]
  jobs pause <jobId> [--reason "..."]       jobs resume <jobId>
  jobs priority <jobId> <number>            jobs replay <jobId> [--note "..."]
  docs list [--kind KIND] [--scope SCOPE]
  docs get --kind KIND --key KEY [--scope SCOPE] [--version N]
  docs put --kind KIND --key KEY --file doc.json [--scope SCOPE]
  docs versions --kind KIND --key KEY [--scope SCOPE]
  docs remove --kind KIND --key KEY [--scope SCOPE]
  assistant send "message" [--conversation ID] [--scope PLATFORM:PROJECT]
  assistant watch <conversationId> [--interval MS]
  assistant branch <messageId> [--title "..."]

Global options:
  --base URL       API origin (default: AGENT_API_URL, SMOKE_API_URL or http://localhost:9005)
  --token TOKEN    API token (default: AGENT_API_TOKEN or SMOKE_TOKEN)
  --json           machine-readable output (NDJSON for streams)
  -h, --help       this text

Exit codes: 0 ok, 1 request/runtime failure, 2 usage error, 3 authentication/authorization failure.
Environment: AGENT_API_URL, AGENT_API_TOKEN (SMOKE_API_URL and SMOKE_TOKEN also work).`;

const VALUE_FLAGS = new Set([
    '--base',
    '--token',
    '--file',
    '--text',
    '--kind',
    '--scope',
    '--key',
    '--version',
    '--conversation',
    '--title',
    '--state',
    '--repository',
    '--query',
    '--limit',
    '--offset',
    '--priority',
    '--note',
    '--reason',
    '--interval',
    '--after',
]);

const BOOLEAN_FLAGS = new Set(['--json', '--help', '-h']);

function parseNumbers(options: Map<string, string>): { limit?: number; offset?: number; version?: number; afterSeq?: number; priority?: number; intervalMs: number } {
    const number = (name: string, min: number): number | undefined => {
        const raw = options.get(name);
        if (raw === undefined) return undefined;
        const value = Number(raw);
        if (!Number.isInteger(value) || value < min) throw new UsageError(`${name} needs an integer >= ${min}`);
        return value;
    };
    const priority = number('--priority', -1000);
    if (priority !== undefined && priority > 1000) throw new UsageError('--priority must be between -1000 and 1000');
    const interval = number('--interval', 100);
    return {
        limit: number('--limit', 1),
        offset: number('--offset', 0),
        version: number('--version', 1),
        afterSeq: number('--after', 0),
        priority,
        intervalMs: interval ?? 1500,
    };
}

function required(options: Map<string, string>, flag: string): string {
    const value = options.get(flag);
    if (value === undefined || value === '') throw new UsageError(`${flag} is required`);
    return value;
}

function positional(positionals: string[], index: number, name: string): string {
    const value = positionals[index];
    if (value === undefined || value === '') throw new UsageError(`${name} is required`);
    return value;
}

function noExtra(positionals: string[], from: number): void {
    const extra = positionals.slice(from);
    if (extra.length > 0) throw new UsageError(`Unexpected argument${extra.length > 1 ? 's' : ''}: ${extra.join(' ')}`);
}

export function parseCli(argv: string[], env: Record<string, string | undefined> = {}): ParsedCli {
    const options = new Map<string, string>();
    const booleans = new Set<string>();
    const positionals: string[] = [];

    for (let index = 0; index < argv.length; index += 1) {
        const arg = argv[index]!;
        if (arg === '--') {
            positionals.push(...argv.slice(index + 1));
            break;
        }
        if (arg.startsWith('--') || arg === '-h') {
            const equals = arg.indexOf('=');
            const flag = equals >= 0 ? arg.slice(0, equals) : arg;
            if (BOOLEAN_FLAGS.has(flag)) {
                if (equals >= 0) throw new UsageError(`${flag} does not take a value`);
                booleans.add(flag);
                continue;
            }
            if (!VALUE_FLAGS.has(flag)) throw new UsageError(`Unknown option ${flag}`);
            if (equals >= 0) {
                options.set(flag, arg.slice(equals + 1));
                continue;
            }
            const value = argv[index + 1];
            if (value === undefined || value.startsWith('--')) throw new UsageError(`${flag} needs a value`);
            options.set(flag, value);
            index += 1;
            continue;
        }
        if (arg.startsWith('-')) throw new UsageError(`Unknown option ${arg}`);
        positionals.push(arg);
    }

    const global: GlobalOptions = {
        baseUrl: options.get('--base') ?? env.AGENT_API_URL ?? env.SMOKE_API_URL ?? 'http://localhost:9005',
        token: options.get('--token') ?? env.AGENT_API_TOKEN ?? env.SMOKE_TOKEN,
        json: booleans.has('--json'),
    };

    if (booleans.has('--help') || booleans.has('-h') || positionals.length === 0) return { global, command: { group: 'help' } };

    const group = positionals[0]!;
    const action = positionals[1];
    if (!action) throw new UsageError(`Missing action after "${group}" (try --help)`);

    const numbers = parseNumbers(options);
    const scope = options.get('--scope');

    if (group === 'jobs') {
        switch (action) {
            case 'list':
                noExtra(positionals, 2);
                return {
                    global,
                    command: {
                        group,
                        action,
                        state: options.get('--state'),
                        repository: options.get('--repository'),
                        query: options.get('--query'),
                        limit: numbers.limit,
                        offset: numbers.offset,
                    },
                };
            case 'get':
            case 'watch':
                noExtra(positionals, 3);
                return { global, command: { group, action, jobId: positional(positionals, 2, 'jobId'), afterSeq: action === 'watch' ? numbers.afterSeq : undefined } };
            case 'create':
                noExtra(positionals, 2);
                return { global, command: { group, action, file: required(options, '--file') } };
            case 'steer': {
                const jobId = positional(positionals, 2, 'jobId');
                const text = options.get('--text') ?? positionals.slice(3).join(' ').trim();
                if (!text) throw new UsageError('--text (or text after the job id) is required');
                if (options.has('--text')) noExtra(positionals, 3);
                return { global, command: { group, action, jobId, text } };
            }
            case 'pause':
                noExtra(positionals, 3);
                return { global, command: { group, action, jobId: positional(positionals, 2, 'jobId'), reason: options.get('--reason') } };
            case 'resume':
                noExtra(positionals, 3);
                return { global, command: { group, action, jobId: positional(positionals, 2, 'jobId') } };
            case 'priority': {
                const jobId = positional(positionals, 2, 'jobId');
                const raw = options.get('--priority') ?? positionals[3];
                if (raw === undefined) throw new UsageError('priority is required: jobs priority <jobId> <number>');
                const value = Number(raw);
                if (!Number.isInteger(value) || value < -1000 || value > 1000) throw new UsageError('priority must be an integer between -1000 and 1000');
                noExtra(positionals, options.has('--priority') ? 3 : 4);
                return { global, command: { group, action, jobId, priority: value } };
            }
            case 'replay':
                noExtra(positionals, 3);
                return { global, command: { group, action, jobId: positional(positionals, 2, 'jobId'), note: options.get('--note') } };
            default:
                throw new UsageError(`Unknown jobs action "${action}"`);
        }
    }

    if (group === 'docs') {
        switch (action) {
            case 'list':
                noExtra(positionals, 2);
                return { global, command: { group, action, kind: options.get('--kind'), scope } };
            case 'get': {
                noExtra(positionals, 2);
                return {
                    global,
                    command: { group, action, kind: required(options, '--kind'), key: required(options, '--key'), scope, version: numbers.version },
                };
            }
            case 'put':
                noExtra(positionals, 2);
                return { global, command: { group, action, kind: required(options, '--kind'), key: required(options, '--key'), scope, file: required(options, '--file') } };
            case 'versions':
            case 'remove':
                noExtra(positionals, 2);
                return { global, command: { group, action, kind: required(options, '--kind'), key: required(options, '--key'), scope } };
            default:
                throw new UsageError(`Unknown docs action "${action}"`);
        }
    }

    if (group === 'assistant') {
        switch (action) {
            case 'send': {
                const text = options.get('--text') ?? positionals.slice(2).join(' ').trim();
                if (!text) throw new UsageError('a message is required: assistant send "..."');
                if (options.has('--text')) noExtra(positionals, 2);
                return { global, command: { group, action, text, conversationId: options.get('--conversation'), scope } };
            }
            case 'watch':
                noExtra(positionals, 3);
                return { global, command: { group, action, conversationId: positional(positionals, 2, 'conversationId'), intervalMs: numbers.intervalMs } };
            case 'branch':
                noExtra(positionals, 3);
                return { global, command: { group, action, messageId: positional(positionals, 2, 'messageId'), title: options.get('--title') } };
            default:
                throw new UsageError(`Unknown assistant action "${action}"`);
        }
    }

    throw new UsageError(`Unknown group "${group}"`);
}
