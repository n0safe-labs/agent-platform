import { describe, expect, it } from 'vitest';
import { NATIVE_TOOLS } from '@agent-platform/plugin-sdk';
import { PLATFORM_TOOLS } from '@/modules/extensions/platform-mcp-toolbox';
import { toolCatalogue } from './tool-catalog.service';

describe('toolCatalogue', () => {
    it('lists every native and platform tool, with unique ids', () => {
        const tools = toolCatalogue();
        expect(tools).toHaveLength(NATIVE_TOOLS.length + PLATFORM_TOOLS.length);
        expect(new Set(tools.map((tool) => tool.id)).size).toBe(tools.length);
        expect(tools.find((tool) => tool.id === 'write_file')).toMatchObject({ source: 'native', access: 'write', write: true, approval: null });
        expect(tools.find((tool) => tool.id === 'run_command')).toMatchObject({ access: 'shell', write: true });
    });

    it('marks sensitive platform tools and their roles', () => {
        const tools = toolCatalogue();
        expect(tools.find((tool) => tool.id === 'ticket_create')).toMatchObject({ source: 'platform', access: 'platform', write: true, approval: 'approval' });
        expect(tools.find((tool) => tool.id === 'knowledge_write')?.roles).toEqual(expect.arrayContaining(['investigator', 'issue_triage']));
        expect(tools.find((tool) => tool.id === 'ticket_create')?.roles).not.toContain('code_reviewer');
    });

    it('marks availability for a role without hiding anything', () => {
        const tools = toolCatalogue('code_reviewer');
        expect(tools).toHaveLength(NATIVE_TOOLS.length + PLATFORM_TOOLS.length);
        expect(tools.every((tool) => tool.source === 'native' || tool.available === tool.roles.includes('code_reviewer'))).toBe(true);
        expect(tools.find((tool) => tool.id === 'ticket_create')?.available).toBe(false);
    });
});
