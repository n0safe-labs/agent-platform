/** Pure helpers behind the environment form: kinds, endpoints, facts, "also serves", protection. No UI. */

export const SUGGESTED_KINDS = ['production', 'staging', 'preview', 'local', 'other'] as const;
export const ENDPOINT_TYPES = ['web', 'api', 'admin', 'docs', 'health'] as const;

export interface EndpointRow {
    name: string;
    url: string;
    type: string;
    notes: string;
}
export interface FactRow {
    key: string;
    value: string;
}

export const emptyEndpoint = (): EndpointRow => ({ name: '', url: '', type: 'web', notes: '' });

/** Production is protected unless somebody says otherwise. */
export function defaultProtected(kind: string): boolean {
    return kind.trim().toLowerCase() === 'production';
}

/** The explicit choice wins; without one, the kind decides. */
export function effectiveProtected(kind: string, choice: boolean | null | undefined): boolean {
    return choice ?? defaultProtected(kind);
}

/** A protected environment is never written to, whatever else is set. */
export function effectiveAllowWrites(allowWrites: boolean, isProtected: boolean): boolean {
    return allowWrites && !isProtected;
}

/** Rows without a name and an address are dropped; the rest are trimmed. */
export function cleanEndpoints(rows: EndpointRow[]): EndpointRow[] {
    return rows
        .map((row) => ({ name: row.name.trim(), url: row.url.trim(), type: row.type.trim() || 'web', notes: row.notes.trim() }))
        .filter((row) => row.name && row.url);
}

/** The first row that is half filled in, as a sentence, or null. */
export function endpointProblem(rows: EndpointRow[]): string | null {
    for (const row of rows) {
        const name = row.name.trim();
        const url = row.url.trim();
        if ((name || url) && !(name && url)) return 'Each address needs a name and a URL.';
    }
    return null;
}

export function factsToRows(facts: Record<string, string>): FactRow[] {
    return Object.entries(facts).map(([key, value]) => ({ key, value }));
}

/** Rows with a key become a record; a repeated key keeps the last value. */
export function rowsToFacts(rows: FactRow[]): Record<string, string> {
    const facts: Record<string, string> = {};
    for (const row of rows) {
        const key = row.key.trim().slice(0, 40);
        if (key) facts[key] = row.value.trim().slice(0, 300);
    }
    return facts;
}

/** Add a project or repository to the list: trimmed, no empty value, no duplicate. */
export function addApplies(list: string[], value: string): string[] {
    const next = value.trim();
    if (!next || list.includes(next)) return list;
    return [...list, next];
}

/** "Project github:owner/repo", "Repository gitlab:group/app", "Organisation". */
export function appliesLabel(scope: string): string {
    if (scope === 'global') return 'Organisation';
    if (scope.startsWith('repo:')) return scope.slice(5);
    return scope;
}

/** Kinds to suggest, putting the ones already in use after the standard ones. */
export function kindSuggestions(inUse: string[]): string[] {
    const seen = new Set<string>(SUGGESTED_KINDS);
    const extra = [...new Set(inUse.map((kind) => kind.trim()).filter(Boolean))].filter((kind) => !seen.has(kind)).sort();
    return [...SUGGESTED_KINDS, ...extra];
}

const ORDER = ['production', 'staging', 'preview', 'local', 'other'];
/** Environments listed in a stable order: standard kinds first, then the custom ones, then by name. */
export function compareEnvironments(a: { kind: string; name: string }, b: { kind: string; name: string }): number {
    const rank = (kind: string) => {
        const at = ORDER.indexOf(kind);
        return at === -1 ? ORDER.length : at;
    };
    return rank(a.kind) - rank(b.kind) || a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name);
}

export const LINK_KIND_LABEL: Record<string, string> = {
    note: 'Note',
    knowledge_source: 'Knowledge source',
    knowledge_doc: 'Knowledge page',
    memory: 'Memory',
};
