import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import type { CreateAgentJobInput } from '@/modules/agent-jobs/services/agent-jobs.service';
import { AgentJobsService } from '@/modules/agent-jobs/services/agent-jobs.service';
import { compareEvalRuns, evaluateGoldenSuite } from '@/modules/agent-jobs/telemetry/golden-eval';
import type { GoldenCase, GoldenCaseOutput, GoldenSuiteResult } from '@/modules/agent-jobs/telemetry/golden-eval';
import { DocumentsService, type DocumentView } from '@/modules/documents/documents.service';
import {
    EVAL_CASE_KIND,
    EVAL_RUN_KIND,
    EVAL_SUITE_KIND,
    EXPERIMENT_KIND,
    caseProblem,
    experimentProblem,
    suiteProblem,
    type EvalCaseDefinition,
    type EvalCaseView,
    type EvalRegressionReport,
    type EvalRunDefinition,
    type EvalRunView,
    type EvalSuiteDefinition,
    type EvalSuiteView,
    type ExperimentAssignment,
    type ExperimentDefinition,
    type ExperimentReport,
    type ExperimentView,
    type RecordRunInput,
    type RunCaseHandle,
    type RunCaseInput,
    type EvalRunRef,
    type RunExperimentCaseInput,
    type RunSuiteInput,
    type SuiteRunHandle,
    type SuiteValidation,
    type VariantMetrics,
} from './evals.types';

const viewOf = <T>(document: DocumentView): T & { key: string; scope: string; version: number; updatedAt: string } => ({
    ...(document.data as unknown as T),
    key: document.key,
    scope: document.scope,
    version: document.version,
    updatedAt: document.updatedAt,
});

const suiteView = (document: DocumentView): EvalSuiteView => viewOf<EvalSuiteDefinition>(document);
const caseView = (document: DocumentView): EvalCaseView => viewOf<EvalCaseDefinition>(document);
const experimentView = (document: DocumentView): ExperimentView => viewOf<ExperimentDefinition>(document);
const runView = (document: DocumentView): EvalRunView => viewOf<EvalRunDefinition>(document);

const scopeOf = (scope?: string): string => (scope && scope.trim() !== '' ? scope.trim() : 'global');

@Injectable()
export class EvalsService {
    constructor(
        private readonly documents: DocumentsService,
        private readonly jobs: AgentJobsService,
    ) {}

    // --- suites -----------------------------------------------------------------

    async listSuites(scope?: string): Promise<EvalSuiteView[]> {
        return (await this.documents.list(EVAL_SUITE_KIND, scopeOf(scope))).map(suiteView);
    }

    async getSuite(scope: string | undefined, key: string): Promise<EvalSuiteView> {
        return suiteView(await this.documents.get(EVAL_SUITE_KIND, scopeOf(scope), key));
    }

    async putSuite(scope: string | undefined, key: string, input: EvalSuiteDefinition): Promise<EvalSuiteView> {
        const problem = suiteProblem(input);
        if (problem) throw new BadRequestException(`Invalid eval suite: ${problem}`);
        return suiteView(await this.documents.put(EVAL_SUITE_KIND, scopeOf(scope), key, input as unknown as Record<string, unknown>));
    }

    async removeSuite(scope: string | undefined, key: string): Promise<number> {
        return await this.documents.remove(EVAL_SUITE_KIND, scopeOf(scope), key);
    }

