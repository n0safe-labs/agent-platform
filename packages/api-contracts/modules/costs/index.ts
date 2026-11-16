import { oc } from '@orpc/contract';
import { z } from 'zod';

/**
 * What agent jobs cost: tokens as the agent host reported them, a cost where a price for the model is known, the monthly
 * budgets set in Settings and their enforcement. Reads are open to members; budget changes are administrators only.
 * Routes: /costs/*
 */
export const costPeriodSchema = z.enum(['today', 'week', 'month', '30d']);
export type CostPeriod = z.infer<typeof costPeriodSchema>;

export const budgetStateSchema = z.enum(['ok', 'warn', 'over']);
export type BudgetState = z.infer<typeof budgetStateSchema>;

/** notify only warns; block (pause) refuses new work; cancel also stops running jobs once the budget is reached. */
export const budgetActionSchema = z.enum(['notify', 'block', 'cancel']);
export type BudgetAction = z.infer<typeof budgetActionSchema>;

export const budgetSourceSchema = z.enum(['project', 'global', 'env', 'default']);
export type BudgetSource = z.infer<typeof budgetSourceSchema>;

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

export const modelLimitSchema = z.object({ model: z.string(), usd: z.number() });
export type ModelLimit = z.infer<typeof modelLimitSchema>;

/** One scope's effective budget (what applies there) plus its month-to-date spend and projection. */
export const budgetViewSchema = z.object({
    scope: z.string(),
    currency: z.string(),
    /** Null = no limit (the stored value was 0 or unset). */
    monthlyUsd: z.number().nullable(),
    softUsd: z.number().nullable(),
    perJobUsd: z.number().nullable(),
    action: budgetActionSchema,
    modelLimits: z.array(modelLimitSchema),
    sources: z.object({
        monthlyUsd: budgetSourceSchema,
        softUsd: budgetSourceSchema,
        perJobUsd: budgetSourceSchema,
        action: budgetSourceSchema,
        modelLimits: budgetSourceSchema,
    }),
    spentUsd: z.number(),
    projectedUsd: z.number(),
    percent: z.number().nullable(),
    state: budgetStateSchema,
    /** Alert thresholds reached so far: 50, 80 or 100. */
    levels: z.array(z.number()),
});
export type BudgetView = z.infer<typeof budgetViewSchema>;

const breakdown = { costUsd: z.number(), tokens: z.number(), jobs: z.number(), priced: z.boolean() };
const harnessSpendSchema = z.object({ harness: z.string(), ...breakdown, projectedUsd: z.number() });
const modelSpendSchema = z.object({ provider: z.string(), model: z.string(), ...breakdown, projectedUsd: z.number() });

export const costsOverviewSchema = z.object({
    period: costPeriodSchema,
    since: z.string(),
    currency: z.string(),
    totals: z.object({ costUsd: z.number(), inputTokens: z.number(), outputTokens: z.number(), jobs: z.number(), pricedJobs: z.number(), unpricedJobs: z.number() }),
    byDay: z.array(z.object({ day: z.string(), costUsd: z.number(), tokens: z.number() })),
    byProject: z.array(z.object({ scope: z.string(), costUsd: z.number(), jobs: z.number(), monthCostUsd: z.number(), budget: z.number().nullable(), percent: z.number().nullable(), state: budgetStateSchema })),
    byModel: z.array(z.object({ provider: z.string(), model: z.string(), costUsd: z.number(), tokens: z.number(), jobs: z.number(), priced: z.boolean() })),
    /** Harness (agent provider) spend for the selected period. */
    byHarness: z.array(z.object({ harness: z.string(), ...breakdown })),
    /** Current calendar month, regardless of the selected period: projection and per-harness / per-model spend. */
    month: z.object({
        spentUsd: z.number(),
        projectedUsd: z.number(),
        daysElapsed: z.number(),
        daysInMonth: z.number(),
        byHarness: z.array(harnessSpendSchema),
        byModel: z.array(modelSpendSchema),
    }),
    topJobs: z.array(z.object({ id: z.string(), title: z.string(), role: z.string(), costUsd: z.number(), tokens: z.number() })),
    missingPrices: z.array(z.object({ provider: z.string(), model: z.string(), tokens: z.number() })),
    budgetsConfigured: z.boolean(),
});
export type CostsOverview = z.infer<typeof costsOverviewSchema>;

