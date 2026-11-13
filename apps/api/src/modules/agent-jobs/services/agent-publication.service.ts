import { Injectable, Optional } from '@nestjs/common';
import { mkdir, mkdtemp, rm } from 'fs/promises';
import { join } from 'path';
import { EnvService } from '@/config/env/env.module';
import { sanitizeError } from '@/core/agent-runtime/utils/redaction';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { GitError, gitText, runGit } from '@/core/git/git-runner';
import { AgentJobsRepository, type AgentJob } from '../repositories/agent-jobs.repository';
import type { AgentRepositoryConfig } from '../repositories/agent-repository-configs.repository';
import { parseRawDiff, summarizeChanges, validateChangeSet, type ChangedFile } from '../utils/artifact';
import { pathRulesOf, violations } from '../policy/paths';
import { AgentWorkspaceService, type SeededCheckout } from './agent-workspace.service';
import { CodeGateways, WorkGateways, type RepoAccess } from './repository-gateway';
import { FollowUpService, jobMarker } from './follow-up.service';
import { EnvironmentsService } from './environments.service';
import { parseTestReport, renderTestReport, stripTestReportBlocks } from '../utils/environments';
import { REVIEW_CHECK_NAME, parseReviewFindings, renderReviewSummary, reviewConclusion, stripReviewBlocks } from '../utils/review-findings';

export { jobMarker };

export interface PublishInput {
    job: AgentJob;
    config: AgentRepositoryConfig | null;
    workerId: string;
    resultSummary: string | null;
    /** Other repositories seeded for the job; the `write` ones are published as their own pull requests. */
    checkouts?: readonly SeededCheckout[];
}

/** Where a change set is applied: the job's main repository, or one of its write checkouts. */
interface PublishTarget {
    codePlugin: string;
    repository: string;
    baseSha: string;
    baseRef: string;
    hint: number | null;
    /** An existing branch of the job's chain: pushed to (never recreated), and the checkout fetches it instead of `baseRef`. */
    branch?: string;
}

export interface ExtraPublication {
    codePlugin: string;
    repository: string;
    files?: ChangedFile[];
    pullRequestUrl?: string;
    branchName?: string;
    changedFiles?: number;
    skippedReason?: string;
    error?: string;
}

export interface PublishResult {
    published: boolean;
    branchName?: string;
    commitSha?: string;
    pullRequestUrl?: string;
    changedFiles?: number;
    /** Intentionally skipped (not an error). */
    skippedReason?: string;
    /** Result rejected by validation or publication failed. */
    error?: string;
    errorKind?: 'artifact_rejected' | 'publication_failure';
    /** Pull requests opened on the job's other write repositories. */
    extra?: ExtraPublication[];
    /** What changed in the main repository, file by file (bounded). */
    files?: ChangedFile[];
    filesTotal?: number;
}

const BOT_NAME = 'agent-platform[bot]';
const BOT_EMAIL = 'agent-platform@noreply.invalid'; // no platform's noreply domain: it must work on GitLab too

/**
 * Result publication.
 *
 * The controller retains all write credentials; the worker only produces a
 * patch. The patch is applied to a CLEAN checkout of the recorded base commit,
 * the resulting change set is recomputed and validated by the controller
 * (modes, paths, sizes), and only then committed, pushed and proposed as a
 * DRAFT pull request. Nothing is ever merged. Every step is idempotent so a
 * retry converges on the same branch, PR and comment.
 */
@Injectable()
export class AgentPublicationService {
    constructor(
        private readonly env: EnvService,
        private readonly workspace: AgentWorkspaceService,
        private readonly code: CodeGateways,
        private readonly work: WorkGateways,
        private readonly followUp: FollowUpService,
        private readonly registry: PluginRegistry,
        private readonly environments: EnvironmentsService,
        @Optional() private readonly jobsRepository?: AgentJobsRepository,
    ) {}

    /** How the work item is written for people reading the pull request: `#7` in its own repository, the platform's own form elsewhere. */
    private refOf(job: AgentJob): string {
        const scope = job.sourceScope ?? job.repositoryFullName;
        if (job.sourcePlugin === job.codePlugin && scope === job.repositoryFullName) return `#${job.issueNumber}`;
        return this.work.for(job.sourcePlugin).formatRef(scope, job.issueNumber);
    }