    /** Read-only audit: broken references and malformed checks are errors, questionable cases are warnings. */
    async validateSuite(scope: string | undefined, key: string): Promise<SuiteValidation> {
        const resolved = scopeOf(scope);
        const suite = await this.getSuite(resolved, key);
        const seen = new Set<string>();
        const duplicateCases: string[] = [];
        const missingCases: string[] = [];
        const invalidChecks: SuiteValidation['invalidChecks'] = [];
        const warnings: SuiteValidation['warnings'] = [];

        for (const caseKey of Array.isArray(suite.cases) ? suite.cases : []) {
            if (seen.has(caseKey)) {
                if (!duplicateCases.includes(caseKey)) duplicateCases.push(caseKey);
                continue;
            }
            seen.add(caseKey);
            let definition: EvalCaseDefinition;
            try {
                definition = (await this.documents.get(EVAL_CASE_KIND, resolved, caseKey)).data as unknown as EvalCaseDefinition;
            } catch (error) {
                if (error instanceof NotFoundException) {
                    missingCases.push(caseKey);
                    continue;
                }
                throw error;
            }
            const problem = caseProblem(definition);
            if (problem) invalidChecks.push({ caseKey, problem });
            if (!definition.prompt?.trim()) warnings.push({ caseKey, warning: 'no prompt; a case job falls back to a generic prompt' });
            if (definition.weight === 0) warnings.push({ caseKey, warning: 'weight 0 never contributes to the suite score' });
            if (Array.isArray(definition.checks) && definition.checks.some((check) => check?.weight === 0)) {
                warnings.push({ caseKey, warning: 'a check has weight 0 and cannot affect the case score' });
            }
        }

        return { suiteKey: suite.key, ok: missingCases.length + duplicateCases.length + invalidChecks.length === 0, missingCases, duplicateCases, invalidChecks, warnings };
    }

    // --- cases ------------------------------------------------------------------

    async listCases(scope?: string): Promise<EvalCaseView[]> {
        return (await this.documents.list(EVAL_CASE_KIND, scopeOf(scope))).map(caseView);
    }

    async getCase(scope: string | undefined, key: string): Promise<EvalCaseView> {
        return caseView(await this.documents.get(EVAL_CASE_KIND, scopeOf(scope), key));
    }

    async putCase(scope: string | undefined, key: string, input: EvalCaseDefinition): Promise<EvalCaseView> {
        const problem = caseProblem(input);
        if (problem) throw new BadRequestException(`Invalid eval case: ${problem}`);
        return caseView(await this.documents.put(EVAL_CASE_KIND, scopeOf(scope), key, input as unknown as Record<string, unknown>));
    }

    async removeCase(scope: string | undefined, key: string): Promise<number> {
        return await this.documents.remove(EVAL_CASE_KIND, scopeOf(scope), key);
    }

    /** Copies a case definition to a new key; an existing key is never overwritten. */
    async duplicateCase(scope: string | undefined, key: string, newKey: string): Promise<EvalCaseView> {
        const resolved = scopeOf(scope);
        const source = await this.getCase(resolved, key);
        if (newKey === key || (await this.exists(EVAL_CASE_KIND, resolved, newKey))) {
            throw new BadRequestException(`Eval case "${newKey}" already exists in ${resolved}`);
        }
        const definition: EvalCaseDefinition = {
            name: source.name,
            prompt: source.prompt,
            input: source.input,
            checks: source.checks,
            weight: source.weight,
            minScore: source.minScore,
            versions: source.versions,
        };
        return await this.putCase(resolved, newKey, definition);
    }

    // --- experiments ------------------------------------------------------------

    async listExperiments(scope?: string): Promise<ExperimentView[]> {
        return (await this.documents.list(EXPERIMENT_KIND, scopeOf(scope))).map(experimentView);
    }

    async getExperiment(scope: string | undefined, key: string): Promise<ExperimentView> {
        return experimentView(await this.documents.get(EXPERIMENT_KIND, scopeOf(scope), key));
    }

    async putExperiment(scope: string | undefined, key: string, input: ExperimentDefinition): Promise<ExperimentView> {
        const problem = experimentProblem(input);
        if (problem) throw new BadRequestException(`Invalid experiment: ${problem}`);
        return experimentView(await this.documents.put(EXPERIMENT_KIND, scopeOf(scope), key, input as unknown as Record<string, unknown>));
    }