export const allocationRowSchema = z.object({
    scope: z.string(),
    harness: z.string(),
    model: z.string(),
    jobs: z.number(),
    inputTokens: z.number(),
    outputTokens: z.number(),
    tokens: z.number(),
    /** Null when no job in the group had a known price. */
    costUsd: z.number().nullable(),
    priced: z.boolean(),
    budgetUsd: z.number().nullable(),
    percent: z.number().nullable(),
    state: budgetStateSchema,
});
export type AllocationRow = z.infer<typeof allocationRowSchema>;

export const allocationReportSchema = z.object({
    period: costPeriodSchema,
    since: z.string(),
    currency: z.string(),
    rows: z.array(allocationRowSchema),
    totals: z.object({ costUsd: z.number(), tokens: z.number(), jobs: z.number(), unpricedJobs: z.number() }),
});
export type AllocationReport = z.infer<typeof allocationReportSchema>;

export const budgetAlertSchema = z.object({
    id: z.string(),
    scope: z.string(),
    /** `YYYY-MM` (UTC). */
    month: z.string(),
    level: z.number(),
    kind: z.enum(['warning', 'exceeded']),
    message: z.string(),
    at: z.string(),
});
export type BudgetAlert = z.infer<typeof budgetAlertSchema>;

const scopeInput = z.string().trim().min(1).max(260);

export const budgetsContract = {
    budgets: oc
        .route({ method: 'GET', path: '/budgets', summary: 'Effective monthly budgets per scope with spend and projection' })
        .input(z.object({ /** `global` (default) or `<platform>:<project>`; omitted = every scope seen this month. */ scope: scopeInput.optional() }))
        .output(z.object({ currency: z.string(), views: z.array(budgetViewSchema) })),
    setBudget: oc
        .route({ method: 'POST', path: '/budgets/set', summary: 'Set budget limits for a scope (administrators); null resets one' })
        .input(
            z.object({
                scope: scopeInput,
                monthlyUsd: z.number().min(0).max(10_000_000).nullable().optional(),
                softUsd: z.number().min(0).max(10_000_000).nullable().optional(),
                perJobUsd: z.number().min(0).max(10_000_000).nullable().optional(),
                action: budgetActionSchema.nullable().optional(),
                /** `model=usd` entries; null resets the list. */
                modelLimits: z.array(z.string().trim().min(1).max(160)).max(100).nullable().optional(),
            }),
        )
        .output(budgetViewSchema),
    resetBudget: oc
        .route({ method: 'POST', path: '/budgets/reset', summary: 'Remove every budget override for a scope (administrators)' })
        .input(z.object({ scope: scopeInput }))
        .output(budgetViewSchema),
} as const;

export const costsContract = oc.tag('Costs').prefix('/costs').router({
    overview: oc
        .route({ method: 'GET', path: '/overview', summary: 'Spend and tokens over a period, by day, project, harness and model, with budget progress and the month projection' })
        .input(z.object({ period: costPeriodSchema.default('month') }))
        .output(costsOverviewSchema),
    job: oc
        .route({ method: 'GET', path: '/job', summary: 'What one job cost; null when no usage was reported' })
        .input(z.object({ jobId: z.string().trim().min(1).max(64) }))
        .output(jobCostSchema.nullable()),
    allocation: oc
        .route({ method: 'GET', path: '/allocation', summary: 'Allocation report: project, harness, model, jobs, tokens, cost and budget state' })
        .input(z.object({ period: costPeriodSchema.default('month') }))
        .output(allocationReportSchema),
    budgets: budgetsContract.budgets,
    setBudget: budgetsContract.setBudget,
    resetBudget: budgetsContract.resetBudget,
    alerts: oc
        .route({ method: 'GET', path: '/alerts', summary: 'Budget thresholds already announced (50%, 80%, 100%)' })
        .input(z.object({ limit: z.coerce.number().int().min(1).max(200).default(50), scope: scopeInput.optional() }))
        .output(z.object({ month: z.string(), alerts: z.array(budgetAlertSchema) })),
});
