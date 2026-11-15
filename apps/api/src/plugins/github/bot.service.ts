import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { EnvService } from '@/config/env/env.module';
import type { Person, ProjectRef, TargetType, WorkItem } from '@agent-platform/plugin-sdk';
import { botIdentity, TRIAGE_LABEL, TRIGGER_LABEL, validateBotName, type BotIdentity } from './bot';
import { GitHubAppService, GitHubUnavailableError } from './github-app.service';
import { GithubAppsRepository, GithubRepositoriesRepository } from './github-apps.repository';
import { installUrl } from './manifest';

const MAX_REPOS_FOR_PEOPLE = 40;

/**
 * Everything about the bot as a teammate: its identity, name availability, the machine user that can be
 * assigned, and the GitHub-backed pickers (people, issues, PRs) that replace typed inputs in the dashboard.
 */
@Injectable()
export class BotService {
    /** Overridable in tests. */
    fetchImpl: typeof fetch = (...args) => fetch(...args);
    /** Set by the GitHub plugin: the connected account that speaks as the bot, if any. */
    speaker: () => Promise<{ login: string; id: number } | null> = async () => null;

    constructor(
        private readonly env: EnvService,
        private readonly github: GitHubAppService,
        private readonly apps: GithubAppsRepository,
        private readonly repositories: GithubRepositoriesRepository,
    ) {}

    private apiBase(): string {
        return this.env.get('GITHUB_API_BASE').replace(/\/+$/, '');
    }

    /** `ok` = valid name; `available` = nobody on GitHub owns that App slug (undefined when GitHub could not tell). */
    async checkName(name: string): Promise<{ ok: boolean; slug?: string; reason?: string; available?: boolean }> {
        const check = validateBotName(name);
        if (!check.ok) return { ok: false, reason: check.reason };
        try {
            const response = await this.fetchImpl(`${this.apiBase()}/apps/${encodeURIComponent(check.slug)}`, {
                headers: { accept: 'application/vnd.github+json', 'user-agent': 'agent-platform' },
            });
            if (response.status === 200) return { ok: true, slug: check.slug, available: false, reason: 'That name is already taken on GitHub' };
            if (response.status === 404) return { ok: true, slug: check.slug, available: true };
        } catch {
            // fall through: availability unknown
        }
        return { ok: true, slug: check.slug };
    }

    async get(): Promise<{ bot: BotIdentity | null; installUrl: string | null; installed: boolean }> {
        const app = await this.apps.findCurrent();
        if (!app) return { bot: null, installUrl: null, installed: false };
        const installations = await this.github.listInstallations();
        return {
            bot: botIdentity({ ...app, speaker: await this.speaker() }),
            installUrl: installUrl(this.env.get('GITHUB_WEB_URL'), app.slug),
            installed: installations.length > 0,
        };
    }

    /** Link (or clear) the real GitHub account that, when assigned an issue/PR, hands the work to the bot. */
    async setAssignee(githubId: number | null): Promise<BotIdentity> {
        const app = await this.apps.findCurrent();
        if (!app) throw new GitHubUnavailableError('No bot is registered yet');
        if (githubId === null) {
            return botIdentity({ ...((await this.apps.setAssignee(app.id, null)) ?? app), speaker: await this.speaker() });
        }
        // Verify with GitHub itself that this id is a real user account: never trust a login string.
        const response = await this.fetchImpl(`${this.apiBase()}/user/${githubId}`, {
            headers: { accept: 'application/vnd.github+json', 'user-agent': 'agent-platform' },
        });
        if (!response.ok) throw new BadRequestException('GitHub does not know that account');
        const user = (await response.json()) as { id?: number; login?: string; type?: string };
        if (user.id !== githubId || typeof user.login !== 'string') throw new BadRequestException('GitHub returned an unexpected account');
        if (user.type !== 'User') throw new BadRequestException('Only a regular user account can be assigned issues');
        return botIdentity({ ...((await this.apps.setAssignee(app.id, { login: user.login, githubId })) ?? app), speaker: await this.speaker() });
    }

