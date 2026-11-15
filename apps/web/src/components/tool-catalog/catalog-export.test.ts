import { describe, expect, it } from 'vitest';
import type { CatalogTool } from '@agent-platform/api-contracts';
import { roleMatrix, toolCatalogCsv } from './catalog-export';

function tool(overrides: Partial<CatalogTool> & Pick<CatalogTool, 'id'>): CatalogTool {
    return {
        id: overrides.id,
        name: overrides.name ?? overrides.id,
        source: overrides.source ?? 'platform',
        description: '',
        access: overrides.access ?? 'platform',
        write: overrides.write ?? false,
        approval: overrides.approval === undefined ? 'free' : overrides.approval,
        roles: overrides.roles ?? [],
        available: overrides.available ?? true,
    };
}

describe('toolCatalogCsv', () => {
    it('writes the header and one row per tool, with approval and roles', () => {
        const csv = toolCatalogCsv([
            tool({ id: 'ticket_create', write: true, approval: 'approval', roles: ['issue_triage', 'investigator'] }),
            tool({ id: 'read_file', name: 'Read file', source: 'native', access: 'read', approval: null, roles: ['issue_solver'] }),
        ]);
        expect(csv).toBe(
            ['id,name,source,access,write,approval,roles', 'ticket_create,ticket_create,platform,platform,true,approval,issue_triage; investigator', 'read_file,Read file,native,read,false,,issue_solver'].join('\n') + '\n',
        );
    });

    it('quotes cells holding a comma, a quote or a line break', () => {
        const csv = toolCatalogCsv([tool({ id: 'x', name: 'a,b "c"\nd' })]);
        expect(csv).toContain('x,"a,b ""c""\nd",platform,platform,false,free,');
    });

    it('still ends with a newline for an empty list', () => {
        expect(toolCatalogCsv([])).toBe('id,name,source,access,write,approval,roles\n');
    });
});

describe('roleMatrix', () => {
    it('keeps platform tools only and follows the role order given', () => {
        const rows = roleMatrix(
            [
                tool({ id: 'ticket_create', roles: ['issue_triage'] }),
                tool({ id: 'read_file', source: 'native', access: 'read', approval: null, roles: ['issue_solver', 'issue_triage'] }),
                tool({ id: 'knowledge_write', roles: ['investigator', 'issue_triage'] }),
            ],
            ['issue_solver', 'issue_triage', 'investigator'],
        );
        expect(rows).toEqual([
            { id: 'ticket_create', name: 'ticket_create', offered: [false, true, false] },
            { id: 'knowledge_write', name: 'knowledge_write', offered: [false, true, true] },
        ]);
    });

    it('gives every row one cell per role, even for a role nobody gets', () => {
        const rows = roleMatrix([tool({ id: 'a', roles: ['issue_triage'] })], ['issue_solver', 'issue_triage']);
        expect(rows[0].offered).toHaveLength(2);
        expect(rows[0].offered).toEqual([false, true]);
        expect(roleMatrix([tool({ id: 'a' })], [])[0].offered).toEqual([]);
    });
});