    /** The credentials hint of a code operation: it belongs to the config's platform, so only that platform's code gets it. */
    private codeHint(job: AgentJob, config: AgentRepositoryConfig | null): number | null {
        return job.codePlugin === job.sourcePlugin ? (config?.useInstallationId ?? null) : null;
    }

    /**
     * The branch a follow-up pushes to: a `ci_fix` job (or any job based on an `agent/` branch) continues its PARENT's branch
     * and pull request instead of opening new ones. Null for every other job.
     */
    private async reusedBranch(job: AgentJob): Promise<string | null> {
        const baseIsAgentBranch = typeof job.baseRef === 'string' && job.baseRef.startsWith('agent/');
        if (job.trigger !== 'ci_fix' && !baseIsAgentBranch) return null;
        const parent = job.parentJobId ? await this.jobsRepository?.findById(job.parentJobId).catch(() => null) : null;
        if (parent?.branchName && parent.repositoryFullName === job.repositoryFullName && (job.trigger === 'ci_fix' || parent.branchName === job.baseRef)) return parent.branchName;
        // The parent never recorded its branch (or is gone): the branch the job was seeded from is still the pull request's head.
        return job.trigger === 'ci_fix' && baseIsAgentBranch ? job.baseRef : null;
    }

    async publish(input: PublishInput): Promise<PublishResult> {
        const { job, config } = input;
        const installationId = this.codeHint(job, config);

        // What a test run found is kept for the dashboard and the next run, whoever published it.
        const testReport = parseTestReport(input.resultSummary);
        if (testReport) await this.environments.recordRun(job, testReport).catch(() => undefined);

        // Reviewers, testers and triage never write code: they only report.
        // An investigator answers a question: its answer is the report, with or without a test report or findings. A read-only job with no ticket
        // to post on (a pasted diff, a document, a task) reports on the job page the same way.
        if (job.role === 'qa_tester' || job.role === 'investigator' || (job.role === 'code_reviewer' && job.targetType !== 'pull_request' && job.targetType !== 'issue')) return await this.publishReport(input, installationId);
        if (job.role === 'code_reviewer') return await this.publishReview(input, installationId);
        if (job.role !== 'issue_solver') {
            return await this.reportOnly(input, installationId);
        }

        const publishPr = config?.publishDraftPr ?? this.env.get('AGENT_PUBLISH_DRAFT_PR');
        if (!publishPr) {
            return { published: false, skippedReason: 'draft pull request publication disabled' };
        }
        if (!job.baseSha) {
            return { published: false, error: 'job has no recorded base commit', errorKind: 'publication_failure' };
        }

        try {
            // Other write repositories first: a rejected change anywhere fails the job before the main pull request exists.
            const extra = await this.publishOthers(input);
            const rejected = extra.find((entry) => entry.error);
            if (rejected) {
                return { published: false, error: `${rejected.repository}: ${rejected.error}`, errorKind: 'artifact_rejected', extra };
            }
            const opened = extra.filter((entry) => entry.pullRequestUrl);
            const alsoNote = opened.length ? `Also changed:\n${opened.map((entry) => `- ${entry.repository}: ${entry.pullRequestUrl}`).join('\n')}` : undefined;

            const patch = await this.workspace.collectPatch(input.workerId, job.baseSha);
            if (patch.length === 0) {
                if (opened.length) {
                    await this.comment(job, installationId, input.resultSummary, undefined, alsoNote);
                    return { published: true, pullRequestUrl: opened[0].pullRequestUrl, branchName: opened[0].branchName, changedFiles: 0, extra };
                }
                await this.comment(job, installationId, input.resultSummary, undefined, 'The agent finished without producing any file changes.');
                return { published: false, skippedReason: 'agent produced no changes', extra };
            }

            const reuse = await this.reusedBranch(job);
            // The pull request's own base is the repository's, not the branch being continued.
            const base = (reuse ? config?.baseBranch : job.baseRef || config?.baseBranch) || 'main';
            const target: PublishTarget = { codePlugin: job.codePlugin, repository: job.repositoryFullName, baseSha: job.baseSha, baseRef: base, hint: installationId, ...(reuse ? { branch: reuse } : {}) };
            const applied = await this.applyValidateAndPush(job, config, target, patch, input.resultSummary);
            if (!applied.ok) return { ...applied.result, extra };

            const pr = await this.ensurePullRequest(job, target, applied.branchName, this.pullRequestBody(job, input.resultSummary));
            await this.comment(job, installationId, input.resultSummary, pr.url, alsoNote);
            return {
                published: true,
                branchName: applied.branchName,
                commitSha: applied.commitSha,
                pullRequestUrl: pr.url,
                changedFiles: applied.changedFiles,
                files: applied.files,
                filesTotal: applied.filesTotal,
                extra,
            };
        } catch (error) {
            return { published: false, error: sanitizeError(error), errorKind: 'publication_failure' };
        }
    }