    /**
     * Real people who can be picked (as a platform user or as the machine user): the installation owners
     * plus collaborators of the accessible repositories. Best effort: a repository GitHub refuses to
     * list is skipped, never fatal.
     */
    async people(): Promise<Person[]> {
        const found = new Map<number | string, Person>();
        const repositories = (await this.repositories.list()).slice(0, MAX_REPOS_FOR_PEOPLE);
        for (const repository of repositories) {
            try {
                const octokit = await this.github.installationClient(repository.installationId);
                const [owner, repo] = repository.fullName.split('/');
                const collaborators = await octokit.paginate(octokit.rest.repos.listCollaborators, { owner, repo, per_page: 100 });
                for (const user of collaborators) {
                    if (user.type !== 'User') continue;
                    found.set(user.id, { id: user.id, login: user.login, avatarUrl: user.avatar_url ?? null });
                }
            } catch {
                // no access to the collaborator list for this repository
            }
        }
        for (const installation of await this.github.listInstallations()) {
            // Owners are always people we know exist; ids come from the account lookup below.
            if (installation.accountType === 'User') {
                const person = await this.lookupUser(installation.accountLogin);
                if (person) found.set(person.id, person);
            } else if (installation.accountType === 'Organization') {
                // With the optional "members" permission, organization members are candidates too (machine user, reviewers).
                try {
                    const octokit = await this.github.installationClient(installation.installationId);
                    const members = await octokit.paginate(octokit.rest.orgs.listMembers, { org: installation.accountLogin, per_page: 100 });
                    for (const user of members) {
                        if (user.type && user.type !== 'User') continue;
                        found.set(user.id, { id: user.id, login: user.login, avatarUrl: user.avatar_url ?? null });
                    }
                } catch {
                    // No members:read permission, or the App cannot see the organization's people.
                }
            }
        }
        return [...found.values()].sort((a, b) => a.login.localeCompare(b.login));
    }

    private async lookupUser(login: string): Promise<Person | null> {
        try {
            const response = await this.fetchImpl(`${this.apiBase()}/users/${encodeURIComponent(login)}`, {
                headers: { accept: 'application/vnd.github+json', 'user-agent': 'agent-platform' },
            });
            if (!response.ok) return null;
            const user = (await response.json()) as { id?: number; login?: string; avatar_url?: string };
            return typeof user.id === 'number' && typeof user.login === 'string' ? { id: user.id, login: user.login, avatarUrl: user.avatar_url ?? null } : null;
        } catch {
            return null;
        }
    }

    /** Verify (against GitHub) that `githubId` really is `login` before it is allowed to sign in. */
    async verifyPerson(githubId: number): Promise<Person> {
        const response = await this.fetchImpl(`${this.apiBase()}/user/${githubId}`, {
            headers: { accept: 'application/vnd.github+json', 'user-agent': 'agent-platform' },
        });
        if (!response.ok) throw new BadRequestException('GitHub does not know that account');
        const user = (await response.json()) as { id?: number; login?: string; type?: string; avatar_url?: string };
        if (user.id !== githubId || typeof user.login !== 'string' || user.type !== 'User') {
            throw new BadRequestException('That is not a regular GitHub user account');
        }
        return { id: githubId, login: user.login, avatarUrl: user.avatar_url ?? null };
    }

    private async requireRepository(fullName: string) {
        const repository = await this.repositories.findByFullName(fullName);
        if (!repository) throw new NotFoundException(`${fullName} is not accessible to the bot (install it and sync first)`);
        return repository;
    }

    /** Open issues or pull requests of an accessible repository, for the "assign work" picker. */
    async workItems(repositoryFullName: string, kind: TargetType, limit = 50): Promise<WorkItem[]> {
        const repository = await this.requireRepository(repositoryFullName);
        const octokit = await this.github.installationClient(repository.installationId);
        const [owner, repo] = repositoryFullName.split('/');
        if (kind === 'pull_request') {
            const response = await octokit.rest.pulls.list({ owner, repo, state: 'open', sort: 'updated', direction: 'desc', per_page: limit });
            return response.data.map((pull) => ({
                number: pull.number,
                title: pull.title,
                url: pull.html_url,
                author: pull.user?.login ?? null,
                updatedAt: pull.updated_at,
                kind,
                labels: (pull.labels ?? []).map((label) => label.name),
                body: pull.body ?? '',
            }));
        }
        const response = await octokit.rest.issues.listForRepo({ owner, repo, state: 'open', sort: 'updated', direction: 'desc', per_page: limit });
        return response.data
            .filter((issue) => !issue.pull_request)
            .map((issue) => ({
                number: issue.number,
                title: issue.title,
                url: issue.html_url,
                author: issue.user?.login ?? null,
                updatedAt: issue.updated_at,
                kind,
                labels: (issue.labels ?? []).map((label) => (typeof label === 'string' ? label : (label.name ?? ''))).filter(Boolean),
                body: issue.body ?? '',
            }));
    }

