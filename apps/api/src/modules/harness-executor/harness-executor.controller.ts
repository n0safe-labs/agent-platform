import { Controller } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { harnessContract } from '@agent-platform/api-contracts';
import { HarnessExecutorService } from './harness-executor.service';

/** Harness Studio's preview surface: validate, clone, move and compare stored harness documents. */
@Controller()
export class HarnessExecutorController {
    constructor(private readonly harnesses: HarnessExecutorService) {}

    @Implement(harnessContract.lint)
    lint() {
        return implement(harnessContract.lint).handler(async ({ input }) => this.harnesses.lint(input));
    }

    @Implement(harnessContract.clone)
    clone() {
        return implement(harnessContract.clone).handler(async ({ input }) => ({
            document: await this.harnesses.clone(input),
        }));
    }

    @Implement(harnessContract.export)
    export() {
        return implement(harnessContract.export).handler(async ({ input }) => ({
            document: await this.harnesses.exportDocument(input),
        }));
    }

    @Implement(harnessContract.import)
    import() {
        return implement(harnessContract.import).handler(async ({ input }) => this.harnesses.importDocument(input));
    }

    @Implement(harnessContract.simulate)
    simulate() {
        return implement(harnessContract.simulate).handler(async ({ input }) => this.harnesses.simulateCompile(input));
    }

    @Implement(harnessContract.diff)
    diff() {
        return implement(harnessContract.diff).handler(async ({ input }) => this.harnesses.diff(input.from, input.to));
    }

    @Implement(harnessContract.conformance)
    conformance() {
        return implement(harnessContract.conformance).handler(async ({ input }) => this.harnesses.runConformance(input));
    }

    @Implement(harnessContract.conformanceTrend)
    conformanceTrend() {
        return implement(harnessContract.conformanceTrend).handler(async ({ input }) => this.harnesses.conformanceTrend(input));
    }

    @Implement(harnessContract.dag)
    dag() {
        return implement(harnessContract.dag).handler(async ({ input }) => this.harnesses.dag(input.document));
    }

    @Implement(harnessContract.lintFixes)
    lintFixes() {
        return implement(harnessContract.lintFixes).handler(async ({ input }) => this.harnesses.lintFixes(input));
    }

    @Implement(harnessContract.applyLintFixes)
    applyLintFixes() {
        return implement(harnessContract.applyLintFixes).handler(async ({ input }) => this.harnesses.applyLintFixes(input));
    }

    @Implement(harnessContract.templates)
    templates() {
        return implement(harnessContract.templates).handler(async () => ({ templates: this.harnesses.templates() }));
    }

    @Implement(harnessContract.inferVariables)
    inferVariables() {
        return implement(harnessContract.inferVariables).handler(async ({ input }) => this.harnesses.inferVariables(input));
    }

    @Implement(harnessContract.estimate)
    estimate() {
        return implement(harnessContract.estimate).handler(async ({ input }) => this.harnesses.estimate(input));
    }

    @Implement(harnessContract.importConfig)
    importConfig() {
        return implement(harnessContract.importConfig).handler(async ({ input }) => this.harnesses.importConfig(input));
    }

    @Implement(harnessContract.saveExperiment)
    saveExperiment() {
        return implement(harnessContract.saveExperiment).handler(async ({ input }) => ({
            document: await this.harnesses.saveExperiment(input),
        }));
    }

    @Implement(harnessContract.assignExperiment)
    assignExperiment() {
        return implement(harnessContract.assignExperiment).handler(async ({ input }) => this.harnesses.assignExperiment(input));
    }

    @Implement(harnessContract.recordExperiment)
    recordExperiment() {
        return implement(harnessContract.recordExperiment).handler(async ({ input }) => this.harnesses.recordExperimentOutcome(input));
    }

    @Implement(harnessContract.experimentReport)
    experimentReport() {
        return implement(harnessContract.experimentReport).handler(async ({ input }) => this.harnesses.experimentReport(input.experiment));
    }

    @Implement(harnessContract.outputContract)
    outputContract() {
        return implement(harnessContract.outputContract).handler(async ({ input }) => this.harnesses.buildOutputContract(input));
    }

    @Implement(harnessContract.promptDiff)
    promptDiff() {
        return implement(harnessContract.promptDiff).handler(async ({ input }) => this.harnesses.promptDiff(input));
    }