    private async ensurePullRequest(job: AgentJob, target: PublishTarget, branchName: string, body: string) {
        const gateway = this.code.for(target.codePlugin);
        return (
            (await gateway.findOpenPullRequest(target.repository, branchName, target.hint)) ??
            (await gateway.createPullRequest(
                target.repository,
                { title: `[agent] ${job.issueTitle ?? `Resolve ${this.refOf(job)}`}`.slice(0, 200), head: branchName, base: target.baseRef, body, draft: true },
                target.hint,
            ))
        );
    }

    /** Each write checkout under .repos/ is diffed on its own and proposed as a draft pull request on its own platform. */
    private async publishOthers(input: PublishInput): Promise<ExtraPublication[]> {
        const { job, config } = input;
        const out: ExtraPublication[] = [];
        for (const checkout of input.checkouts ?? []) {
            if (checkout.grant.access !== 'write' || !checkout.baseSha) continue;
            const { codePlugin, repository } = checkout.grant;
            try {
                const patch = await this.workspace.collectPatch(input.workerId, checkout.baseSha, checkout.dir);
                if (patch.length === 0) {
                    out.push({ codePlugin, repository, skippedReason: 'no changes' });
                    continue;
                }
                const target: PublishTarget = {
                    codePlugin,
                    repository,
                    baseSha: checkout.baseSha,
                    baseRef: checkout.baseRef || 'main',
                    hint: codePlugin === job.sourcePlugin ? (config?.useInstallationId ?? null) : null,
                };
                const applied = await this.applyValidateAndPush(job, config, target, patch, input.resultSummary);
                if (!applied.ok) {
                    out.push({ codePlugin, repository, error: applied.result.error, skippedReason: applied.result.skippedReason });
                    continue;
                }
                const body = [
                    `Part of the agent's work on ${this.refOf(job)}; the main change is in ${job.repositoryFullName}. **Review carefully; never merged automatically.**`,
                    input.resultSummary ? `## Summary\n\n${input.resultSummary.slice(0, 6000)}` : '',
                    jobMarker(job.id),
                ]
                    .filter(Boolean)
                    .join('\n\n');
                const pr = await this.ensurePullRequest(job, target, applied.branchName, body);
                out.push({ codePlugin, repository, pullRequestUrl: pr.url, branchName: applied.branchName, changedFiles: applied.changedFiles, files: applied.files });
            } catch (error) {
                out.push({ codePlugin, repository, error: sanitizeError(error) });
            }
        }
        return out;
    }

    /** Best-effort outcome comment for roles that do not publish code. */
    private async reportOnly(input: PublishInput, installationId: number | null): Promise<PublishResult> {
        try {
            await this.comment(input.job, installationId, input.resultSummary);
            return { published: false, skippedReason: `${input.job.role} reports by comment only` };
        } catch (error) {
            return { published: false, error: sanitizeError(error), errorKind: 'publication_failure' };
        }
    }