    async removeExperiment(scope: string | undefined, key: string): Promise<number> {
        return await this.documents.remove(EXPERIMENT_KIND, scopeOf(scope), key);
    }

    // --- scoring and runs -------------------------------------------------------

    /** Pure scoring of already-produced outputs against a suite's declared checks. */
    async scoreSuite(scope: string | undefined, suiteKey: string, outputs: Record<string, GoldenCaseOutput>): Promise<GoldenSuiteResult> {
        const resolved = scopeOf(scope);
        const suite = await this.getSuite(resolved, suiteKey);
        return evaluateGoldenSuite(await this.loadCases(resolved, suite), outputs);
    }

    /**
     * Persists a completed run. The service never invents outputs: the caller
     * supplies what the job actually produced.
     */
    async recordRun(input: RecordRunInput): Promise<EvalRunView> {
        const scope = scopeOf(input.scope);
        const suite = await this.getSuite(scope, input.suiteKey);
        if (input.experimentKey) {
            const experiment = await this.getExperiment(scope, input.experimentKey);
            if (experiment.suiteKey && experiment.suiteKey !== input.suiteKey) {
                throw new BadRequestException(`Experiment "${input.experimentKey}" runs suite "${experiment.suiteKey}", not "${input.suiteKey}"`);
            }
            if (input.variant && !experiment.variants.some((variant) => variant.name === input.variant)) {
                throw new BadRequestException(`Experiment "${input.experimentKey}" has no variant "${input.variant}"`);
            }
        }

        const cases = input.caseKey ? [await this.loadCase(scope, input.caseKey)] : await this.loadCases(scope, suite);
        const summary = evaluateGoldenSuite(cases, input.outputs);
        const baselineKey = input.baselineRunKey ?? suite.baselineRunKey ?? null;
        const regression: EvalRegressionReport | null = baselineKey ? compareEvalRuns(summary, (await this.getRun(scope, baselineKey)).summary) : null;
        const definition: EvalRunDefinition = {
            suiteKey: input.suiteKey,
            caseKey: input.caseKey ?? null,
            jobId: input.jobId ?? null,
            experimentKey: input.experimentKey ?? null,
            variant: input.variant ?? null,
            harness: input.harness ?? null,
            model: input.model ?? null,
            outputs: input.outputs,
            summary,
            regression,
        };
        const key = input.key ?? input.jobId ?? `run-${randomUUID()}`;
        return runView(await this.documents.put(EVAL_RUN_KIND, scope, key, definition as unknown as Record<string, unknown>));
    }

    async listRuns(scope?: string): Promise<EvalRunView[]> {
        return (await this.documents.list(EVAL_RUN_KIND, scopeOf(scope))).map(runView);
    }

    async getRun(scope: string | undefined, key: string): Promise<EvalRunView> {
        return runView(await this.documents.get(EVAL_RUN_KIND, scopeOf(scope), key));
    }

    async removeRun(scope: string | undefined, key: string): Promise<number> {
        return await this.documents.remove(EVAL_RUN_KIND, scopeOf(scope), key);
    }

    async compareToBaseline(scope: string | undefined, runKey: string, baselineRunKey?: string): Promise<EvalRegressionReport> {
        const resolved = scopeOf(scope);
        const run = await this.getRun(resolved, runKey);
        const baselineKey = baselineRunKey ?? (await this.getSuite(resolved, run.suiteKey)).baselineRunKey ?? null;
        if (!baselineKey) throw new BadRequestException(`No baseline is named for suite "${run.suiteKey}"`);
        return compareEvalRuns(run.summary, (await this.getRun(resolved, baselineKey)).summary);
    }

    /** Compares any two stored runs; `a` is the current run and `b` the baseline. */
    async compareRuns(a: EvalRunRef, b: EvalRunRef): Promise<EvalRegressionReport> {
        const [current, baseline] = await Promise.all([this.getRun(a.scope, a.key), this.getRun(b.scope, b.key)]);
        return compareEvalRuns(current.summary, baseline.summary);
    }