    @Implement(harnessContract.hookLibrary)
    hookLibrary() {
        return implement(harnessContract.hookLibrary).handler(async ({ input }) => this.harnesses.hookLibrary(input.scope));
    }

    @Implement(harnessContract.saveHook)
    saveHook() {
        return implement(harnessContract.saveHook).handler(async ({ input }) => this.harnesses.saveHook(input));
    }

    @Implement(harnessContract.attachHooks)
    attachHooks() {
        return implement(harnessContract.attachHooks).handler(async ({ input }) => this.harnesses.attachHooks(input));
    }

    @Implement(harnessContract.capabilityRequirements)
    capabilityRequirements() {
        return implement(harnessContract.capabilityRequirements).handler(async ({ input }) => this.harnesses.capabilityRequirements(input));
    }

    @Implement(harnessContract.recordUsage)
    recordUsage() {
        return implement(harnessContract.recordUsage).handler(async ({ input }) => this.harnesses.recordUsage(input));
    }

    @Implement(harnessContract.usage)
    usage() {
        return implement(harnessContract.usage).handler(async ({ input }) => this.harnesses.usage(input.scope));
    }

    @Implement(harnessContract.usageCsv)
    usageCsv() {
        return implement(harnessContract.usageCsv).handler(async ({ input }) => this.harnesses.usageCsv(input.scope));
    }

    @Implement(harnessContract.composition)
    composition() {
        return implement(harnessContract.composition).handler(async ({ input }) => this.harnesses.composition(input.document));
    }

    @Implement(harnessContract.presets)
    presets() {
        return implement(harnessContract.presets).handler(async () => ({ presets: this.harnesses.presets() }));
    }

    @Implement(harnessContract.applyPreset)
    applyPreset() {
        return implement(harnessContract.applyPreset).handler(async ({ input }) => this.harnesses.applyPreset(input));
    }

    @Implement(harnessContract.migrationPlan)
    migrationPlan() {
        return implement(harnessContract.migrationPlan).handler(async ({ input }) => this.harnesses.migrationPlan(input.document));
    }

    @Implement(harnessContract.migrationApply)
    migrationApply() {
        return implement(harnessContract.migrationApply).handler(async ({ input }) => this.harnesses.migrationApply(input));
    }

    @Implement(harnessContract.health)
    health() {
        return implement(harnessContract.health).handler(async ({ input }) => this.harnesses.health(input));
    }

    @Implement(harnessContract.editPrompt)
    editPrompt() {
        return implement(harnessContract.editPrompt).handler(async ({ input }) => this.harnesses.editPrompt(input));
    }

    @Implement(harnessContract.simulateCosts)
    simulateCosts() {
        return implement(harnessContract.simulateCosts).handler(async ({ input }) => this.harnesses.simulateCosts(input));
    }

    @Implement(harnessContract.rollout)
    rollout() {
        return implement(harnessContract.rollout).handler(async ({ input }) => this.harnesses.rollout(input));
    }

    @Implement(harnessContract.saveRollout)
    saveRollout() {
        return implement(harnessContract.saveRollout).handler(async ({ input }) => this.harnesses.saveRollout(input));
    }

    @Implement(harnessContract.evaluateRollout)
    evaluateRollout() {
        return implement(harnessContract.evaluateRollout).handler(async ({ input }) => this.harnesses.evaluateRolloutPlan(input));
    }

    @Implement(harnessContract.explain)
    explain() {
        return implement(harnessContract.explain).handler(async ({ input }) => this.harnesses.explain(input));
    }

    @Implement(harnessContract.snippets)
    snippets() {
        return implement(harnessContract.snippets).handler(async ({ input }) => this.harnesses.snippets(input.scope));
    }

    @Implement(harnessContract.saveSnippet)
    saveSnippet() {
        return implement(harnessContract.saveSnippet).handler(async ({ input }) => this.harnesses.saveSnippet(input));
    }

    @Implement(harnessContract.insertSnippet)
    insertSnippet() {
        return implement(harnessContract.insertSnippet).handler(async ({ input }) => this.harnesses.insertSnippet(input));
    }

    @Implement(harnessContract.scorecards)
    scorecards() {
        return implement(harnessContract.scorecards).handler(async ({ input }) => this.harnesses.scorecards(input.scope));
    }

    @Implement(harnessContract.scorecardsCsv)
    scorecardsCsv() {
        return implement(harnessContract.scorecardsCsv).handler(async ({ input }) => this.harnesses.scorecardsCsv(input.scope));
    }
}