    /**
     * The deliverable of a test run, or of a review of a release or a list of commits: a report. On a pull request it is a
     * normal review that also carries the test results; elsewhere it is a comment on the ticket it was asked to report on, and
     * with no ticket at all it lives on the job page (the result summary), which is where the person who asked will look.
     */
    private async publishReport(input: PublishInput, installationId: number | null): Promise<PublishResult> {
        const { job } = input;
        const testReport = parseTestReport(input.resultSummary);
        const parsed = parseReviewFindings(input.resultSummary);
        const narrative = stripTestReportBlocks(stripReviewBlocks(input.resultSummary ?? ''));
        const { botName } = await this.identity(job.sourcePlugin);
        const findings = parsed.findings;
        // An investigation is an answer, not a review: without findings it is not headed "Review by ..., no problems found".
        const answerOnly = job.role === 'investigator' && !findings.length && !parsed.problems.length;
        const body = [
            answerOnly ? [parsed.summary, narrative].filter(Boolean).join('\n\n') : renderReviewSummary({ botName, summary: [parsed.summary, narrative].filter(Boolean).join('\n\n'), findings, inlinePosted: 0, problems: parsed.problems }),
            testReport ? renderTestReport(testReport) : '',
        ]
            .filter(Boolean)
            .join('\n\n');
        const publisher = this.code.for(job.codePlugin).review;
        try {
            if (job.targetType === 'pull_request' && publisher && job.issueNumber > 0) {
                const review = await publisher.publishReview(job.repositoryFullName, { number: job.issueNumber, commitSha: job.baseSha ?? null, report: { summary: body, findings, conclusion: testReport && testReport.checks.some((check) => check.status === 'fail') ? 'failure' : reviewConclusion(findings) } }, installationId);
                await this.followUp.succeeded(job, { summary: parsed.summary || null }, { comment: false });
                return { published: false, skippedReason: `${job.role} published a review (${findings.length} findings, ${review.inline} inline)` };
            }
            await this.comment(job, installationId, body || null);
            return { published: false, skippedReason: `${job.role} reports ${job.issueNumber > 0 ? 'by comment' : 'on the job page'}` };
        } catch (error) {
            return { published: false, error: sanitizeError(error), errorKind: 'publication_failure' };
        }
    }

    /**
     * A reviewer's deliverable is a review, not a comment: the agent's structured findings become inline comments on the
     * changed lines plus one summary, and the code host's own review UI carries the verdict (no comment on the thread).
     * Anything the platform cannot parse still reaches the reader as the plain report.
     */
    private async publishReview(input: PublishInput, installationId: number | null): Promise<PublishResult> {
        const { job } = input;
        const publisher = this.code.for(job.codePlugin).review;
        const parsed = parseReviewFindings(input.resultSummary);
        const narrative = stripReviewBlocks(input.resultSummary ?? '');
        if (!publisher || job.targetType !== 'pull_request') {
            // No review API on this code host (or the item is not a change): the narrative is the review.
            await this.comment(job, installationId, narrative || parsed.summary || null);
            return { published: false, skippedReason: `${job.role} reports by comment only` };
        }

        const findings = parsed.findings;
        const { botName } = await this.identity(job.sourcePlugin);
        const summary = renderReviewSummary({
            botName,
            summary: [parsed.summary, narrative].filter(Boolean).join('\n\n'),
            findings,
            inlinePosted: 0,
            problems: parsed.problems,
        });
        try {
            const review = await publisher.publishReview(
                job.repositoryFullName,
                {
                    number: job.issueNumber,
                    commitSha: job.baseSha ?? null,
                    report: { summary, findings, conclusion: reviewConclusion(findings) },
                },
                installationId,
            );
            // Notifiers still hear about the outcome; the pull request gets the review itself, not a status comment.
            await this.followUp.succeeded(job, { summary: parsed.summary || null }, { comment: false });
            // The check is what branch protection can require; the review itself is not.
            if (!job.baseSha) {
                return { published: false, skippedReason: `${job.role} published a review (${findings.length} findings, ${review.inline} inline)` };
            }
            const conclusion = reviewConclusion(findings);
            await publisher
                .setCheck?.(
                    job.repositoryFullName,
                    {
                        name: REVIEW_CHECK_NAME,
                        commitSha: job.baseSha,
                        status: 'completed',
                        conclusion,
                        summary: summary.slice(0, 60_000),
                        detailsUrl: review.url,
                    },
                    installationId,
                )
                .catch(() => null);
            return { published: false, skippedReason: `${job.role} published a review (${findings.length} findings, ${review.inline} inline)` };
        } catch (error) {
            return { published: false, error: sanitizeError(error), errorKind: 'publication_failure' };
        }
    }

