import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { toast } from '@/components/app/kit';
import { orpc } from '@/lib/api';
import { readTestRecords, writeTestRecord, type McpTestRecord } from '@/lib/mcp-test-cache';

const noTools = (count: number) => `${count} tool${count === 1 ? '' : 's'}`;

/**
 * "Test connection" for one server, and "Test all" over the enabled ones: measures the browser round
 * trip, reports tool count or the error, and keeps the result in this browser so the catalog card and
 * the project tab show the same last test.
 */
export function useConnectionTest() {
    const [records, setRecords] = useState<Record<string, McpTestRecord>>(() => readTestRecords());
    const [testing, setTesting] = useState<Record<string, boolean>>({});
    const [runningAll, setRunningAll] = useState(false);
    const test = useMutation(orpc.mcp.test.mutationOptions());

    /** One server, no toast: the caller decides whether to report it alone or as a batch summary. */
    const testOne = async (server: { id: string; name: string }): Promise<McpTestRecord> => {
        setTesting((state) => ({ ...state, [server.id]: true }));
        const started = performance.now();
        const store = (record: McpTestRecord) => {
            setRecords((state) => ({ ...state, [server.id]: record }));
            writeTestRecord(server.id, record);
        };
        try {
            const value = await test.mutateAsync({ id: server.id });
            const record: McpTestRecord = { ok: value.ok, tools: value.tools, error: value.error, latencyMs: Math.round(performance.now() - started), at: new Date().toISOString() };
            store(record);
            return record;
        } catch (error) {
            const record: McpTestRecord = {
                ok: false,
                tools: [],
                error: error instanceof Error ? error.message : String(error),
                latencyMs: Math.round(performance.now() - started),
                at: new Date().toISOString(),
            };
            store(record);
            return record;
        } finally {
            setTesting((state) => ({ ...state, [server.id]: false }));
        }
    };

    const runTest = (server: { id: string; name: string }) => {
        void testOne(server).then((record) => {
            if (record.ok) toast.success(`${server.name}: ${noTools(record.tools.length)} in ${record.latencyMs} ms`);
            else toast.error(`${server.name}: ${record.error ?? 'Connection failed'}`);
        });
    };

    /**
     * Enabled servers one after another: a dead server costs one timeout, not a burst of parallel ones,
     * and each card fills in as its turn comes. Results land in the same cache as a single test.
     */
    const runAll = async (servers: ReadonlyArray<{ id: string; name: string }>) => {
        setRunningAll(true);
        const results: Array<{ name: string; record: McpTestRecord }> = [];
        try {
            for (const server of servers) results.push({ name: server.name, record: await testOne(server) });
        } finally {
            setRunningAll(false);
        }
        const failed = results.filter((entry) => !entry.record.ok);
        const tools = results.reduce((total, entry) => total + entry.record.tools.length, 0);
        const summary = `${results.length - failed.length} of ${results.length} answered · ${noTools(tools)}`;
        if (!failed.length) toast.success(summary);
        else toast.error(summary, { description: failed.map((entry) => `${entry.name}: ${entry.record.error ?? 'failed'}`).join(' · '), duration: 8000 });
        return failed.length;
    };

    return { records, testing, runningAll, runTest, runAll };
}
