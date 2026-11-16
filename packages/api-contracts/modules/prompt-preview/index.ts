import { oc } from '@orpc/contract';
import { z } from 'zod';
import { agentRoleSchema } from '../agent-jobs/schemas';

/** The parts of a prompt a project may switch off. */
export const promptSectionTogglesSchema = z.object({
    memory: z.boolean(),
    knowledge: z.boolean(),
    environments: z.boolean(),
    extensions: z.boolean(),
});
export type PromptSectionToggles = z.infer<typeof promptSectionTogglesSchema>;

/** A heading of the prompt as it was built, with its cost. `included: false` means it was switched off. */
export const promptSectionSchema = z.object({
    id: z.string(),
    label: z.string(),
    included: z.boolean(),
    /** Why it is not there (a disabled toggle, an empty source), or null when it is. */
    reason: z.string().nullable(),
    chars: z.number(),
    tokens: z.number(),
    text: z.string(),
});
export type PromptSection = z.infer<typeof promptSectionSchema>;

export const promptWarningSchema = z.object({
    section: z.string(),
    tokens: z.number(),
    message: z.string(),
});
export type PromptWarning = z.infer<typeof promptWarningSchema>;

export const promptToolSchema = z.object({
    name: z.string(),
    source: z.enum(['native', 'platform']),
    access: z.string(),
    /** Whether this project's preset lets it through. */
    offered: z.boolean(),
});
export type PromptTool = z.infer<typeof promptToolSchema>;

export const promptPreviewSchema = z.object({
    jobId: z.string().nullable(),
    /** `<platform>:<project>` whose toggles applied (the key for changing them). */
    scope: z.string(),
    repository: z.string(),
    role: z.string(),
    /** The exact instructions the agent would receive, with secret-shaped text redacted. */
    prompt: z.string(),
    /** Every part of that prompt, in order, plus the sections that were switched off. */
    sections: z.array(promptSectionSchema),
    toggles: promptSectionTogglesSchema,
    tools: z.array(promptToolSchema),
    /** Memories and knowledge matches chosen under their token budgets, best first. */
    memory: z.array(z.object({ id: z.string(), title: z.string(), scope: z.string(), pinned: z.boolean(), tokens: z.number() })),
    knowledge: z.array(z.object({ title: z.string(), source: z.string(), url: z.string().nullable(), score: z.number(), snippets: z.array(z.string()) })),
    budgets: z.object({ memoryTokens: z.number(), knowledgeTokens: z.number(), sectionTokens: z.number(), totalTokens: z.number() }),
    tokenEstimate: z.number(),
    warnings: z.array(promptWarningSchema),
    /** True when secret-shaped text was found and replaced. */
    redacted: z.boolean(),
});
export type PromptPreview = z.infer<typeof promptPreviewSchema>;

const previewInputSchema = z
    .object({
        /** Preview the job the platform would run: its config, memories and knowledge are read. */
        jobId: z.string().uuid().optional(),
        /** Preview without a job (the dashboard's "what will it get?" form). */
        repositoryFullName: z.string().trim().min(1).max(260).optional(),
        role: agentRoleSchema.optional(),
        issueNumber: z.number().int().min(0).optional(),
        issueTitle: z.string().max(300).optional(),
        issueBody: z.string().max(20_000).optional(),
        projectInstructions: z.string().max(20_000).optional(),
        repositoryInstructions: z.string().max(20_000).optional(),
        /** `<platform>:<project>` whose toggles apply; defaults to the job's (or the repository's) scope. */
        scope: z.string().trim().max(260).optional(),
    })
    .refine((value) => Boolean(value.jobId || value.repositoryFullName), { message: 'Give a jobId or a repositoryFullName' });

export const promptPreviewContract = oc.tag('Prompt preview').prefix('/prompt-preview').router({
    forJob: oc
        .route({ method: 'GET', path: '/job', summary: 'The exact prompt, sections, tools and token estimate a job will get' })
        .input(z.object({ jobId: z.string().uuid() }))
        .output(promptPreviewSchema),
    preview: oc
        .route({ method: 'POST', path: '/preview', summary: 'Build a prompt preview from a job or from explicit inputs, without running anything' })
        .input(previewInputSchema)
        .output(promptPreviewSchema),
    sections: oc
        .route({ method: 'GET', path: '/sections', summary: 'Which prompt sections this project switches on' })
        .input(z.object({ scope: z.string().trim().min(1).max(260) }))
        .output(z.object({ scope: z.string(), toggles: promptSectionTogglesSchema })),
    setSections: oc
        .route({ method: 'POST', path: '/sections', summary: 'Switch prompt sections on or off for one project' })
        .input(z.object({ scope: z.string().trim().min(1).max(260), toggles: promptSectionTogglesSchema }))
        .output(z.object({ scope: z.string(), toggles: promptSectionTogglesSchema })),
});

export type PromptPreviewContract = typeof promptPreviewContract;
