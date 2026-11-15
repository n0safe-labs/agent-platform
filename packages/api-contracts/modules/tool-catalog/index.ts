import { oc } from '@orpc/contract';
import { z } from 'zod';
import { agentRoleSchema } from '../agent-jobs/schemas';

/** Where a tool comes from: the harness's own toolset, or the platform MCP server. */
export const toolSourceSchema = z.enum(['native', 'platform']);
/** What a tool touches: files (read/write), a shell, the network, or the platform's own records. */
export const toolAccessSchema = z.enum(['read', 'write', 'shell', 'network', 'platform']);
/** `free` runs at once; `approval` always needs a grant; `sometimes` needs one outside the job's own things. */
export const toolApprovalSchema = z.enum(['free', 'approval', 'sometimes']);

export const catalogToolSchema = z.object({
    id: z.string(),
    name: z.string(),
    source: toolSourceSchema,
    description: z.string(),
    access: toolAccessSchema,
    write: z.boolean(),
    /** `null` for native tools: the harness, not a grant, decides. */
    approval: toolApprovalSchema.nullable(),
    /** Roles it is offered to (for the selected role: whether it is offered at all). */
    roles: z.array(z.string()),
    available: z.boolean(),
});
export type CatalogTool = z.infer<typeof catalogToolSchema>;

/** Read-only catalogue of the tools a job can be offered, and which roles get them. Routes: /tool-catalog/* */
export const toolCatalogContract = oc.tag('Tool catalog').prefix('/tool-catalog').router({
    list: oc
        .route({ method: 'GET', path: '/list', summary: 'Every native and platform tool with its access, approval and available roles' })
        .input(z.object({ role: agentRoleSchema.optional() }))
        .output(z.object({ tools: z.array(catalogToolSchema) })),
});
