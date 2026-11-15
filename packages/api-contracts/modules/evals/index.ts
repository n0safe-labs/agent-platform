import { oc } from '@orpc/contract';
import { z } from 'zod';

const scope = z.string().trim().max(200).optional();
const key = z.string().trim().min(1).max(120);
/** Definitions are validated by EvalsService; the contract keeps them open so scorers can evolve. */
const definition = z.record(z.string(), z.unknown());
const view = definition;
const runRef = z.object({ scope, key });
const jobTarget = z.object({
    repositoryFullName: z.string().min(3).max(300),
    sourcePlugin: z.string().min(1).max(80),
    codePlugin: z.string().max(80).optional(),
    sourceScope: z.string().max(200).nullable().optional(),
    issueNumber: z.coerce.number().int().min(0).max(1_000_000_000).optional(),
    issueTitle: z.string().max(500).nullable().optional(),
    baseRef: z.string().max(200).nullable().optional(),
    prompt: z.string().max(20_000).nullable().optional(),
    timeoutSeconds: z.coerce.number().int().min(30).max(86_400).nullable().optional(),
});

export const evalsContract = oc.tag('Evals').prefix('/evals').router({
    listSuites: oc
        .route({ method: 'GET', path: '/suites/list', summary: 'Eval suites, optionally one scope' })
        .input(z.object({ scope }))
        .output(z.object({ suites: z.array(view) })),
    getSuite: oc
        .route({ method: 'GET', path: '/suites/get', summary: 'One eval suite' })
        .input(z.object({ scope, key }))
        .output(z.object({ suite: view })),
    putSuite: oc
        .route({ method: 'POST', path: '/suites/put', summary: 'Store a new version of an eval suite' })
        .input(z.object({ scope: z.string().trim().min(1).max(200).optional(), key, definition }))
        .output(z.object({ suite: view })),
    validateSuite: oc
        .route({ method: 'GET', path: '/suites/validate', summary: 'Check a suite\u2019s case references, checks and per-case warnings' })
        .input(z.object({ scope, key }))
        .output(z.object({ validation: view })),
    removeSuite: oc
        .route({ method: 'POST', path: '/suites/remove', summary: 'Remove every version of an eval suite' })
        .input(z.object({ scope, key }))
        .output(z.object({ removed: z.number() })),
    listCases: oc
        .route({ method: 'GET', path: '/cases/list', summary: 'Eval cases, optionally one scope' })
        .input(z.object({ scope }))
        .output(z.object({ cases: z.array(view) })),
    getCase: oc
        .route({ method: 'GET', path: '/cases/get', summary: 'One eval case' })
        .input(z.object({ scope, key }))
        .output(z.object({ case: view })),
    putCase: oc
        .route({ method: 'POST', path: '/cases/put', summary: 'Store a new version of an eval case' })
        .input(z.object({ scope: z.string().trim().min(1).max(200).optional(), key, definition }))
        .output(z.object({ case: view })),
    duplicateCase: oc
        .route({ method: 'POST', path: '/cases/duplicate', summary: 'Copy an eval case definition to a new key' })
        .input(z.object({ scope, key, newKey: key }))
        .output(z.object({ case: view })),
    removeCase: oc
        .route({ method: 'POST', path: '/cases/remove', summary: 'Remove every version of an eval case' })
        .input(z.object({ scope, key }))
        .output(z.object({ removed: z.number() })),
    listExperiments: oc
        .route({ method: 'GET', path: '/experiments/list', summary: 'A/B experiments, optionally one scope' })
        .input(z.object({ scope }))
        .output(z.object({ experiments: z.array(view) })),
    putExperiment: oc
        .route({ method: 'POST', path: '/experiments/put', summary: 'Store a new version of an experiment' })
        .input(z.object({ scope: z.string().trim().min(1).max(200).optional(), key, definition }))
        .output(z.object({ experiment: view })),
    removeExperiment: oc
        .route({ method: 'POST', path: '/experiments/remove', summary: 'Remove every version of an experiment' })
        .input(z.object({ scope, key }))
        .output(z.object({ removed: z.number() })),
    recordRun: oc
        .route({ method: 'POST', path: '/runs/record', summary: 'Score supplied case outputs and store the run' })
        .input(
            z.object({
                scope: z.string().trim().min(1).max(200).optional(),
                key: z.string().trim().min(1).max(120).optional(),
                suiteKey: key,
                caseKey: z.string().trim().min(1).max(120).nullable().optional(),
                jobId: z.string().max(200).nullable().optional(),
                experimentKey: z.string().max(120).nullable().optional(),
                variant: z.string().max(120).nullable().optional(),
                harness: z.string().max(200).nullable().optional(),
                model: z.string().max(200).nullable().optional(),
                baselineRunKey: z.string().max(120).nullable().optional(),
                outputs: z.record(z.string(), z.object({ output: z.unknown(), cost: z.number().optional(), durationMs: z.number().optional(), tokens: z.number().optional() })),
            }),
        )
        .output(z.object({ run: view })),
    removeRun: oc
        .route({ method: 'POST', path: '/runs/remove', summary: 'Remove every version of a recorded run' })
        .input(z.object({ scope, key }))
        .output(z.object({ removed: z.number() })),
    listRuns: oc
        .route({ method: 'GET', path: '/runs/list', summary: 'Recorded eval runs, optionally one scope' })
        .input(z.object({ scope }))
        .output(z.object({ runs: z.array(view) })),
    getRun: oc
        .route({ method: 'GET', path: '/runs/get', summary: 'One recorded eval run' })
        .input(z.object({ scope, key }))
        .output(z.object({ run: view })),
    getExperiment: oc
        .route({ method: 'GET', path: '/experiments/get', summary: 'One experiment' })
        .input(z.object({ scope, key }))
        .output(z.object({ experiment: view })),
    experimentReport: oc
        .route({ method: 'GET', path: '/experiments/report', summary: 'Per-variant metrics, guardrails and the selected winner' })
        .input(z.object({ scope, experimentKey: key }))
        .output(z.object({ report: view })),
    runCase: oc
        .route({ method: 'POST', path: '/run-case', summary: 'Run one eval case as a real agent job' })
        .input(
            z.object({
                scope: z.string().trim().min(1).max(200).optional(),
                suiteKey: key,
                caseKey: key,
                harness: z.string().trim().min(1).max(120),
                model: z.string().max(200).nullable().optional(),
                variant: z.string().max(120).nullable().optional(),
                target: jobTarget,
            }),
        )
        .output(z.object({ run: view })),
    runSuite: oc
        .route({ method: 'POST', path: '/run-suite', summary: 'Start one job per case of a suite, idempotent per case' })
        .input(
            z.object({
                scope: z.string().trim().min(1).max(200).optional(),
                suiteKey: key,
                harness: z.string().trim().min(1).max(120),
                model: z.string().max(200).nullable().optional(),
                target: jobTarget,
            }),
        )
        .output(
            z.object({
                suite: z.object({
                    suiteKey: z.string(),
                    scope: z.string(),
                    jobs: z.array(z.object({ caseKey: z.string(), jobId: z.string(), created: z.boolean() })),
                    skipped: z.array(z.object({ caseKey: z.string(), reason: z.string() })),
                }),
            }),
        ),
    runExperimentCase: oc
        .route({ method: 'POST', path: '/experiments/run-case', summary: 'Assign a variant, then run one case as a job' })
        .input(
            z.object({
                scope: z.string().trim().min(1).max(200).optional(),
                experimentKey: key,
                caseKey: key,
                jobId: z.string().trim().min(1).max(120),
                target: jobTarget,
            }),
        )
        .output(z.object({ run: view })),
    score: oc
        .route({ method: 'POST', path: '/score', summary: 'Score produced outputs against a suite\u2019s declared checks' })
        .input(z.object({ scope: z.string().trim().min(1).max(200).optional(), suiteKey: key, outputs: z.record(z.string(), z.record(z.string(), z.unknown())) }))
        .output(z.object({ result: view })),
    compare: oc
        .route({ method: 'GET', path: '/compare', summary: 'Regression report of one run against its baseline' })
        .input(z.object({ scope, runKey: key, baselineRunKey: z.string().min(1).max(120).optional() }))
        .output(z.object({ report: view })),
    compareRuns: oc
        .route({ method: 'POST', path: '/runs/compare', summary: 'Regression report of any two runs; A is current, B is the baseline' })
        .input(z.object({ a: runRef, b: runRef }))
        .output(z.object({ report: view })),
});
