/** What the platform hands every plugin. Plugins never touch the database or secrets storage directly. */

export interface PluginLogger {
    debug(message: string): void;
    info(message: string): void;
    warn(message: string): void;
    error(message: string): void;
}

/** Small JSON key-value store, private to the plugin (and optionally encrypted at rest). */
export interface PluginStore {
    get<T = unknown>(key: string): Promise<T | null>;
    set(key: string, value: unknown, options?: { encrypt?: boolean }): Promise<void>;
    delete(key: string): Promise<void>;
}

export interface PluginUrls {
    /** Browser-facing API base (stable; registered with hosts as redirect/callback). */
    api: string;
    /** Dashboard base. */
    web: string;
    /** Public base where the host's servers can reach the API (a tunnel hostname, a real domain). */
    publicApi: string;
}

export interface PluginContext {
    readonly pluginId: string;
    readonly logger: PluginLogger;
    /** Operator-configured, non-secret values (defaults applied). */
    readonly config: Readonly<Record<string, string | number | boolean | string[] | undefined>>;
    /** A configured secret (dashboard value, else the field's legacy env var). */
    secret(key: string): string | undefined;
    readonly store: PluginStore;
    readonly urls: PluginUrls;
    /** Plain `fetch`; plugins should use it so the platform can add proxies/timeouts in one place. */
    readonly fetch: typeof fetch;
    /** Tell the dashboard something changed (it refreshes the affected views live). */
    notify(topic: 'directory' | 'bot' | 'plugins' | 'policies'): void;
}
