/**
 * Export/import of the MCP registry as JSON. Tokens never leave the server, so a file holds
 * name/url/enabled only: importing a server keeps whatever token is already stored for that name.
 */

export interface McpConfigEntry {
    name: string;
    url: string;
    enabled: boolean;
}

const NAME = /^[a-zA-Z0-9_-]{2,40}$/;

export interface McpImportRow extends McpConfigEntry {
    /** Position in the file, so the preview and the per-row results line up. */
    index: number;
    /** `create` when no server has this name; `update` overwrites that server's url and enabled. */
    action: 'create' | 'update';
    /** Why the row is skipped; null when it will be imported. */
    error: string | null;
}

function isHttpUrl(value: string): boolean {
    if (!/^https?:\/\//i.test(value)) return false;
    try {
        return new URL(value).protocol === 'http:' || new URL(value).protocol === 'https:';
    } catch {
        return false;
    }
}

export function exportMcpConfig(servers: ReadonlyArray<McpConfigEntry>): string {
    return JSON.stringify({ version: 1, servers: servers.map(({ name, url, enabled }) => ({ name, url, enabled })) }, null, 2);
}

/** Throws on a file that is not JSON or has no server list; per-row problems are reported on the row instead. */
export function parseMcpConfig(text: string, existingNames: ReadonlyArray<string> = []): McpImportRow[] {
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        throw new Error('The file is not valid JSON.');
    }
    const list = Array.isArray(parsed) ? parsed : (parsed as { servers?: unknown } | null)?.servers;
    if (!Array.isArray(list)) throw new Error('Expected an object with a "servers" array, or an array of servers.');

    const known = new Set(existingNames);
    const seen = new Set<string>();
    return list.map((entry, index) => {
        const row = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : {};
        const name = typeof row.name === 'string' ? row.name.trim() : '';
        const url = typeof row.url === 'string' ? row.url.trim() : '';
        const enabled = row.enabled === undefined ? true : row.enabled;
        const error =
            !NAME.test(name)
                ? 'Name must be 2-40 characters: letters, numbers, "-" or "_"'
                : !isHttpUrl(url)
                  ? 'Address must be a valid http(s) URL'
                  : typeof enabled !== 'boolean'
                    ? 'Enabled must be true or false'
                    : seen.has(name)
                      ? 'Duplicate name in this file'
                      : null;
        if (!error) seen.add(name);
        return { index, name, url, enabled: enabled === true, action: known.has(name) ? 'update' : 'create', error };
    });
}