    /**
     * Starts one job per suite case. The job id is derived from scope, suite, case, harness and model, so retrying the
     * same suite run returns the existing job instead of spawning duplicates.
     */
    async runSuite(input: RunSuiteInput): Promise<SuiteRunHandle> {
        const scope = scopeOf(input.scope);
        const suite = await this.getSuite(scope, input.suiteKey);
        const jobs: SuiteRunHandle['jobs'] = [];
        const skipped: SuiteRunHandle['skipped'] = [];
        for (const caseKey of suite.cases) {
            try {
                const handle = await this.runCase({
                    scope,
                    suiteKey: suite.key,
                    caseKey,
                    harness: input.harness,
                    model: input.model ?? null,
                    jobId: `suite:${scope}:${suite.key}:${caseKey}:${input.harness}:${input.model ?? ''}:${createHash('sha256').update(JSON.stringify(input.target)).digest('hex').slice(0, 16)}`,
                    target: input.target,
                });
                jobs.push({ caseKey, jobId: handle.jobId, created: handle.created });
            } catch (error) {
                if (error instanceof NotFoundException) {
                    skipped.push({ caseKey, reason: 'the case definition is missing' });
                    continue;
                }
                throw error;
            }
        }
        return { suiteKey: suite.key, scope, jobs, skipped };
    }

    /** Starts one case as a real agent job. Completion is reported later through `recordRun`. */
    async runCase(input: RunCaseInput): Promise<RunCaseHandle> {
        const scope = scopeOf(input.scope);
        const suite = await this.getSuite(scope, input.suiteKey);
        if (!suite.cases.includes(input.caseKey)) throw new BadRequestException(`Case "${input.caseKey}" is not in suite "${input.suiteKey}"`);
        const definition = (await this.getCase(scope, input.caseKey)) as EvalCaseDefinition;
        const prompt = [definition.prompt?.trim(), input.target.prompt?.trim()].filter((part): part is string => Boolean(part)).join('\n\n') || `Run eval case "${input.caseKey}".`;

        const job = await this.jobs.createJob({
            repositoryFullName: input.target.repositoryFullName,
            sourcePlugin: input.target.sourcePlugin,
            sourceScope: input.target.sourceScope ?? null,
            codePlugin: input.target.codePlugin ?? input.target.sourcePlugin,
            issueNumber: input.target.issueNumber ?? 0,
            issueTitle: input.target.issueTitle ?? `Eval ${suite.key}/${input.caseKey}`,
            baseRef: input.target.baseRef ?? null,
            prompt,
            agentProvider: input.harness,
            agentModel: input.model ?? null,
            timeoutSeconds: input.target.timeoutSeconds ?? null,
            trigger: 'manual',
            triggerActor: 'eval',
            role: 'issue_solver',
            targetType: 'task',
            target: { type: 'task' },
            idempotencyKey: input.jobId ? `eval:${input.jobId}:${suite.key}:${input.caseKey}` : `eval:${randomUUID()}`,
            evalContext: { scope, suiteKey: suite.key, caseKey: input.caseKey, experimentKey: input.experimentKey ?? null, variant: input.variant ?? null, harness: input.harness, model: input.model ?? null },
        } satisfies CreateAgentJobInput);

        return {
            jobId: job.job.id,
            created: job.created,
            suiteKey: suite.key,
            caseKey: input.caseKey,
            harness: input.harness,
            model: input.model ?? null,
            variant: input.variant ?? null,
            checks: definition.checks,
            prompt,
        };
    }

