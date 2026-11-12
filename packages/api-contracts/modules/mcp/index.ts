import { oc } from '@orpc/contract';
import { z } from 'zod';

/**
 * MCP (Model Context Protocol) servers administrators register so agent jobs can use
 * their tools and context. Tokens are write-only: only whether one is set is returned.
 * Routes: /mcp/*  (administrators)
 */
const httpUrl = z
    .string()
    .url()
    .max(2000)
    .refine((value) => /^https?:\/\//i.test(value), 'Expected an http(s) URL');

export const mcpServerSchema = z.object({
    id: z.string(),
    name: z.string(),
    url: z.string(),
    enabled: z.boolean(),
    /** Whether a token is stored. The token itself is never returned. */
    tokenSet: z.boolean(),
    updatedAt: z.string(),
});

export const mcpContract = oc.tag('MCP').prefix('/mcp').router({
    list: oc
        .route({ method: 'GET', path: '/list', summary: 'Registered MCP servers' })
        .input(z.object({}))
        .output(z.object({ servers: z.array(mcpServerSchema) })),
    save: oc
        .route({ method: 'POST', path: '/save', summary: 'Register or update an MCP server (an omitted token keeps the stored one)' })
        .input(
            z.object({
                id: z.string().uuid().optional(),
                name: z.string().trim().min(2).max(40).regex(/^[a-zA-Z0-9_-]+$/, 'Use letters, numbers, "-" or "_"'),
                url: httpUrl,
                token: z.string().max(4000).optional(),
                enabled: z.boolean().default(true),
            }),
        )
        .output(z.object({ server: mcpServerSchema })),
    remove: oc
        .route({ method: 'POST', path: '/remove', summary: 'Remove an MCP server' })
        .input(z.object({ id: z.string().uuid() }))
        .output(z.object({ removed: z.boolean() })),
    test: oc
        .route({ method: 'POST', path: '/test', summary: 'Connect and list the tools an MCP server exposes' })
        .input(z.object({ id: z.string().uuid() }))
        .output(z.object({ ok: z.boolean(), tools: z.array(z.string()), error: z.string().nullable() })),
});

export type McpContract = typeof mcpContract;
