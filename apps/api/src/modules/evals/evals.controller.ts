import { Controller } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { evalsContract } from '@agent-platform/api-contracts';
import { EvalsService } from './evals.service';
import type { EvalCaseDefinition, EvalSuiteDefinition, ExperimentDefinition, GoldenCaseOutput, RecordRunInput, RunCaseInput, RunExperimentCaseInput, RunSuiteInput } from './evals.types';

const loose = (value: object): Record<string, unknown> => value as unknown as Record<string, unknown>;

/** Eval suites, cases, experiments, recorded runs and regression reports. */
@Controller()
export class EvalsController {
    constructor(private readonly evals: EvalsService) {}

    @Implement(evalsContract.listSuites)
    listSuites() {
        return implement(evalsContract.listSuites).handler(async ({ input }) => ({ suites: (await this.evals.listSuites(input.scope)).map(loose) }));
    }

    @Implement(evalsContract.getSuite)
    getSuite() {
        return implement(evalsContract.getSuite).handler(async ({ input }) => ({ suite: loose(await this.evals.getSuite(input.scope, input.key)) }));
    }

    @Implement(evalsContract.putSuite)
    putSuite() {
        return implement(evalsContract.putSuite).handler(async ({ input }) => ({ suite: loose(await this.evals.putSuite(input.scope, input.key, input.definition as unknown as EvalSuiteDefinition)) }));
    }

    @Implement(evalsContract.validateSuite)
    validateSuite() {
        return implement(evalsContract.validateSuite).handler(async ({ input }) => ({ validation: loose(await this.evals.validateSuite(input.scope, input.key)) }));
    }

    @Implement(evalsContract.removeSuite)
    removeSuite() {
        return implement(evalsContract.removeSuite).handler(async ({ input }) => ({ removed: await this.evals.removeSuite(input.scope, input.key) }));
    }

    @Implement(evalsContract.listCases)
    listCases() {
        return implement(evalsContract.listCases).handler(async ({ input }) => ({ cases: (await this.evals.listCases(input.scope)).map(loose) }));
    }

    @Implement(evalsContract.getCase)
    getCase() {
        return implement(evalsContract.getCase).handler(async ({ input }) => ({ case: loose(await this.evals.getCase(input.scope, input.key)) }));
    }

    @Implement(evalsContract.putCase)
    putCase() {
        return implement(evalsContract.putCase).handler(async ({ input }) => ({ case: loose(await this.evals.putCase(input.scope, input.key, input.definition as unknown as EvalCaseDefinition)) }));
    }

    @Implement(evalsContract.duplicateCase)
    duplicateCase() {
        return implement(evalsContract.duplicateCase).handler(async ({ input }) => ({ case: loose(await this.evals.duplicateCase(input.scope, input.key, input.newKey)) }));
    }

    @Implement(evalsContract.removeCase)
    removeCase() {
        return implement(evalsContract.removeCase).handler(async ({ input }) => ({ removed: await this.evals.removeCase(input.scope, input.key) }));
    }

    @Implement(evalsContract.getExperiment)
    getExperiment() {
        return implement(evalsContract.getExperiment).handler(async ({ input }) => ({ experiment: loose(await this.evals.getExperiment(input.scope, input.key)) }));
    }

    @Implement(evalsContract.experimentReport)
    experimentReport() {
        return implement(evalsContract.experimentReport).handler(async ({ input }) => ({ report: loose(await this.evals.aggregateExperiment(input.scope, input.experimentKey)) }));
    }

    @Implement(evalsContract.runCase)
    runCase() {
        return implement(evalsContract.runCase).handler(async ({ input }) => ({ run: loose(await this.evals.runCase(input as unknown as RunCaseInput)) }));
    }

    @Implement(evalsContract.runExperimentCase)
    runExperimentCase() {
        return implement(evalsContract.runExperimentCase).handler(async ({ input }) => ({ run: loose(await this.evals.runExperimentCase(input as unknown as RunExperimentCaseInput)) }));
    }

    @Implement(evalsContract.runSuite)
    runSuite() {
        return implement(evalsContract.runSuite).handler(async ({ input }) => ({ suite: await this.evals.runSuite(input as unknown as RunSuiteInput) }));
    }

    @Implement(evalsContract.listExperiments)
    listExperiments() {
        return implement(evalsContract.listExperiments).handler(async ({ input }) => ({ experiments: (await this.evals.listExperiments(input.scope)).map(loose) }));
    }

    @Implement(evalsContract.putExperiment)
    putExperiment() {
        return implement(evalsContract.putExperiment).handler(async ({ input }) => ({ experiment: loose(await this.evals.putExperiment(input.scope, input.key, input.definition as unknown as ExperimentDefinition)) }));
    }

    @Implement(evalsContract.removeExperiment)
    removeExperiment() {
        return implement(evalsContract.removeExperiment).handler(async ({ input }) => ({ removed: await this.evals.removeExperiment(input.scope, input.key) }));
    }

    @Implement(evalsContract.recordRun)
    recordRun() {
        return implement(evalsContract.recordRun).handler(async ({ input }) => ({ run: loose(await this.evals.recordRun(input as unknown as RecordRunInput)) }));
    }

    @Implement(evalsContract.removeRun)
    removeRun() {
        return implement(evalsContract.removeRun).handler(async ({ input }) => ({ removed: await this.evals.removeRun(input.scope, input.key) }));
    }

    @Implement(evalsContract.listRuns)
    listRuns() {
        return implement(evalsContract.listRuns).handler(async ({ input }) => ({ runs: (await this.evals.listRuns(input.scope)).map(loose) }));
    }

    @Implement(evalsContract.getRun)
    getRun() {
        return implement(evalsContract.getRun).handler(async ({ input }) => ({ run: loose(await this.evals.getRun(input.scope, input.key)) }));
    }

    @Implement(evalsContract.score)
    score() {
        return implement(evalsContract.score).handler(async ({ input }) => ({
            result: loose(await this.evals.scoreSuite(input.scope, input.suiteKey, input.outputs as unknown as Record<string, GoldenCaseOutput>)),
        }));
    }

    @Implement(evalsContract.compare)
    compare() {
        return implement(evalsContract.compare).handler(async ({ input }) => ({ report: loose(await this.evals.compareToBaseline(input.scope, input.runKey, input.baselineRunKey)) }));
    }

    @Implement(evalsContract.compareRuns)
    compareRuns() {
        return implement(evalsContract.compareRuns).handler(async ({ input }) => ({ report: loose(await this.evals.compareRuns(input.a, input.b)) }));
    }
}
