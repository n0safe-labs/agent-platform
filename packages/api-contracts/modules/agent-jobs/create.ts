import { oc } from '@orpc/contract';
import { z } from 'zod';
import { agentJobDetailSchema } from './schemas';

export const agentJobCreateInput = z.object({
    /** Platform the item lives on; defaults to the primary platform. */
    platform: z.string().max(64).optional(),
    /** The work scope of the item: "owner/repo" on GitHub, the project key on Jira. The code repository comes from the binding. */
    repositoryFullName: z.string().min(2),
    issueNumber: z.coerce.number().int().positive(),
    /** What `issueNumber` refers to; pull requests are reviewed, issues are solved. */
    targetType: z.enum(['issue', 'pull_request']).optional(),
    issueTitle: z.string().max(500).optional(),
    issueUrl: z.string().url().optional(),
    baseRef: z.string().max(255).optional(),
    /** Optional extra instruction appended to the generated prompt. */
    prompt: z.string().max(20000).optional(),
    agentProvider: z.string().max(64).optional(),
    /** What the agent does; defaults from the kind (issues are solved, pull requests reviewed). */
    role: z.enum(['issue_solver', 'code_reviewer', 'issue_triage', 'qa_tester', 'investigator']).optional(),
    /** Deduplicates retried submissions from clients. */
    idempotencyKey: z.string().max(255).optional(),
    /** Higher is claimed first (default 0); ties run oldest first. */
    priority: z.coerce.number().int().min(-1000).max(1000).optional(),
});

export const agentJobCreateOutput = z.object({
    job: agentJobDetailSchema,
    created: z.boolean(),
});

export const agentJobCreateContract = oc
    .route({
        method: 'POST',
        path: '/create',
        summary: 'Create a manual agent job (authorized user)',
    })
    .input(agentJobCreateInput)
    .output(agentJobCreateOutput);
