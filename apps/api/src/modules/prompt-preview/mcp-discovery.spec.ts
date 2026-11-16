import { describe, expect, it } from 'vitest';
import { discoveryNote, scopeMcpByRole, type DiscoveredMcpTool } from './mcp-discovery';

const tool = (name: string, source: DiscoveredMcpTool['source'] = 'platform', access: DiscoveredMcpTool['access'] = 'read'): DiscoveredMcpTool => ({ name, source, access });

describe('scopeMcpByRole', () => {
    it('keeps reads and drops writes for a read-only role', () => {
        const result = scopeMcpByRole([tool('ticket_get'), tool('ticket_comment', 'platform', 'write'), tool('shell', 'extension', 'write')], 'code_reviewer');
        expect(result.tools.map((entry) => entry.name)).toEqual(['ticket_get']);
        expect(result.skipped.map((entry) => entry.name)).toEqual(['ticket_comment', 'shell']);
    });

    it('keeps writes for a writing role', () => {
        const result = scopeMcpByRole([tool('ticket_comment', 'platform', 'write')], 'issue_solver');
        expect(result.tools).toHaveLength(1);
        expect(result.skipped).toEqual([]);
    });
});

describe('discoveryNote', () => {
    it('groups the effective tools by source', () => {
        const note = discoveryNote({
            tools: [tool('memory_search'), tool('acme__deploy', 'extension'), tool('grafana', 'server')],
            servers: ['grafana'],
        });
        expect(note).toContain('platform: memory_search');
        expect(note).toContain('project extensions: acme__deploy');
        expect(note).toContain('project MCP servers: grafana');
    });

    it('says so when nothing is available', () => {
        expect(discoveryNote({ tools: [], servers: [] })).toContain('No MCP tools');
    });
});
