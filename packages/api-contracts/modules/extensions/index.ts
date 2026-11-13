import { oc } from '@orpc/contract';
import { z } from 'zod';

/**
 * Extension plugins (tools for agents, pages in the dashboard, listeners, prompt text), what each was allowed to do, which
 * agents may use their tools, and how agent features are used across the platform.
 * Routes: /extensions/*
 */
export const extensionPermissionSchema = z.enum(['tools', 'ui', 'events', 'prompt', 'network']);

export const extensionToolInfoSchema = z.object({ name: z.string(), description: z.string(), readOnly: z.boolean() });
export const extensionPanelInfoSchema = z.object({ id: z.string(), title: z.string(), icon: z.string().nullable(), placement: z.enum(['nav', 'job']) });

export const extensionSchema = z.object({
    id: z.string(),
    name: z.string(),
    description: z.string(),
    version: z.string(),
    enabled: z.boolean(),
    ready: z.boolean(),
    detail: z.string().nullable(),
    /** What it asks for, and what an administrator granted. */
    requested: z.array(extensionPermissionSchema),
    granted: z.array(extensionPermissionSchema),
    network: z.array(z.string()),
    tools: z.array(extensionToolInfoSchema),
    panels: z.array(extensionPanelInfoSchema),
    /** Who may use its tools: empty roles/projects = nobody until set. */
    access: z.object({ roles: z.array(z.string()), projects: z.array(z.string()), allProjects: z.boolean(), disabledTools: z.array(z.string()) }),
    /** Calls in the last 7 days and how many failed. */
    calls7d: z.number(),
    errors7d: z.number(),
    lastCallAt: z.string().nullable(),
});

export const featureUsageSchema = z.object({
    /** `knowledge_search`, `capability_request`, `web_fetch`, `ext:<plugin>:<tool>`... */
    feature: z.string(),
    uses7d: z.number(),
    uses30d: z.number(),
    jobs30d: z.number(),
    lastUsedAt: z.string().nullable(),
});

export const usageDaySchema = z.object({ day: z.string(), total: z.number() });

export const extensionsContract = oc.tag('Extensions').prefix('/extensions').router({
    overview: oc
        .route({ method: 'GET', path: '/overview', summary: 'Extensions, their permissions and access' })
        .input(z.object({}))
        .output(z.object({ extensions: z.array(extensionSchema) })),
    grant: oc
        .route({ method: 'POST', path: '/grant', summary: 'Set which permissions an extension has' })
        .input(z.object({ id: z.string(), permissions: z.array(extensionPermissionSchema) }))
        .output(z.object({ extension: extensionSchema })),
    setAccess: oc
        .route({ method: 'POST', path: '/access', summary: 'Choose which roles and projects may use an extension’s tools' })
        .input(z.object({ id: z.string(), roles: z.array(z.string()).max(10), projects: z.array(z.string().max(200)).max(200), allProjects: z.boolean(), disabledTools: z.array(z.string()).max(50).default([]) }))
        .output(z.object({ extension: extensionSchema })),
    panels: oc
        .route({ method: 'GET', path: '/panels', summary: 'The pages granted extensions add to the dashboard' })
        .input(z.object({}))
        .output(z.object({ panels: z.array(z.object({ extensionId: z.string(), extensionName: z.string(), id: z.string(), title: z.string(), icon: z.string().nullable(), placement: z.enum(['nav', 'job']) })) })),
    usage: oc
        .route({ method: 'GET', path: '/usage', summary: 'How agent features are used' })
        .input(z.object({}))
        .output(z.object({ features: z.array(featureUsageSchema), days: z.array(usageDaySchema) })),
});
