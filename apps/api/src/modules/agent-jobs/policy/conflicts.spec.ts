import { describe, expect, it } from 'vitest';
import { policyConflicts } from '@agent-platform/api-contracts';

const known = { tools: ['read_file', 'write_file', 'run_command'], capabilities: ['web_host', 'budget'] };

describe('policy conflict detection', () => {
    it('finds a tool that is both allowed and blocked', () => {
        expect(policyConflicts({ allowedTools: ['read_file'], blockedTools: ['read_file'] }, known)).toEqual([
            { field: 'allowedTools', value: 'read_file', message: '“read_file” is both allowed and blocked' },
        ]);
    });

    it('finds tool names the platform does not offer, on either list', () => {
        const conflicts = policyConflicts({ allowedTools: ['teleport'], blockedTools: ['ghost'] }, known);
        expect(conflicts.map((conflict) => [conflict.field, conflict.value])).toEqual([
            ['allowedTools', 'teleport'],
            ['blockedTools', 'ghost'],
        ]);
    });

    it('accepts an MCP server name on the deny list (it is not a native tool)', () => {
        expect(policyConflicts({ blockedTools: ['jira-mcp'] }, known)).toEqual([]);
    });

    it('finds hostnames that are not hostnames', () => {
        const conflicts = policyConflicts({ allowedWebHosts: ['pypi.org', 'http://x', 'localhost:8080'] }, known);
        expect(conflicts.map((conflict) => conflict.value)).toEqual(['http://x', 'localhost:8080']);
        expect(policyConflicts({ allowedWebHosts: ['PyPI.org'] }, known)).toEqual([]);
    });

    it('finds capability kinds the platform does not support', () => {
        expect(policyConflicts({ allowedCapabilities: ['web_host', 'telepathy'] }, known)).toMatchObject([{ field: 'allowedCapabilities', value: 'telepathy' }]);
    });

    it('says nothing about a clean overlay, and skips unknown-name checks when the catalogue is not loaded', () => {
        expect(policyConflicts({ allowedTools: ['read_file'], blockedTools: ['run_command'], allowedWebHosts: ['pypi.org'] }, known)).toEqual([]);
        expect(policyConflicts({ allowedTools: ['anything'] }, { tools: [], capabilities: [] })).toEqual([]);
    });
});
