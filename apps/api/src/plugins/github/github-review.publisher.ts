import type { Octokit } from '@octokit/rest';
import type { ReviewFinding, ReviewPublisher, ReviewReport, ScopeHint } from '@agent-platform/plugin-sdk';
import { sortFindings } from '@/modules/agent-jobs/utils/review-findings';

/**
 * Publishes a review where GitHub shows reviews: one PR review carrying the summary plus inline comments on the
 * changed lines, and a check run that branch protection can require.
 *
 * GitHub refuses a review comment on a line that is not part of the diff. Such findings are retried without a line
 * (they still carry their severity and title) instead of failing the whole review, so a run never loses content because
 * of one bad line number.
 */

const MAX_INLINE = 30;
/** GitHub refuses diffs beyond this in a single API call: past it the reviewer reads files instead. */
const MAX_PATCH_CHARS = 180_000;

const ICON: Record<ReviewFinding['severity'], string> = { critical: '🟥', major: '🟧', minor: '🟨', info: '🟦' };

/** The body of one inline comment: the finding, and the suggested edit as a ready-to-apply block. */
export function inlineBody(finding: ReviewFinding, includeLine: boolean): string {
    const header = `${ICON[finding.severity]} **${finding.severity.toUpperCase()}: ${finding.title}**`;
    const parts = [header, '', finding.body];
    if (!includeLine) parts.push('', '_The line this finding points at is not part of the diff._');
    if (finding.suggestion) parts.push('', '```suggestion', finding.suggestion.replace(/```/g, '``\\`'), '```');
    return parts.join('\n');
}

export class GithubReviewPublisher implements ReviewPublisher {
    constructor(
        private readonly installationClient: (repositoryFullName: string, hint?: ScopeHint) => Promise<Octokit>,
        private readonly speakingClient: (repositoryFullName: string, hint?: ScopeHint) => Promise<Octokit>,
    ) {}

    /**
     * The PR diff as GitHub computes it, both ends pinned by sha. The agent's checkout is the head commit only, so
     * without this a reviewer would have to guess what changed.
     */
    async diff(
        repositoryFullName: string,
        number: number,
        hint?: ScopeHint,
    ): Promise<{ baseSha: string | null; headSha: string | null; patch: string; truncated: boolean }> {
        const octokit = await this.installationClient(repositoryFullName, hint);
        const [owner, repo] = repositoryFullName.split('/');
        const pull = await octokit.rest.pulls.get({ owner, repo, pull_number: number });
        const baseSha = pull.data.base?.sha ?? null;
        const headSha = pull.data.head?.sha ?? null;
        const response = await octokit.rest.pulls.get({
            owner,
            repo,
            pull_number: number,
            mediaType: { format: 'diff' },
        });
        const patch = String(response.data ?? '');
        return patch.length > MAX_PATCH_CHARS
            ? { baseSha, headSha, patch: patch.slice(0, MAX_PATCH_CHARS), truncated: true }
            : { baseSha, headSha, patch, truncated: false };
    }

    async publishReview(
        repositoryFullName: string,
        input: { number: number; commitSha?: string | null; report: ReviewReport },
        hint?: ScopeHint,
    ): Promise<{ url: string | null; inline: number }> {
        const octokit = await this.speakingClient(repositoryFullName, hint);
        const [owner, repo] = repositoryFullName.split('/');
        const findings = sortFindings(input.report.findings);

        const comments: Array<Record<string, unknown>> = [];
        for (const finding of findings) {
            if (comments.length >= MAX_INLINE) break;
            if (!finding.file || !finding.line) continue;
            comments.push({
                path: finding.file,
                line: finding.line,
                side: 'RIGHT',
                body: inlineBody(finding, true),
            });
        }

        const submit = async (body: string, withComments: Array<Record<string, unknown>>, event: 'COMMENT' | 'REQUEST_CHANGES' | 'APPROVE') => {
            const created = await octokit.rest.pulls.createReview({
                owner,
                repo,
                pull_number: input.number,
                ...(input.commitSha ? { commit_id: input.commitSha } : {}),
                body,
                event,
                ...(withComments.length ? { comments: withComments as never } : {}),
            });
            return created.data;
        };

        // A review that changes nothing still says so: it is the reviewer's visible verdict on the change.
        const event = input.report.conclusion === 'failure' ? 'REQUEST_CHANGES' : 'COMMENT';
        let inline = comments.length;
        try {
            const review = await submit(input.report.summary, comments, event);
            return { url: review.html_url ?? null, inline };
        } catch (error) {
            if (!comments.length) throw error;
            // One unattachable line fails the whole review: keep the summary and drop the inline comments, then retry.
            inline = 0;
            const review = await submit(`${input.report.summary}\n\n_The line-by-line comments could not be attached to this diff._`, [], event);
            return { url: review.html_url ?? null, inline };
        }
    }

    async setCheck(
        repositoryFullName: string,
        input: {
            name: string;
            commitSha: string;
            status: 'queued' | 'in_progress' | 'completed';
            conclusion?: 'success' | 'neutral' | 'failure' | 'cancelled' | null;
            summary: string;
            detailsUrl?: string | null;
            id?: number | null;
        },
        hint?: ScopeHint,
    ): Promise<number | null> {
        // A check run belongs to the App, not to a speaking account: always the installation client.
        const octokit = await this.installationClient(repositoryFullName, hint);
        const [owner, repo] = repositoryFullName.split('/');
        const payload = {
            name: input.name,
            head_sha: input.commitSha,
            status: input.status,
            ...(input.status === 'completed' ? { conclusion: input.conclusion ?? 'neutral' as const } : {}),
            ...(input.detailsUrl ? { details_url: input.detailsUrl } : {}),
            output: { title: input.name, summary: input.summary.slice(0, 65_000) },
        };
        try {
            if (input.id) {
                const updated = await octokit.rest.checks.update({ owner, repo, check_run_id: input.id, ...payload });
                return updated.data.id;
            }
            const created = await octokit.rest.checks.create({ owner, repo, ...payload });
            return created.data.id;
        } catch {
            // Checks need the "checks: write" permission: an App without it just has no check, never a failed review.
            return null;
        }
    }
}
