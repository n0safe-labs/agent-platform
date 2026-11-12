/**
 * Which files an agent has really changed so far, read from its recorded tool calls. This is what the orchestrator trusts:
 * a claim says what an agent MEANS to change, the tool calls say what it DID.
 */
export interface ToolEventLike {
    type: string;
    payload?: Record<string, unknown> | null;
}

const WRITING = new Set([
    'write_file', 'replace_in_file', 'delete_file', 'move_file',
    'write', 'edit', 'multiedit', 'patch', 'apply_patch', 'create_file', 'replace_string_in_file',
]);

const PATH_KEYS = ['path', 'file_path', 'filePath', 'from', 'to'];

/** `{ repository: null, path }` for the main checkout; `.repos/owner__name/...` is another repository the job may write to. */
export interface Touched {
    repository: string | null;
    path: string;
}

function locate(raw: string): Touched | null {
    let value = raw.trim().replace(/^\/workspace\//, '').replace(/^\.\//, '').replace(/^\/+/, '');
    if (!value || value.startsWith('..') || value.includes('/../') || value === '.git' || value.startsWith('.git/') || value.startsWith('.scope/')) return null;
    const repos = /^\.repos\/([^/]+)\/(.+)$/.exec(value);
    if (repos) return { repository: repos[1].replace('__', '/'), path: repos[2] };
    return { repository: null, path: value };
}

export function touchedPaths(events: readonly ToolEventLike[]): Touched[] {
    const out = new Map<string, Touched>();
    for (const event of events) {
        if (event.type !== 'agent.tool.started') continue;
        const name = String(event.payload?.toolName ?? '').toLowerCase();
        if (!WRITING.has(name)) continue;
        let input: unknown = event.payload?.input;
        if (typeof input === 'string') {
            try {
                input = JSON.parse(input);
            } catch {
                continue;
            }
        }
        if (!input || typeof input !== 'object') continue;
        for (const key of PATH_KEYS) {
            const value = (input as Record<string, unknown>)[key];
            if (typeof value !== 'string') continue;
            const found = locate(value);
            if (found) out.set(`${found.repository ?? ''}|${found.path}`, found);
        }
    }
    return [...out.values()];
}