    /** The bot's name on the platform that owns the item (its own name, or a neutral fallback). */
    private async identity(source: string): Promise<{ botName: string }> {
        try {
            const { plugin, ctx } = await this.registry.platform(source);
            const bot = await plugin.getBot(ctx);
            return { botName: bot?.name ?? 'The agent' };
        } catch {
            return { botName: 'The agent' };
        }
    }

    async notifyFailure(job: AgentJob, _installationId: number | null, message: string): Promise<void> {
        await this.followUp.failed(job, message);
    }

    private async comment(
        job: AgentJob,
        _installationId: number | null,
        summary: string | null,
        pullRequestUrl?: string,
        note?: string,
    ): Promise<void> {
        // Strict, as before: a report that could not be posted is a failed publication, not a silent success.
        await this.followUp.succeeded(job, { summary, pullRequestUrl, note }, { strict: true });
    }

    private pullRequestBody(job: AgentJob, summary: string | null): string {
        const ref = this.refOf(job);
        const crossPlatform = job.sourcePlugin !== job.codePlugin;
        return [
            `Automated draft for ${ref}. **Review carefully; this was produced by an agent and is never merged automatically.**`,
            summary ? `## Summary\n\n${summary.slice(0, 6000)}` : '',
            // A ticket on another platform cannot be auto-linked by the code host: give the reader the address.
            crossPlatform && job.issueUrl ? `Ticket: ${job.issueUrl}` : '',
            `Refs ${ref}`,
            jobMarker(job.id),
        ]
            .filter(Boolean)
            .join('\n\n');
    }

