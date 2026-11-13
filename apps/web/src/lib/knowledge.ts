/** Plain-language text and small checks for the Knowledge page. Pure: no React, no network. */

export type KnowledgeKind = 'text' | 'web' | 'plugin';

/** The badge for a source's kind: what it is made of, not the enum. */
export function sourceKindLabel(kind: KnowledgeKind, pluginName?: string | null): string {
    if (kind === 'text') return 'Pages written by hand';
    if (kind === 'web') return 'Website';
    return pluginName?.trim() || 'Plugin';
}

/** `global` is the whole organisation; anything else is `<platform>:<project>`. */
export function isGlobalScope(scope: string): boolean {
    return scope === 'global';
}

export function scopeLabel(scope: string): string {
    if (isGlobalScope(scope)) return 'Organisation';
    const at = scope.indexOf(':');
    return at > 0 ? scope.slice(at + 1) : scope;
}

/** Where a source's scope comes from, for the small caption under a project heading. */
export function scopePlatform(scope: string): string | null {
    const at = scope.indexOf(':');
    return isGlobalScope(scope) || at <= 0 ? null : scope.slice(0, at);
}

/** Sources grouped by scope: the organisation first, then projects alphabetically. Sources keep their order inside a group. */
export function groupByScope<T extends { scope: string }>(sources: T[]): Array<{ scope: string; sources: T[] }> {
    const groups = new Map<string, T[]>();
    for (const source of sources) {
        const list = groups.get(source.scope);
        if (list) list.push(source);
        else groups.set(source.scope, [source]);
    }
    return [...groups.entries()]
        .map(([scope, list]) => ({ scope, sources: list }))
        .sort((a, b) => (isGlobalScope(a.scope) ? -1 : isGlobalScope(b.scope) ? 1 : a.scope.localeCompare(b.scope)));
}

/** "every 24 hours", "daily", "weekly", or "only when you press Sync now". */
export function intervalLabel(hours: number): string {
    if (!hours || hours <= 0) return 'Only by hand';
    if (hours === 1) return 'Every hour';
    if (hours === 24) return 'Daily';
    if (hours === 168) return 'Weekly';
    if (hours % 24 === 0) return `Every ${hours / 24} days`;
    return `Every ${hours} hours`;
}

/** A page size the way a person reads it. */
export function sizeLabel(chars: number): string {
    if (chars < 1000) return `${chars} characters`;
    if (chars < 1_000_000) return `${(chars / 1000).toFixed(chars < 10_000 ? 1 : 0)}k characters`;
    return `${(chars / 1_000_000).toFixed(1)}M characters`;
}

/** Whether `text` is an http(s) address with a host. */
export function isWebUrl(text: string): boolean {
    try {
        const url = new URL(text);
        return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname.length > 0;
    } catch {
        return false;
    }
}

/**
 * The addresses typed into the "websites" box: one per line (commas and spaces also separate), blank lines ignored,
 * repeated addresses kept once. `invalid` lists what is not an http(s) address.
 */
export function parseUrlList(text: string): { urls: string[]; invalid: string[] } {
    const seen = new Set<string>();
    const urls: string[] = [];
    const invalid: string[] = [];
    for (const raw of text.split(/[\s,]+/)) {
        const entry = raw.trim();
        if (!entry || seen.has(entry)) continue;
        seen.add(entry);
        (isWebUrl(entry) ? urls : invalid).push(entry);
    }
    return { urls, invalid };
}

/** The configuration a web source is created with. */
export function webConfig(input: { urls: string[]; sitemap: string; maxPages: number; sameHost: boolean }): Record<string, string | number | boolean | string[]> {
    const config: Record<string, string | number | boolean | string[]> = { urls: input.urls, maxPages: input.maxPages, sameHost: input.sameHost };
    if (input.sitemap.trim()) config.sitemap = input.sitemap.trim();
    return config;
}
