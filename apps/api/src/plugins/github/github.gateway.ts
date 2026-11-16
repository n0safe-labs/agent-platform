import { Injectable } from '@nestjs/common';
import type { Octokit } from '@octokit/rest';
import type { PluginContext, PullRequestRef, RepoAccess, RepositoryGateway, ScopeHint } from '@agent-platform/plugin-sdk';
import { EnvService } from '@/config/env/env.module';
import { GitHubAppService, GitHubUnavailableError } from '@/plugins/github/github-app.service';
import { GithubRepositoriesRepository } from '@/plugins/github/github-apps.repository';
import { httpAuthEnv } from '@/core/git/git-runner';
import { GithubSpeaker } from './github-speaker.service';
import { GithubReviewPublisher } from './github-review.publisher';
import { GithubInsight } from './github-insight';

/**
 * Talks to GitHub on the platform's behalf.
 *  - git credentials: always short-lived, per-repository App installation tokens (read for clones, write only to push);
 *  - comments, reactions, issues and pull requests: the connected speaking account when there is one, so they
 *    visibly come from the bot's account; otherwise the App's own bot.
 */
@Injectable()
export class GithubGateway implements RepositoryGateway {
    /** Set by the plugin: gives the gateway the plugin context (config, store) lazily. */
    context: () => Promise<PluginContext> = async () => {
        throw new Error('GitHub gateway used before the plugin was registered');
    };

    constructor(
        private readonly env: EnvService,
        private readonly github: GitHubAppService,
        private readonly repositories: GithubRepositoriesRepository,
        private readonly speaker: GithubSpeaker,
    ) {
        this.review = new GithubReviewPublisher(
            (repositoryFullName, hint) => this.installationClient(repositoryFullName, hint),
            (repositoryFullName, hint) => this.speakingClient(repositoryFullName, hint),
        );
    }

    /** Pull requests, commits, releases, branches and checks, read-only. */
    readonly insight = new GithubInsight((repositoryFullName, hint) => this.installationClient(repositoryFullName, hint));

    /** Reviews (inline comments + check run), where GitHub shows them. */
    readonly review: RepositoryGateway['review'];

    /** `owner/name#7`: unambiguous wherever it is quoted. */
    formatRef(scope: string, number: number): string {
        return `${scope}#${number}`;
    }

    private async installationFor(repositoryFullName: string, hint?: ScopeHint): Promise<number> {
        if (typeof hint === 'number' && hint) return hint;
        const repository = await this.repositories.findByFullName(repositoryFullName);
        if (!repository) {
            throw new GitHubUnavailableError(`Repository ${repositoryFullName} is not accessible to the GitHub App (not installed or not synced)`);
        }
        return repository.installationId;
    }

    private async installationClient(repositoryFullName: string, hint?: ScopeHint): Promise<Octokit> {
        return await this.github.installationClient(await this.installationFor(repositoryFullName, hint));
    }

    /** Whoever should speak: the connected account, or the App. */
    private async speakingClient(repositoryFullName: string, hint?: ScopeHint): Promise<Octokit> {
        const account = await this.speaker.octokit(await this.context());
        return account ?? (await this.installationClient(repositoryFullName, hint));
    }

    async access(repositoryFullName: string, mode: 'read' | 'write', hint?: ScopeHint): Promise<RepoAccess> {
        const installation = await this.installationFor(repositoryFullName, hint);
        const [, repoName] = repositoryFullName.split('/');
        const token = await this.github.mintInstallationToken(
            installation,
            [repoName],
            mode === 'write'
                ? { contents: 'write', pull_requests: 'write', issues: 'write', metadata: 'read' }
                : { contents: 'read', metadata: 'read' },
        );
        const webUrl = this.env.get('GITHUB_WEB_URL').replace(/\/+$/, '');
        const auth = httpAuthEnv(webUrl, token);
        const repository = await this.repositories.findByFullName(repositoryFullName);
        return { cloneUrl: `${webUrl}/${repositoryFullName}.git`, gitEnv: auth.env, secrets: auth.secrets, defaultBranch: repository?.defaultBranch };
    }

    async findOpenPullRequest(repositoryFullName: string, head: string, hint?: ScopeHint): Promise<PullRequestRef | null> {
        const octokit = await this.installationClient(repositoryFullName, hint);
        const [owner, repo] = repositoryFullName.split('/');
        const response = await octokit.rest.pulls.list({ owner, repo, state: 'open', head: `${owner}:${head}`, per_page: 5 });
        const found = response.data[0];
        return found ? { number: found.number, url: found.html_url } : null;
    }

