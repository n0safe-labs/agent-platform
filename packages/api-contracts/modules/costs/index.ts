import { oc } from '@orpc/contract';
import { z } from 'zod';

/**
 * What agent jobs cost: tokens as the agent host reported them, a cost where a price for the model is known, and the
 * monthly budgets set in Settings. Read-only; any member reads. Routes: /costs/*
 */
export const costPeriodSchema = z.enum(['today', 'week', 'month', '30d']);
export type CostPeriod = z.infer<typeof costPeriodSchema>;

export const budgetStateSchema = z.enum(['ok', 'warn', 'over']);
export type BudgetState = z.infer<typeof budgetStateSchema>;

export const jobCostSchema = z.object({
    jobId: z.string(),
    scope: z.string(),
    provider: z.string(),
    model: z.string(),
    inputTokens: z.number(),
    outputTokens: z.number(),
    cachedTokens: z.number(),
    /** Null = no price known for the model. */
    costUsd: z.number().nullable(),
    priced: z.boolean(),
    calls: z.number(),
    updatedAt: z.string(),
});
export type JobCost = z.infer<typeof jobCostSchema>;

export const costsOverviewSchema = z.object({
    period: costPeriodSchema,
    since: z.string(),
    currency: z.string(),
    totals: z.object({ costUsd: z.number(), inputTokens: z.number(), outputTokens: z.number(), jobs: z.number(), pricedJobs: z.number(), unpricedJobs: z.number() }),
    byDay: z.array(z.object({ day: z.string(), costUsd: z.number(), tokens: z.number() })),
    byProject: z.array(z.object({ scope: z.string(), costUsd: z.number(), jobs: z.number(), monthCostUsd: z.number(), budget: z.number().nullable(), percent: z.number().nullable(), state: budgetStateSchema })),
    byModel: z.array(z.object({ provider: z.string(), model: z.string(), costUsd: z.number(), tokens: z.number(), jobs: z.number(), priced: z.boolean() })),
    topJobs: z.array(z.object({ id: z.string(), title: z.string(), role: z.string(), costUsd: z.number(), tokens: z.number() })),
    missingPrices: z.array(z.object({ provider: z.string(), model: z.string(), tokens: z.number() })),
    budgetsConfigured: z.boolean(),
});
export type CostsOverview = z.infer<typeof costsOverviewSchema>;

export const costsContract = oc.tag('Costs').prefix('/costs').router({
    overview: oc
        .route({ method: 'GET', path: '/overview', summary: 'Spend and tokens over a period, by day, project and model, with budget progress' })
        .input(z.object({ period: costPeriodSchema.default('month') }))
        .output(costsOverviewSchema),
    job: oc
        .route({ method: 'GET', path: '/job', summary: 'What one job cost; null when no usage was reported' })
        .input(z.object({ jobId: z.string().trim().min(1).max(64) }))
        .output(jobCostSchema.nullable()),
});
