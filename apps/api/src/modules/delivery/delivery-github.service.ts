import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import type { Octokit } from '@octokit/rest';
import { GitHubAppService } from '@/plugins/github/github-app.service';
import { GithubRepositoriesRepository } from '@/plugins/github/github-apps.repository';
import type { AlertSource, Severity } from './delivery.logic';

export interface AlertContext {
    title: string;
    severity: Severity;
    description: string;
    remediation: string;
    advisory: string | null;
    path: string | null;
    url: string | null;
}

export interface CheckRunState {
    name: string;
    status: 'success' | 'failure' | 'pending' | 'skipped';
    url: string | null;
    summary: string | null;
}

export interface ApprovalState {
    approved: number;
    reviewers: string[];
    changesRequested: string[];
}

const severity = (value: string | null | undefined): Severity => {
    const normalized = (value ?? '').toLowerCase();
    if (normalized === 'critical' || normalized === 'high' || normalized === 'medium' || normalized === 'low') return normalized;
    if (normalized === 'error') return 'high';
    if (normalized === 'warning') return 'medium';
    return 'unknown';
};

const checkState = (run: { status?: string | null; conclusion?: string | null }): CheckRunState['status'] => {
    if (run.status !== 'completed') return 'pending';
    if (run.conclusion === 'success') return 'success';
    if (run.conclusion === 'neutral' || run.conclusion === 'skipped') return 'skipped';
    return 'failure';
};

/**
 * What the code host can tell the delivery features: the alert behind a fix, the checks and approvals of a pull
 * request, and the preview deployment a pull request got. Read-only; it starts nothing and deploys nothing.
 */
@Injectable()
export class DeliveryGitHubService {
    private readonly logger = new Logger(DeliveryGitHubService.name);

    constructor(
        private readonly github: GitHubAppService,
        private readonly repositories: GithubRepositoriesRepository,
    ) {}

    private async client(repository: string): Promise<{ octokit: Octokit; owner: string; repo: string } | null> {
        const row = await this.repositories.findByFullName(repository);
        if (!row) return null;
        const [owner, repo] = row.fullName.split('/');
        if (!owner || !repo) return null;
        return { octokit: (await this.github.installationClient(row.installationId)) as unknown as Octokit, owner, repo };
    }

    private async require(repository: string): Promise<{ octokit: Octokit; owner: string; repo: string }> {
        const client = await this.client(repository);
        if (!client) throw new BadRequestException(`${repository} is not accessible to the code host's app (not installed, or not synced yet)`);
        return client;
    }

    /** The alert itself, so a fix job carries the advisory rather than a link somebody has to open. */
    async alert(repository: string, source: AlertSource, number: number): Promise<AlertContext> {
        const { octokit, owner, repo } = await this.require(repository);
        try {
            if (source === 'dependabot') {
                const { data } = await octokit.rest.dependabot.getAlert({ owner, repo, alert_number: number });
                const advisory = data.security_advisory;
                const vulnerability = data.security_vulnerability;
                const patched = vulnerability?.first_patched_version?.identifier;
                return {
                    title: advisory?.summary ?? `Dependabot alert #${number} in ${repository}`,
                    severity: severity(advisory?.severity),
                    description: [advisory?.description, data.dependency?.package?.name ? `Package: ${data.dependency.package.name}${vulnerability?.vulnerable_version_range ? ` (${vulnerability.vulnerable_version_range})` : ''}` : null, data.dependency?.manifest_path ? `Manifest: ${data.dependency.manifest_path}` : null]
                        .filter(Boolean)
                        .join('\n'),
                    remediation: patched ? `Upgrade to ${patched} or later.` : 'Upgrade to a version the advisory lists as fixed, or remove the dependency.',
                    advisory: advisory?.ghsa_id ?? advisory?.cve_id ?? null,
                    path: data.dependency?.manifest_path ?? null,
                    url: data.html_url ?? null,
                };
            }
            if (source === 'code_scanning') {
                const { data } = await octokit.rest.codeScanning.getAlert({ owner, repo, alert_number: number });
                return {
                    title: data.rule?.description ?? `Code-scanning alert #${number} in ${repository}`,
                    severity: severity(data.rule?.severity),
                    description: [data.rule?.description, data.most_recent_instance?.location?.path ? `Path: ${data.most_recent_instance.location.path}${data.most_recent_instance.location.start_line ? `:${data.most_recent_instance.location.start_line}` : ''}` : null]
                        .filter(Boolean)
                        .join('\n'),
                    remediation: data.rule?.help ?? 'Fix the rule violation at the reported location.',
                    advisory: data.rule?.id ?? null,
                    path: data.most_recent_instance?.location?.path ?? null,
                    url: data.html_url ?? null,
                };
            }
            const { data } = await octokit.rest.secretScanning.getAlert({ owner, repo, alert_number: number });
            return {
                title: data.secret_type_display_name ?? `Secret-scanning alert #${number} in ${repository}`,
                severity: 'high',
                description: `A ${data.secret_type_display_name ?? data.secret_type ?? 'secret'} was found in the repository. Revoke and rotate it: removing it from the code does not undo the exposure.`,
                remediation: 'Revoke the secret at its issuer, rotate it, and update wherever the new value is configured. Never commit the new value.',
                advisory: null,
                path: null,
                url: data.html_url ?? null,
            };
        } catch (error) {
            this.logger.warn(`Could not read ${source} alert #${number} in ${repository}: ${error instanceof Error ? error.message : String(error)}`);
            throw new BadRequestException(`The code host could not read ${source} alert #${number} in ${repository}. Give the alert details explicitly instead.`);
        }
    }