    /** Deterministic weighted A/B assignment: the same experiment and job id always pick the same variant. */
    async assign(scope: string | undefined, experimentKey: string, jobId: string): Promise<ExperimentAssignment> {
        const experiment = await this.getExperiment(scope, experimentKey);
        const total = experiment.variants.reduce((sum, variant) => sum + (variant.weight ?? 1), 0);
        if (total <= 0) throw new BadRequestException(`Experiment "${experimentKey}" has no enabled variant`);
        const bucket = createHash('sha256').update(`${scopeOf(scope)}\0${experimentKey}\0${jobId}`).digest().readUInt32BE(0) / 2 ** 32;
        let cursor = bucket * total;
        for (const variant of experiment.variants) {
            const weight = variant.weight ?? 1;
            if (weight > 0 && cursor < weight) return { experimentKey, jobId, variant };
            cursor -= weight;
        }
        const fallback = [...experiment.variants].reverse().find((variant) => (variant.weight ?? 1) > 0);
        if (!fallback) throw new BadRequestException(`Experiment "${experimentKey}" has no enabled variant`);
        return { experimentKey, jobId, variant: fallback };
    }

    /** Assigns a variant, then runs the case with that variant's harness and model. */
    async runExperimentCase(input: RunExperimentCaseInput): Promise<RunCaseHandle> {
        const scope = scopeOf(input.scope);
        const experiment = await this.getExperiment(scope, input.experimentKey);
        if (!experiment.suiteKey) throw new BadRequestException(`Experiment "${input.experimentKey}" does not name a suite`);
        const assignment = await this.assign(scope, input.experimentKey, input.jobId);
        return await this.runCase({
            scope,
            suiteKey: experiment.suiteKey,
            caseKey: input.caseKey,
            harness: assignment.variant.harness,
            model: assignment.variant.model ?? null,
            variant: assignment.variant.name,
            experimentKey: input.experimentKey,
            jobId: input.jobId,
            target: input.target,
        });
    }

    // --- experiment report ------------------------------------------------------

    /** Aggregates persisted runs per variant, applies the guardrails and selects a winner. */
    async aggregateExperiment(scope: string | undefined, experimentKey: string): Promise<ExperimentReport> {
        const resolved = scopeOf(scope);
        const experiment = await this.getExperiment(resolved, experimentKey);
        const runs = (await this.documents.list(EVAL_RUN_KIND, resolved)).map(runView).filter((run) => run.experimentKey === experimentKey);

        type Totals = { runs: number; cases: number; passed: number; failed: number; score: number; cost: number; durationMs: number };
        const totals = new Map<string, Totals>(
            experiment.variants.map((variant) => [variant.name, { runs: 0, cases: 0, passed: 0, failed: 0, score: 0, cost: 0, durationMs: 0 }]),
        );
        for (const run of runs) {
            if (!run.variant) continue;
            const entry = totals.get(run.variant);
            if (!entry) continue;
            entry.runs += 1;
            entry.cases += run.summary.total;
            entry.passed += run.summary.passed;
            entry.failed += run.summary.failed;
            entry.score += run.summary.score;
            for (const result of run.summary.cases) {
                entry.cost += result.cost ?? 0;
                entry.durationMs += result.durationMs ?? 0;
            }
        }

        const metrics: VariantMetrics[] = experiment.variants.map((variant) => {
            const entry = totals.get(variant.name)!;
            return {
                variant: variant.name,
                harness: variant.harness,
                model: variant.model ?? null,
                runs: entry.runs,
                cases: entry.cases,
                passed: entry.passed,
                failed: entry.failed,
                passRate: entry.cases === 0 ? 0 : entry.passed / entry.cases,
                score: entry.runs === 0 ? 0 : entry.score / entry.runs,
                avgCost: entry.runs === 0 ? 0 : entry.cost / entry.runs,
                avgDurationMs: entry.runs === 0 ? 0 : entry.durationMs / entry.runs,
                guardrails: { passed: true, violations: [] },
            };
        });

        const baseline = experiment.baselineVariant ? metrics.find((metric) => metric.variant === experiment.baselineVariant) : undefined;
        for (const metric of metrics) {
            metric.guardrails.violations = this.violations(experiment, metric, baseline);
            metric.guardrails.passed = metric.guardrails.violations.length === 0;
        }

        const eligible = metrics
            .filter((metric) => metric.runs > 0 && metric.guardrails.passed)
            .sort((left, right) => right.score - left.score || left.avgCost - right.avgCost || left.avgDurationMs - right.avgDurationMs || left.variant.localeCompare(right.variant));
        const winner = eligible[0]?.variant ?? null;
        const reason = winner
            ? `"${winner}" has the best score among the variants that pass the guardrails`
            : metrics.every((metric) => metric.runs === 0)
              ? 'no runs have been recorded for this experiment'
              : 'no variant with runs passes the guardrails';

        return { experimentKey, variants: metrics, winner, reason };
    }