    private async applyValidateAndPush(
        job: AgentJob,
        config: AgentRepositoryConfig | null,
        target: PublishTarget,
        patch: Buffer,
        summary: string | null,
    ): Promise<
        { ok: true; branchName: string; commitSha: string; changedFiles: number; files: ChangedFile[]; filesTotal: number } | { ok: false; result: PublishResult }
    > {
        const access = await this.code.for(target.codePlugin).access(target.repository, 'write', target.hint);
        const root = this.env.get('AGENT_WORKSPACE_ROOT');
        await mkdir(root, { recursive: true });
        const dir = await mkdtemp(join(root, `${job.id.slice(0, 8)}-publish-`));
        const branchName = target.branch ?? `agent/issue-${job.issueNumber}/${job.id}`;

        try {
            await this.cleanCheckout(dir, access, target.baseSha, target.branch ?? target.baseRef);
            const git = (args: string[], extra: { input?: Buffer; env?: Record<string, string> } = {}) =>
                runGit(args, { cwd: dir, env: { ...access.gitEnv, ...extra.env }, secrets: access.secrets, input: extra.input });

            try {
                await git(['apply', '--index', '--binary', '--whitespace=nowarn', '-'], { input: patch });
            } catch (error) {
                return {
                    ok: false,
                    result: {
                        published: false,
                        error: `result patch does not apply to base ${target.baseSha.slice(0, 12)}: ${sanitizeError(error)}`,
                        errorKind: 'artifact_rejected',
                    },
                };
            }

            // Authoritative change set: recomputed here from the applied result.
            const raw = (await git(['diff', '--cached', '--raw', '-z', '--no-renames', '--abbrev=40', 'HEAD'])).toString('utf8');
            const entries = parseRawDiff(raw);
            for (const entry of entries) {
                if (entry.newMode !== '000000' && entry.newMode !== '?') {
                    const size = await gitText(['cat-file', '-s', `:${entry.path}`], { cwd: dir }).catch(() => '0');
                    entry.size = Number.parseInt(size, 10);
                }
            }
            const verdict = validateChangeSet(entries, { maxFileBytes: this.env.get('AGENT_MAX_FILE_BYTES') });
            // The policy that allowed the job also says which files it may touch.
            const pathProblems = violations(entries.map((entry) => entry.path), pathRulesOf(job.policySnapshot, config));
            if (pathProblems.length) {
                verdict.rejected.push(...pathProblems);
                verdict.ok = false;
            }
            if (!verdict.ok) {
                const reasons = verdict.rejected.slice(0, 10).map((r) => `${r.path}: ${r.reason}`).join('; ');
                return { ok: false, result: { published: false, error: `result rejected: ${reasons}`, errorKind: 'artifact_rejected' } };
            }
            if (entries.length === 0) {
                return { ok: false, result: { published: false, skippedReason: 'agent produced no effective changes' } };
            }

            const stats = summarizeChanges((await git(['diff', '--cached', '--numstat', '-z', '--no-renames', 'HEAD'])).toString('utf8'), entries);
            await git(['switch', '-q', '-c', branchName]);
            const identity = {
                GIT_AUTHOR_NAME: BOT_NAME,
                GIT_AUTHOR_EMAIL: BOT_EMAIL,
                GIT_COMMITTER_NAME: BOT_NAME,
                GIT_COMMITTER_EMAIL: BOT_EMAIL,
            };
            const message = [
                `agent: ${job.issueTitle ?? `resolve #${job.issueNumber}`}`.slice(0, 200),
                '',
                summary ? summary.slice(0, 4000) : '',
                // `#7` would point at the wrong issue in another repository.
                `Refs ${target.repository === job.repositoryFullName ? this.refOf(job) : this.work.for(job.sourcePlugin).formatRef(job.sourceScope ?? job.repositoryFullName, job.issueNumber)}`,
                `Agent-Job: ${job.id}`,
            ].join('\n');
            await git(['-c', 'commit.gpgsign=false', 'commit', '-q', '--no-verify', '-m', message], { env: identity });
            const commitSha = await gitText(['rev-parse', 'HEAD'], { cwd: dir });
            const tree = await gitText(['rev-parse', 'HEAD^{tree}'], { cwd: dir });

            // Idempotent push: same tree already on the remote branch => nothing to do.
            const remote = (await git(['ls-remote', '--heads', access.cloneUrl, `refs/heads/${branchName}`])).toString('utf8').trim();
            const remoteSha = remote.split(/\s+/)[0];
            if (remoteSha) {
                await git(['fetch', '--depth', '1', '--no-tags', access.cloneUrl, `refs/heads/${branchName}`]);
                const remoteTree = await gitText(['rev-parse', 'FETCH_HEAD^{tree}'], { cwd: dir });
                if (remoteTree === tree) {
                    return { ok: true, branchName, commitSha: remoteSha, changedFiles: entries.length, files: stats.files, filesTotal: stats.total };
                }
                // A continued branch is somebody's pull request: only ever fast-forward it (a moved head fails the push, loudly).
                await git(target.branch ? ['push', access.cloneUrl, `HEAD:refs/heads/${branchName}`] : ['push', `--force-with-lease=refs/heads/${branchName}:${remoteSha}`, access.cloneUrl, `HEAD:refs/heads/${branchName}`]);
            } else {
                await git(['push', access.cloneUrl, `HEAD:refs/heads/${branchName}`]);
            }
            return { ok: true, branchName, commitSha, changedFiles: entries.length, files: stats.files, filesTotal: stats.total };
        } catch (error) {
            if (error instanceof GitError) {
                return { ok: false, result: { published: false, error: sanitizeError(error, access.secrets), errorKind: 'publication_failure' } };
            }
            throw error;
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    }

    /** Fetch exactly the recorded base commit into an empty repo (never trusts a moved branch). */
    private async cleanCheckout(dir: string, access: RepoAccess, baseSha: string, baseRef: string): Promise<void> {
        const git = (args: string[]) => runGit(args, { cwd: dir, env: access.gitEnv, secrets: access.secrets });
        await git(['init', '-q']);
        try {
            await git(['fetch', '--depth', '1', '--no-tags', access.cloneUrl, baseSha]);
        } catch {
            // Hosts that refuse fetch-by-sha: fetch the branch deeply and require the commit to be reachable.
            await git(['fetch', '--depth', '200', '--no-tags', access.cloneUrl, baseRef]);
            await git(['cat-file', '-e', `${baseSha}^{commit}`]);
            await git(['checkout', '-q', '--detach', baseSha]);
            return;
        }
        await git(['checkout', '-q', '--detach', baseSha]);
    }
}
