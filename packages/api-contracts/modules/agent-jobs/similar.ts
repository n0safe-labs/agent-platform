import { oc } from '@orpc/contract';
import { z } from 'zod';
import { agentSimilarIssueSchema } from './schemas';

export const agentSimilarIssuesInput = z.object({
    platform: z.string().max(64).optional(),
    repositoryFullName: z.string().min(2),
    title: z.string().min(1).max(500),
    body: z.string().max(20000).optional(),
    excludeNumber: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().min(1).max(50).default(10),
    /** Optional: also scan the configured scope repositories. */
    includeScopedRepositories: z.boolean().default(false),
});

export const agentSimilarIssuesOutput = z.object({
    similar: z.array(agentSimilarIssueSchema),
    scanned: z.number(),
});

export const agentSimilarIssuesContract = oc
    .route({
        method: 'GET',
        path: '/similar',
        summary: 'Find issues similar to the given title/body (duplicate detection)',
    })
    .input(agentSimilarIssuesInput)
    .output(agentSimilarIssuesOutput);