    /** Check runs for a ref. Empty when the host does not report any. */
    async checks(repository: string, ref: string): Promise<CheckRunState[]> {
        const { octokit, owner, repo } = await this.require(repository);
        const { data } = await octokit.rest.checks.listForRef({ owner, repo, ref, per_page: 50 });
        return data.check_runs.map((run) => ({
            name: run.name,
            status: checkState(run),
            url: run.html_url ?? null,
            summary: run.output?.title ?? run.output?.summary?.slice(0, 200) ?? null,
        }));
    }

    /** Latest review per person: a later comment does not erase an approval, a change request does. */
    async approvals(repository: string, pullNumber: number): Promise<ApprovalState> {
        const { octokit, owner, repo } = await this.require(repository);
        const { data } = await octokit.rest.pulls.listReviews({ owner, repo, pull_number: pullNumber, per_page: 100 });
        const latest = new Map<string, string>();
        for (const review of data) {
            if (!review.user?.login || !review.state) continue;
            latest.set(review.user.login, review.state);
        }
        const reviewers = [...latest.keys()];
        return {
            approved: [...latest.values()].filter((state) => state === 'APPROVED').length,
            reviewers,
            changesRequested: reviewers.filter((login) => latest.get(login) === 'CHANGES_REQUESTED'),
        };
    }

    /** The URL of the latest successful preview deployment for a ref, when the project publishes one. */
    async previewUrl(repository: string, ref: string): Promise<{ url: string; environment: string } | null> {
        const client = await this.client(repository);
        if (!client) return null;
        const { octokit, owner, repo } = client;
        try {
            const { data: deployments } = await octokit.rest.repos.listDeployments({ owner, repo, ref, per_page: 10 });
            for (const deployment of deployments) {
                const { data: statuses } = await octokit.rest.repos.listDeploymentStatuses({ owner, repo, deployment_id: deployment.id, per_page: 5 });
                const success = statuses.find((status) => status.state === 'success');
                const url = success?.environment_url ?? success?.target_url ?? null;
                if (url) return { url, environment: success?.environment ?? deployment.environment };
            }
            return null;
        } catch (error) {
            this.logger.warn(`Could not read deployments of ${repository}@${ref}: ${error instanceof Error ? error.message : String(error)}`);
            return null;
        }
    }

    /** The head commit of a pull request, for check runs and deployments. */
    async pullRequestHead(repository: string, pullNumber: number): Promise<{ sha: string; url: string; baseRef: string } | null> {
        const client = await this.client(repository);
        if (!client) return null;
        const { data } = await client.octokit.rest.pulls.get({ owner: client.owner, repo: client.repo, pull_number: pullNumber });
        return { sha: data.head.sha, url: data.html_url, baseRef: data.base.ref };
    }
}