    async createPullRequest(
        repositoryFullName: string,
        input: { title: string; head: string; base: string; body: string; draft: boolean; reviewers?: string[]; labels?: string[] },
        hint?: ScopeHint,
    ): Promise<PullRequestRef> {
        const octokit = await this.speakingClient(repositoryFullName, hint);
        const [owner, repo] = repositoryFullName.split('/');
        const created = await octokit.rest.pulls.create({ owner, repo, title: input.title, head: input.head, base: input.base, body: input.body, draft: input.draft });
        const ref = { number: created.data.number, url: created.data.html_url };
        // Reviewers and labels are conveniences: never fail the publication over them.
        if (input.reviewers?.length) await octokit.rest.pulls.requestReviewers({ owner, repo, pull_number: ref.number, reviewers: input.reviewers }).catch(() => undefined);
        if (input.labels?.length) await octokit.rest.issues.addLabels({ owner, repo, issue_number: ref.number, labels: input.labels }).catch(() => undefined);
        return ref;
    }

    async upsertComment(repositoryFullName: string, issueNumber: number, marker: string, body: string, hint?: ScopeHint): Promise<number | null> {
        const octokit = await this.speakingClient(repositoryFullName, hint);
        const [owner, repo] = repositoryFullName.split('/');
        const payload = `${marker}\n${body}`;
        for await (const page of octokit.paginate.iterator(octokit.rest.issues.listComments, { owner, repo, issue_number: issueNumber, per_page: 100 })) {
            const existing = page.data.find((comment) => comment.body?.includes(marker));
            if (existing) {
                try {
                    await octokit.rest.issues.updateComment({ owner, repo, comment_id: existing.id, body: payload });
                    return existing.id;
                } catch (error) {
                    // A comment written by the other identity cannot be edited (e.g. the speaker changed): post a new one.
                    const status = (error as { status?: number }).status;
                    if (status !== 403 && status !== 404) throw error;
                    break;
                }
            }
        }
        const created = await octokit.rest.issues.createComment({ owner, repo, issue_number: issueNumber, body: payload });
        return created.data.id;
    }

    async react(
        repositoryFullName: string,
        target: { issueNumber: number; commentId?: number },
        reaction: 'eyes' | 'rocket' | '+1' | 'confused' | 'hooray',
        hint?: ScopeHint,
    ): Promise<void> {
        try {
            const octokit = await this.speakingClient(repositoryFullName, hint);
            const [owner, repo] = repositoryFullName.split('/');
            if (target.commentId) await octokit.rest.reactions.createForIssueComment({ owner, repo, comment_id: target.commentId, content: reaction });
            else await octokit.rest.reactions.createForIssue({ owner, repo, issue_number: target.issueNumber, content: reaction });
        } catch {
            // best effort: a missing reaction must never fail a job
        }
    }

    async createIssue(repositoryFullName: string, input: { title: string; body: string }, hint?: ScopeHint): Promise<{ number: number; url: string }> {
        const octokit = await this.speakingClient(repositoryFullName, hint);
        const [owner, repo] = repositoryFullName.split('/');
        const response = await octokit.rest.issues.create({ owner, repo, title: input.title, body: input.body });
        return { number: response.data.number, url: response.data.html_url };
    }

    /** Set by the plugin: the Projects (v2) boards an item is on, by title. Without it an item simply has no boards. */
    boardsOf?: (repositoryFullName: string, issueNumber: number, kind: 'issue' | 'pull_request') => Promise<string[]>;

    /** `open` / `closed`, in GitHub's own words, for the cross-platform mirror status. */
    async itemStatus(repositoryFullName: string, issueNumber: number, hint?: ScopeHint): Promise<string | null> {
        const octokit = await this.installationClient(repositoryFullName, hint);
        const [owner, repo] = repositoryFullName.split('/');
        try {
            const response = await octokit.rest.issues.get({ owner, repo, issue_number: issueNumber });
            return response.data.state ?? null;
        } catch (error) {
            if ((error as { status?: number }).status === 404) return null;
            throw error;
        }
    }

    async getIssue(repositoryFullName: string, issueNumber: number, hint?: ScopeHint, kind?: 'issue' | 'pull_request'): Promise<{ title: string; body: string; labels: string[]; boards: string[]; context: Record<string, string[]> } | null> {
        const octokit = await this.installationClient(repositoryFullName, hint);
        const [owner, repo] = repositoryFullName.split('/');
        try {
            const response = await octokit.rest.issues.get({ owner, repo, issue_number: issueNumber });
            const labels = (response.data.labels ?? []).map((label) => (typeof label === 'string' ? label : (label.name ?? ''))).filter(Boolean);
            // Best effort, like every other lookup of where an item sits: a missing permission means "no boards", never a failed job.
            const boards = await this.boardsOf?.(repositoryFullName, issueNumber, kind ?? 'issue').catch(() => [] as string[]) ?? [];
            const milestone = response.data.milestone?.title;
            return {
                title: response.data.title,
                body: response.data.body ?? '',
                labels,
                boards,
                context: {
                    organization: [owner],
                    project: [repositoryFullName],
                    ...(boards.length ? { board: boards } : {}),
                    ...(milestone ? { milestone: [milestone] } : {}),
                    ...(labels.length ? { label: labels } : {}),
                },
            };
        } catch (error) {
            if ((error as { status?: number }).status === 404) return null;
            throw error;
        }
    }
}
