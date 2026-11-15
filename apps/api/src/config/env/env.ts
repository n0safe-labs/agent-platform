import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';

/**
 * Load the nearest `.env` (cwd, then the repo root) for local development.
 *
 * Bun only auto-loads `.env` from the current directory, and the API is started
 * from `apps/api`, so the repo-root `.env` must be read explicitly. Existing
 * variables always win, so Docker/production (which inject env directly) is
 * unaffected.
 */
function loadDotEnv(): void {
    if (process.env.NODE_ENV === 'test') return;
    if (process.env.DATABASE_URL && process.env.AGENT_ENCRYPTION_KEY) return;
    const candidates = [resolve(process.cwd(), '.env'), resolve(process.cwd(), '..', '..', '.env')];
    for (const file of candidates) {
        if (!existsSync(file)) continue;
        try {
            for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
                const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
                if (!match) continue;
                const key = match[1];
                if (process.env[key] !== undefined) continue;
                let value = match[2].trim();
                if (
                    (value.startsWith('"') && value.endsWith('"')) ||
                    (value.startsWith("'") && value.endsWith("'"))
                ) {
                    value = value.slice(1, -1);
                }
                process.env[key] = value;
            }
        } catch {
            // Ignore unreadable env files.
        }
        return;
    }
}

loadDotEnv();

/**
 * Booleans arrive from .env files as strings. `z.coerce.boolean()` would treat
 * "false" as true, so parse explicitly and fall back to a default.
 */
const envBoolean = (defaultValue: boolean) =>
    z
        .string()
        .optional()
        .transform((value) =>
            value === undefined || value === '' ? defaultValue : value === 'true' || value === '1',
        );

