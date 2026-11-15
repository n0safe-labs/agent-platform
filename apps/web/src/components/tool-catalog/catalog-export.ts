import type { CatalogTool } from '@agent-platform/api-contracts';

/** One quoted cell when the value could break the row (a comma, a quote, a line break). */
function csvCell(value: string): string {
    return /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** The shown tools as CSV: what each is, what it touches, and whose toolbox offers it. */
export function toolCatalogCsv(tools: ReadonlyArray<CatalogTool>): string {
    const rows = tools.map((tool) =>
        [tool.id, tool.name, tool.source, tool.access, String(tool.write), tool.approval ?? '', tool.roles.join('; ')].map(csvCell).join(','),
    );
    return ['id,name,source,access,write,approval,roles', ...rows].join('\n') + '\n';
}

export interface RoleMatrixRow {
    id: string;
    name: string;
    /** One entry per role, in the order the caller passed them. */
    offered: boolean[];
}

/** Platform tools × roles, as a grid. Native tools are offered to every role, so they would only add rows of ticks. */
export function roleMatrix(tools: ReadonlyArray<CatalogTool>, roles: ReadonlyArray<string>): RoleMatrixRow[] {
    return tools
        .filter((tool) => tool.source === 'platform')
        .map((tool) => ({ id: tool.id, name: tool.name, offered: roles.map((role) => tool.roles.includes(role)) }));
}