    /** Create the bot's labels in a repository (idempotent; an existing label is left alone). */
    async ensureLabels(repositoryFullName: string): Promise<{ created: string[]; existing: string[] }> {
        const app = await this.apps.findCurrent();
        if (!app) return { created: [], existing: [] };
        const bot = botIdentity(app);
        const repository = await this.requireRepository(repositoryFullName);
        const octokit = await this.github.installationClient(repository.installationId);
        const [owner, repo] = repositoryFullName.split('/');
        const result = { created: [] as string[], existing: [] as string[] };
        for (const [name, style] of [[bot.triggerLabel, TRIGGER_LABEL], [bot.triageLabel, TRIAGE_LABEL]] as const) {
            try {
                await octokit.rest.issues.createLabel({ owner, repo, name, color: style.color, description: style.description });
                result.created.push(name);
            } catch (error) {
                if ((error as { status?: number }).status === 422) result.existing.push(name); // already exists
                else throw error;
            }
        }
        return result;
    }

    /** Labels that exist in a repository (for policy filters: a picker, never typed). */
    async listLabels(repositoryFullName: string): Promise<string[]> {
        const repository = await this.requireRepository(repositoryFullName);
        const octokit = await this.github.installationClient(repository.installationId);
        const [owner, repo] = repositoryFullName.split('/');
        const labels = await octokit.paginate(octokit.rest.issues.listLabelsForRepo, { owner, repo, per_page: 100 });
        return labels.map((label) => label.name).sort((a, b) => a.localeCompare(b));
    }

    async listBranches(repositoryFullName: string): Promise<string[]> {
        const repository = await this.requireRepository(repositoryFullName);
        const octokit = await this.github.installationClient(repository.installationId);
        const [owner, repo] = repositoryFullName.split('/');
        const branches = await octokit.paginate(octokit.rest.repos.listBranches, { owner, repo, per_page: 100 });
        return branches.map((branch) => branch.name);
    }

    /**
     * GitHub Projects (v2) of the accounts the bot is installed on. Needs the optional "Projects: read"
     * permission; without it GitHub refuses and this returns an empty list (never an error).
     */
    async listProjects(): Promise<ProjectRef[]> {
        const found = new Map<string, ProjectRef>();
        for (const installation of await this.github.listInstallations()) {
            try {
                const octokit = await this.github.installationClient(installation.installationId);
                const field = installation.accountType === 'Organization' ? 'organization' : 'user';
                const data = await octokit.graphql<{ owner: { projectsV2: { nodes: Array<{ id: string; title: string; url: string }> } } | null }>(
                    `query($login: String!) { owner: ${field}(login: $login) { projectsV2(first: 50) { nodes { id title url } } } }`,
                    { login: installation.accountLogin },
                );
                for (const node of data.owner?.projectsV2.nodes ?? []) {
                    if (node) found.set(node.id, { id: node.id, title: node.title, url: node.url, owner: installation.accountLogin });
                }
            } catch {
                // permission not granted / no projects: skip this account
            }
        }
        return [...found.values()].sort((a, b) => a.title.localeCompare(b.title));
    }

    /** Projects an issue or PR belongs to. Best effort: any failure means "none known". */
    async projectsOfItem(repositoryFullName: string, number: number, kind: TargetType): Promise<ProjectRef[]> {
        try {
            const repository = await this.requireRepository(repositoryFullName);
            const octokit = await this.github.installationClient(repository.installationId);
            const [owner, name] = repositoryFullName.split('/');
            const node = kind === 'pull_request' ? 'pullRequest' : 'issue';
            const data = await octokit.graphql<{ repository: { item: { projectItems: { nodes: Array<{ project: { id: string; title: string; url: string; owner: { login?: string } } } | null> } } | null } | null }>(
                `query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { item: ${node}(number: $number) { projectItems(first: 20) { nodes { project { id title url owner { ... on Organization { login } ... on User { login } } } } } } } }`,
                { owner, name, number },
            );
            return (data.repository?.item?.projectItems.nodes ?? [])
                .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry?.project))
                .map(({ project }) => ({ id: project.id, title: project.title, url: project.url, owner: project.owner.login ?? owner }));
        } catch {
            return [];
        }
    }
}