export const envSchema = z.object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    API_PORT: z.coerce.number().int().min(1).max(65535).default(9005),
    // --- Authentication (sign in with the platform's GitHub App) -------------------------------
    /**
     * Browser-facing base URL of this API: where GitHub redirects the operator's browser after the
     * App manifest and after sign-in. It must stay stable (it is registered on the GitHub App), so
     * unlike PUBLIC_API_URL it is NOT the quick-tunnel hostname. Empty = http://localhost:<API_PORT>.
     */
    AUTH_BASE_URL: z.string().optional().default(''),
    /** First-run setup code. Empty = a random one is generated and printed to the API log at boot. */
    AUTH_SETUP_CODE: z.string().optional().default(''),
    /** Comma-separated logins that may sign in as administrators (the bot's owner always can). Platform-neutral alias of AUTH_ADMIN_GITHUB_LOGINS. */
    AUTH_ADMIN_LOGINS: z.string().optional().default(''),
    /** Comma-separated logins that may sign in read-only. Users can also be added in the dashboard. */
    AUTH_ALLOWED_LOGINS: z.string().optional().default(''),
    /** Legacy (GitHub-named) spellings of the two above: still honoured, and used when the neutral ones are empty. */
    AUTH_ADMIN_GITHUB_LOGINS: z.string().optional().default(''),
    AUTH_ALLOWED_GITHUB_LOGINS: z.string().optional().default(''),
    AUTH_SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(24 * 90).default(24 * 7),
    /** Dashboard origin, used for CORS and the GitHub manifest redirect. */
    WEB_URL: z.string().default('http://localhost:9000'),
    /**
     * Public base URL of THIS API as reachable by GitHub and the operator's browser (e.g. a tunnel
     * `https://xyz.trycloudflare.com`). Used for the GitHub App webhook URL and manifest redirect.
     * Empty = `http://localhost:<API_PORT>` (fine for the redirect, but GitHub cannot reach it for webhooks).
     */
    PUBLIC_API_URL: z.string().optional().default(''),
    /** Extra browser origins allowed to call the API (comma separated). WEB_URL is always allowed. */
    API_CORS_ORIGINS: z.string().optional().default(''),
    /** The dashboard's published port on this machine (compose sets it): `localhost` and `127.0.0.1` on it are always allowed origins. */
    LOCAL_WEB_PORT: z.coerce.number().int().min(1).max(65535).optional(),

    DATABASE_URL: z.string().min(1),

    /** Encryption key for stored GitHub App credentials (64 hex). */
    AGENT_ENCRYPTION_KEY: z
        .string()
        .regex(/^[0-9a-fA-F]{64}$/, 'AGENT_ENCRYPTION_KEY must be 64 hex chars')
        .optional(),

    // GitHub (App Manifest flow creates and stores these; env values are fallbacks)
    GITHUB_WEBHOOK_SECRET: z.string().optional().default(''),
    GITHUB_APP_ID: z.string().optional().default(''),
    GITHUB_APP_PRIVATE_KEY: z.string().optional().default(''),
    GITHUB_APP_SLUG: z.string().optional().default(''),
    GITHUB_API_BASE: z.string().default('https://api.github.com'),
    GITHUB_WEB_URL: z.string().default('https://github.com'),

    // Agent platform
    AGENT_ENABLED: envBoolean(false),
    /** Provider (plugin id) the dashboard assistant chats with. Empty = the first enabled provider that can chat. */
    AGENT_ASSISTANT_PROVIDER: z.string().optional().default(''),
    /** Model the dashboard assistant uses. Empty = the provider's default model. */
    AGENT_ASSISTANT_MODEL: z.string().optional().default(''),
    /** Scopes worker containers/services to this controller so several controllers can share one engine. */
    AGENT_INSTANCE_ID: z.string().optional().default('default'),
    AGENT_WORKER_RUNTIME: z.enum(['fake', 'docker', 'swarm']).default('fake'),
    AGENT_WORKER_IMAGE: z.string().default('agent-platform-worker:local'),
    /**
     * `name:ip` entries added to every worker's hosts file (comma separated). The default lets a worker reach services running on
     * the machine that runs Docker at `host.docker.internal` (a local 9router, Ollama...). It also reaches every port that machine
     * publishes on all interfaces, so keep sensitive ones on 127.0.0.1. Empty = workers cannot reach the host.
     */
    AGENT_WORKER_EXTRA_HOSTS: z.string().default('host.docker.internal:host-gateway'),
    /** Worker image for providers that use the built-in agent (9router, OpenAI-compatible APIs). */
    AGENT_WORKER_IMAGE_NATIVE: z.string().default('agent-platform-worker:native'),
    /**
     * Pre-created native workers kept ready for the next job (0 = off, 8 max). Each worker is recycled after a job: Docker
     * cannot change a container's environment, so a lease only guarantees the image is present and the create path warm.
     */
    AGENT_WARM_POOL: z.coerce.number().int().min(0).max(8).default(0),
    AGENT_WORKER_NETWORK: z.string().optional(),
    /**
     * What the built-in agent may reach on the web: `off` (default), `allowlist` (only AGENT_WEB_HOSTS and their subdomains) or
     * `public` (any public address; private, loopback and cloud-metadata addresses are always refused). Environments people
     * registered for testing are reachable whatever this says.
     */
    AGENT_WEB_MODE: z.enum(['off', 'allowlist', 'public']).default('off'),
    /** Comma separated hostnames for the `allowlist` mode (docs sites, package registries...). */
    AGENT_WEB_HOSTS: z.string().optional().default(''),
    /** A SearXNG-compatible search endpoint (its JSON API) that turns on the agent's web_search tool. Empty = no search. */
    AGENT_SEARCH_URL: z.string().optional().default(''),
    /** `0` turns off the read-only explorer sub-agent the built-in agent can delegate searches to. */
    AGENT_EXPLORE: envBoolean(true),
    /** Names of credentials an agent may ASK for (comma separated). Each value is read from the controller's own environment under that name; an administrator must approve every request. */
    AGENT_REQUESTABLE_SECRETS: z.string().optional().default(''),
    /** Kinds of request approved without a person, within safe limits: web_host, budget, resources (comma separated). Default: budget. */
    AGENT_AUTO_APPROVE: z.string().optional().default('budget'),
    AGENT_HOST_PORT: z.coerce.number().int().min(1).max(65535).default(8790),
    AGENT_HOST_TOKEN: z.string().optional(),
    AGENT_AHP_PROTOCOL_VERSIONS: z.string().default('1.0.0'),
    /** Provider id advertised by the host: `copilotcli`, `claude` or `codex` (`copilot` is accepted as an alias of `copilotcli`). */
    AGENT_PROVIDER: z.string().default('copilotcli'),
    /**
     * GitHub token handed to the agent host over AHP `authenticate` for the
     * `https://api.github.com` protected resource (GitHub Copilot). Controller-held;
     * never written to the worker's environment, logs, events or artifacts.
     */
    AGENT_PROVIDER_GITHUB_TOKEN: z.string().optional().default(''),
    /**
     * Comma-separated NAMES of controller env vars forwarded into every worker
     * (e.g. ANTHROPIC_API_KEY for the `claude` provider). Operator-defined only;
     * an issue author can never choose them.
     */
    AGENT_WORKER_ENV_ALLOWLIST: z.string().optional().default(''),
    /** Prices per million tokens, by model (see packages/api-contracts/modules/agent-jobs/pricing.ts). Empty = no cost estimate. */
    AGENT_MODEL_PRICES: z.string().optional().default(''),
    AGENT_PRICE_CURRENCY: z.string().optional().default('USD'),
    /** Directory of third-party plugins (`<dir>/<name>/index.mjs`). Empty = none. Plugins run in-process: only install code you trust. */
    PLUGINS_DIR: z.string().optional().default(''),
    /**
     * Lets an administrator install plugins from the dashboard (a URL + the file's SHA-256). Off by default because a
     * plugin is code that runs inside the controller with its privileges. Needs PLUGINS_DIR.
     */
    PLUGINS_INSTALL_ENABLED: envBoolean(false),
    /** Dev switch: `local` enables the local git host platform (used by the e2e scripts). */
    /** Platforms that start enabled when the dashboard has not chosen yet (comma separated ids, e.g. `github,jira`). Empty = all start off. */
    PLATFORMS_ENABLED: z.string().optional().default(''),
    /** Code host adapter: `github` (App installation tokens) or `local` (bare repos under AGENT_LOCAL_GIT_ROOT; dev/E2E). */
    AGENT_REPOSITORY_GATEWAY: z.enum(['github', 'local']).default('github'),
    /** Root for the `local` gateway: repository `owner/name` maps to `<root>/owner/name.git`. */
    AGENT_LOCAL_GIT_ROOT: z.string().optional().default(''),
    /** Upper bound on the result patch collected from a worker. */
    AGENT_MAX_PATCH_BYTES: z.coerce.number().int().min(1024).max(256 * 1024 * 1024).default(10 * 1024 * 1024),
    /** Reject any single changed file above this size. */
    AGENT_MAX_FILE_BYTES: z.coerce.number().int().min(1024).default(5 * 1024 * 1024),
    AGENT_GLOBAL_MAX_CONCURRENT: z.coerce.number().int().min(1).max(100).default(4),
    AGENT_JOB_TIMEOUT_SECONDS: z.coerce.number().int().min(30).max(86400).default(900),
    AGENT_SCHEDULER_INTERVAL_MS: z.coerce.number().int().min(500).max(60000).default(5000),
    AGENT_PUBLISH_DRAFT_PR: envBoolean(true),
    AGENT_WORKSPACE_ROOT: z.string().default('/tmp/agent-platform-workspaces'),
    /** Where workers reach this API for the platform MCP endpoint (`/mcp/platform`). */
    AGENT_PLATFORM_URL: z.string().optional().default('http://api:3005'),
});

export type Env = z.infer<typeof envSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
    return envSchema.parse(source);
}
