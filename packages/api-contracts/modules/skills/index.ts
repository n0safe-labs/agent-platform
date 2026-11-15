import { oc } from '@orpc/contract';
import { z } from 'zod';

const scope = z.string().trim().min(1).max(200);
const projectScope = z.string().trim().min(3).max(200);
const key = z.string().trim().min(1).max(120);

const surface = z.enum(['chat', 'job', 'workflow']);
const dependency = z.object({
    type: z.enum(['skill', 'tool', 'capability']),
    key: z.string().max(120).optional(),
    name: z.string().max(120).optional(),
    version: z.coerce.number().int().min(1).optional(),
});
const testCase = z.object({
    name: z.string().max(200),
    task: z.string().max(20_000),
    expected: z.object({
        contains: z.array(z.string().max(2_000)).max(50).optional(),
        notContains: z.array(z.string().max(2_000)).max(50).optional(),
        patterns: z.array(z.string().max(2_000)).max(50).optional(),
    }),
});
const skillInput = z.object({
    name: z.string().trim().min(1).max(200),
    description: z.string().max(2_000),
    instructions: z.string().min(1).max(50_000),
    enabled: z.boolean().optional(),
    tags: z.array(z.string().max(60)).max(50).optional(),
    surfaces: z.array(surface).min(1).optional(),
    dependencies: z.array(dependency).max(50).optional(),
    testCases: z.array(testCase).max(50).optional(),
});
const skillView = skillInput.extend({
    enabled: z.boolean(),
    tags: z.array(z.string()),
    surfaces: z.array(surface),
    dependencies: z.array(dependency),
    testCases: z.array(testCase),
    scope: z.string(),
    key: z.string(),
    documentVersion: z.number(),
    createdBy: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
});
const resolved = z.object({
    key: z.string(),
    scope: z.string(),
    version: z.number(),
    name: z.string(),
    description: z.string(),
    instructions: z.string(),
    tags: z.array(z.string()),
    surfaces: z.array(surface),
    dependencies: z.array(dependency),
});
const binding = z.object({ version: z.number().nullable(), enabled: z.boolean(), priority: z.number() });
const bindingView = binding.extend({ scope: z.string(), key: z.string(), documentVersion: z.number(), createdBy: z.string().nullable(), updatedAt: z.string() });
const checkResult = z.object({
    case: z.string(),
    kind: z.enum(['contains', 'notContains', 'pattern']),
    value: z.string(),
    passed: z.boolean(),
    message: z.string(),
});
const usageRow = z.object({
    key: z.string(),
    count: z.number(),
    jobs: z.number(),
    lastUsed: z.string(),
    repositories: z.array(z.string()),
});

/** Skill definitions, per-project bindings, resolution and SKILL.md import/export. Routes: /skills/* */
export const skillsContract = oc.tag('Skills').prefix('/skills').router({
    list: oc
        .route({ method: 'GET', path: '/list', summary: 'Every skill visible to a project (project and global)' })
        .input(z.object({ projectScope: projectScope.optional() }))
        .output(z.object({ skills: z.array(skillView) })),
    get: oc
        .route({ method: 'GET', path: '/get', summary: 'One skill, optionally an exact document version' })
        .input(z.object({ scope, key, version: z.coerce.number().int().min(1).optional() }))
        .output(z.object({ skill: skillView })),
    versions: oc
        .route({ method: 'GET', path: '/versions', summary: 'Every version of one skill, newest first' })
        .input(z.object({ scope, key }))
        .output(z.object({ versions: z.array(skillView) })),
    create: oc
        .route({ method: 'POST', path: '/create', summary: 'Register a skill under a scope and key' })
        .input(z.object({ scope, key, skill: skillInput }))
        .output(z.object({ skill: skillView })),
    duplicate: oc
        .route({ method: 'POST', path: '/duplicate', summary: 'Copy the current skill definition to a new key, optionally in another scope' })
        .input(z.object({ scope, key, toKey: key, toScope: scope.optional() }))
        .output(z.object({ skill: skillView })),
    update: oc
        .route({ method: 'POST', path: '/update', summary: 'Store a new version of a skill (fields left out are kept)' })
        .input(z.object({ scope, key, patch: skillInput.partial() }))
        .output(z.object({ skill: skillView })),
    remove: oc
        .route({ method: 'POST', path: '/remove', summary: 'Remove every version of a skill and its binding' })
        .input(z.object({ scope, key }))
        .output(z.object({ removed: z.number() })),
    bindings: oc
        .route({ method: 'GET', path: '/bindings', summary: 'Bindings of a project, with pins and priorities' })
        .input(z.object({ projectScope }))
        .output(z.object({ bindings: z.array(bindingView) })),
    bind: oc
        .route({ method: 'POST', path: '/bind', summary: 'Enable, disable or pin a skill for a project' })
        .input(z.object({ projectScope, key, binding: binding.partial() }))
        .output(z.object({ binding: bindingView })),
    unbind: oc
        .route({ method: 'POST', path: '/unbind', summary: 'Drop a project binding' })
        .input(z.object({ projectScope, key }))
        .output(z.object({ removed: z.number() })),
    resolve: oc
        .route({ method: 'GET', path: '/resolve', summary: 'Effective skills in dependency order, with conflicts and missing keys' })
        .input(z.object({ projectScope }))
        .output(z.object({ resolution: z.object({ skills: z.array(resolved), conflicts: z.array(z.object({ type: z.enum(['version', 'disabled', 'cycle']), key: z.string(), message: z.string() })), missing: z.array(z.string()) }) })),
    autocomplete: oc
        .route({ method: 'GET', path: '/autocomplete', summary: 'Ranked skill suggestions for a chat, job or workflow picker' })
        .input(z.object({ projectScope, query: z.string().max(200).optional(), surface: surface.optional(), limit: z.coerce.number().int().min(1).max(50).optional() }))
        .output(z.object({ skills: z.array(z.object({ key: z.string(), scope: z.string(), version: z.number(), name: z.string(), description: z.string(), tags: z.array(z.string()), surfaces: z.array(surface) })) })),
    importMarkdown: oc
        .route({ method: 'POST', path: '/import', summary: 'Import a SKILL.md file; local test cases survive' })
        .input(z.object({ scope, key, markdown: z.string().min(1).max(200_000) }))
        .output(z.object({ skill: skillView })),
    exportMarkdown: oc
        .route({ method: 'GET', path: '/export', summary: 'Render a skill as SKILL.md' })
        .input(z.object({ scope, key, version: z.coerce.number().int().min(1).optional() }))
        .output(z.object({ markdown: z.string() })),
    test: oc
        .route({ method: 'POST', path: '/test', summary: 'Score one sample against a skill’s declared contains, notContains and regex checks' })
        .input(z.object({ scope, key, sample: z.string().max(200_000) }))
        .output(
            z.object({
                result: z.object({
                    scope: z.string(),
                    key: z.string(),
                    documentVersion: z.number(),
                    passed: z.boolean(),
                    checks: z.array(checkResult),
                }),
            }),
        ),
    usage: oc
        .route({ method: 'GET', path: '/usage', summary: 'How often each skill appeared in agent prompts over a window' })
        .input(z.object({ projectScope: projectScope.optional(), days: z.coerce.number().int().min(1).max(365).optional() }))
        .output(z.object({ since: z.string(), usage: z.array(usageRow) })),
});
