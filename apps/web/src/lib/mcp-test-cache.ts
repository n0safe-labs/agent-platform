/** Last MCP connection test per server, kept in this browser so the catalog and each project tab agree. */

export interface McpTestRecord {
    ok: boolean;
    tools: string[];
    error: string | null;
    /** Browser round trip, so it includes the API hop as well as the server handshake. */
    latencyMs: number;
    /** ISO timestamp of the test. */
    at: string;
}

export type McpHealth = 'ok' | 'error' | 'untested' | 'disabled';

const STORAGE_KEY = 'agent-platform.mcp-tests.v1';
const KEEP = 50;

function isRecord(value: unknown): value is McpTestRecord {
    if (!value || typeof value !== 'object') return false;
    const record = value as Record<string, unknown>;
    return (
        typeof record.ok === 'boolean' &&
        Array.isArray(record.tools) &&
        record.tools.every((tool) => typeof tool === 'string') &&
        (record.error === null || typeof record.error === 'string') &&
        typeof record.latencyMs === 'number' &&
        Number.isFinite(record.latencyMs) &&
        typeof record.at === 'string'
    );
}

export function readTestRecords(): Record<string, McpTestRecord> {
    if (typeof window === 'undefined') return {};
    try {
        const parsed = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}') as unknown;
        if (!parsed || typeof parsed !== 'object') return {};
        const records: Record<string, McpTestRecord> = {};
        for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
            if (isRecord(value)) records[key] = value;
        }
        return records;
    } catch {
        return {};
    }
}

export function writeTestRecord(id: string, record: McpTestRecord): void {
    if (typeof window === 'undefined') return;
    try {
        const all = readTestRecords();
        all[id] = record;
        const newest = Object.fromEntries(Object.entries(all).sort(([, a], [, b]) => b.at.localeCompare(a.at)).slice(0, KEEP));
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(newest));
    } catch {
        // Private mode or a full quota: the page keeps its in-memory copy, which is enough for this visit.
    }
}

/** What the badge says: a server off globally is disabled whatever the last test said. */
export function serverHealth(enabled: boolean, record: McpTestRecord | undefined): McpHealth {
    if (!enabled) return 'disabled';
    if (!record) return 'untested';
    return record.ok ? 'ok' : 'error';
}