    private violations(experiment: ExperimentView, metric: VariantMetrics, baseline: VariantMetrics | undefined): string[] {
        const guardrails = experiment.guardrails;
        if (!guardrails) return [];
        const violations: string[] = [];
        if (guardrails.minScore !== undefined && metric.score < guardrails.minScore) violations.push(`score ${metric.score.toFixed(3)} is below ${guardrails.minScore}`);
        if (guardrails.minPassRate !== undefined && metric.passRate < guardrails.minPassRate) violations.push(`pass rate ${metric.passRate.toFixed(3)} is below ${guardrails.minPassRate}`);
        if (guardrails.maxFailedCases !== undefined && metric.failed > guardrails.maxFailedCases) violations.push(`${metric.failed} failed cases exceed ${guardrails.maxFailedCases}`);
        if (guardrails.maxAvgCost !== undefined && metric.avgCost > guardrails.maxAvgCost) violations.push(`average cost ${metric.avgCost.toFixed(4)} exceeds ${guardrails.maxAvgCost}`);
        if (guardrails.maxAvgDurationMs !== undefined && metric.avgDurationMs > guardrails.maxAvgDurationMs) violations.push(`average duration ${Math.round(metric.avgDurationMs)} ms exceeds ${guardrails.maxAvgDurationMs}`);
        if (guardrails.maxScoreDrop !== undefined && baseline && metric.variant !== baseline.variant && baseline.score - metric.score > guardrails.maxScoreDrop) {
            violations.push(`score is ${(baseline.score - metric.score).toFixed(3)} below baseline "${baseline.variant}" (max ${guardrails.maxScoreDrop})`);
        }
        return violations;
    }

    private async exists(kind: string, scope: string, key: string): Promise<boolean> {
        try {
            await this.documents.get(kind, scope, key);
            return true;
        } catch (error) {
            if (error instanceof NotFoundException) return false;
            throw error;
        }
    }

    private async loadCase(scope: string, key: string): Promise<GoldenCase> {
        let definition: EvalCaseDefinition;
        try {
            definition = (await this.documents.get(EVAL_CASE_KIND, scope, key)).data as unknown as EvalCaseDefinition;
        } catch (error) {
            if (error instanceof NotFoundException) throw new BadRequestException(`Missing eval case "${key}"`);
            throw error;
        }
        return {
            id: key,
            checks: definition.checks,
            ...(definition.weight === undefined ? {} : { weight: definition.weight }),
            ...(definition.minScore === undefined ? {} : { minScore: definition.minScore }),
            ...(definition.versions === undefined ? {} : { versions: definition.versions }),
        };
    }

    private async loadCases(scope: string, suite: EvalSuiteView): Promise<GoldenCase[]> {
        const cases: GoldenCase[] = [];
        for (const key of suite.cases) {
            try {
                cases.push(await this.loadCase(scope, key));
            } catch (error) {
                if (error instanceof BadRequestException) throw new BadRequestException(`Suite "${suite.key}" references missing case "${key}"`);
                throw error;
            }
        }
        return cases;
    }
}
