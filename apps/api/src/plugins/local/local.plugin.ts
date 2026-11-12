import { Injectable, type OnModuleInit } from '@nestjs/common';
import { appendFile, mkdir, readFile, readdir, writeFile } from 'fs/promises';
import { existsSync } from 'fs';
import { join, resolve, sep } from 'path';
import {
    SDK_VERSION,
    parseManifest,
    type BotIdentity,
    type CodeHostFacet,
    type PlatformPlugin,
    type PullRequestRef,
    type RepoAccess,
    type RepositoryGateway,
    type WorkSourceFacet,
} from '@agent-platform/plugin-sdk';
import { EnvService } from '@/config/env/env.module';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';

const NAME = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/**
 * Development / E2E code host: bare repositories under one root directory (`AGENT_LOCAL_GIT_ROOT`).
 * No credentials exist, so nothing can leak; pull requests, comments and issues are written to
 * `<root>/.agent-platform/` instead of an external service. Repository names are validated and confined to the
 * root, so a job can never reach other paths. Doubles as the smallest possible `PlatformPlugin` example.
 */
@Injectable()
export class LocalGateway implements RepositoryGateway {
    constructor(private readonly env: EnvService) {}

    private root(): string {
        const root = this.env.get('AGENT_LOCAL_GIT_ROOT');
        if (!root) throw new Error('AGENT_LOCAL_GIT_ROOT is required for the local code host');
        return resolve(root);
    }

    private repoPath(repositoryFullName: string): string {
        if (!NAME.test(repositoryFullName) || repositoryFullName.includes('..')) throw new Error(`Invalid repository name "${repositoryFullName}"`);
        const path = resolve(this.root(), `${repositoryFullName}.git`);
        if (!path.startsWith(this.root() + sep)) throw new Error('Repository path escapes the local git root');
        if (!existsSync(path)) throw new Error(`Local repository ${repositoryFullName} not found under the local git root`);
        return path;
    }

    private stateDir(): string {
        return join(this.root(), '.agent-platform');
    }

    formatRef(scope: string, number: number): string {
        return `${scope}#${number}`;
    }

    /** Every `owner/name.git` under the root. */
    async repositories(): Promise<string[]> {
        const root = this.root();
        const out: string[] = [];
        for (const owner of await readdir(root, { withFileTypes: true }).catch(() => [])) {
            if (!owner.isDirectory() || owner.name.startsWith('.')) continue;
            for (const repo of await readdir(join(root, owner.name), { withFileTypes: true }).catch(() => [])) {
                if (repo.isDirectory() && repo.name.endsWith('.git')) out.push(`${owner.name}/${repo.name.slice(0, -4)}`);
            }
        }
        return out.sort();
    }

    async access(repositoryFullName: string): Promise<RepoAccess> {
        const path = this.repoPath(repositoryFullName);
        // git honours `safe.directory` only from global/system config, so use a private config file.
        await mkdir(this.stateDir(), { recursive: true });
        const gitconfig = join(this.stateDir(), 'gitconfig');
        await writeFile(gitconfig, `[safe]\n\tdirectory = ${path}\n`);
        return { cloneUrl: `file://${path}`, gitEnv: { GIT_CONFIG_GLOBAL: gitconfig }, secrets: [], defaultBranch: 'main' };
    }

    private async prs(): Promise<Array<{ repo: string; head: string; number: number; url: string }>> {
        try {
            return JSON.parse(await readFile(join(this.stateDir(), 'pull-requests.json'), 'utf8'));
        } catch {
            return [];
        }
    }

    async findOpenPullRequest(repositoryFullName: string, head: string): Promise<PullRequestRef | null> {
        const found = (await this.prs()).find((pr) => pr.repo === repositoryFullName && pr.head === head);
        return found ? { number: found.number, url: found.url } : null;
    }

    async createPullRequest(repositoryFullName: string, input: { title: string; head: string; base: string; body: string; draft: boolean }): Promise<PullRequestRef> {
        await mkdir(this.stateDir(), { recursive: true });
        const all = await this.prs();
        const number = all.filter((pr) => pr.repo === repositoryFullName).length + 1;
        const url = `local://${repositoryFullName}/pull/${number}`;
        all.push({ repo: repositoryFullName, head: input.head, number, url });
        await writeFile(join(this.stateDir(), 'pull-requests.json'), JSON.stringify(all, null, 2));
        await appendFile(join(this.stateDir(), 'pull-requests.log'), `${JSON.stringify({ repo: repositoryFullName, number, ...input })}\n`);
        return { number, url };
    }

    async upsertComment(repositoryFullName: string, issueNumber: number, marker: string, body: string): Promise<number | null> {
        await mkdir(this.stateDir(), { recursive: true });
        const file = join(this.stateDir(), 'comments.json');
        let all: Record<string, string> = {};
        try {
            all = JSON.parse(await readFile(file, 'utf8'));
        } catch {
            // first comment
        }
        all[`${repositoryFullName}#${issueNumber}#${marker}`] = body;
        await writeFile(file, JSON.stringify(all, null, 2));
        return Object.keys(all).length;
    }

    async react(): Promise<void> {
        // nothing to react on locally
    }

    async createIssue(repositoryFullName: string, input: { title: string; body: string }): Promise<{ number: number; url: string }> {
        await mkdir(this.stateDir(), { recursive: true });
        const file = join(this.stateDir(), 'issues.json');
        let all: Array<{ repo: string; number: number; title: string; body: string }> = [];
        try {
            all = JSON.parse(await readFile(file, 'utf8'));
        } catch {
            // first issue
        }
        const number = 1000 + all.filter((issue) => issue.repo === repositoryFullName).length + 1;
        all.push({ repo: repositoryFullName, number, ...input });
        await writeFile(file, JSON.stringify(all, null, 2));
        return { number, url: `local://${repositoryFullName}/issues/${number}` };
    }

    async getIssue(): Promise<{ title: string; body: string } | null> {
        return null;
    }
}

const LOCAL_BOT: BotIdentity = {
    name: 'local',
    slug: 'local-bot',
    handle: '@local-bot',
    mentionHandles: ['@local-bot'],
    triggerLabel: 'local-bot',
    triageLabel: 'local-bot-review',
    botLogin: 'local-bot[bot]',
    avatarUrl: '',
    ownerLogin: null,
    assignee: null,
    speaksAs: 'app',
    speakerLogin: 'local-bot[bot]',
};

@Injectable()
export class LocalPlatformPlugin implements PlatformPlugin, OnModuleInit {
    readonly manifest = parseManifest({
        id: 'local',
        kind: 'platform',
        provides: ['work-source', 'code-host'],
        name: 'Local git (development)',
        description: 'Bare repositories on disk. For development and end-to-end tests: no network, no credentials.',
        version: '2.0.0',
        sdk: SDK_VERSION,
        config: [],
    });

    readonly workSource: WorkSourceFacet;
    readonly codeHost: CodeHostFacet;

    constructor(
        private readonly registry: PluginRegistry,
        private readonly gateway: LocalGateway,
    ) {
        this.workSource = {
            gateway: this.gateway,
            handleWebhook: async () => [],
            listScopes: async () => (await this.gateway.repositories()).map((name) => ({ id: name, label: name, kind: 'repository' as const })),
            listPeople: async () => [],
            listWorkItems: async () => [],
            listLabels: async () => [],
        };
        this.codeHost = {
            gateway: this.gateway,
            listRepositories: async () => (await this.gateway.repositories()).map((fullName) => ({ fullName, private: true, defaultBranch: 'main' })),
            listBranches: async () => ['main'],
        };
    }

    onModuleInit(): void {
        this.registry.register(this, 'builtin');
    }

    async getBot() {
        return LOCAL_BOT;
    }
    async status() {
        return { configured: true, bot: LOCAL_BOT, installUrl: null, installed: true, appUrl: null, installations: [], repositories: [] };
    }
    async checkBotName() {
        return { ok: false, reason: 'The local platform has a fixed bot' };
    }
    async setAssignee(): Promise<BotIdentity> {
        return LOCAL_BOT;
    }
    async handleHttp() {
        return { type: 'json' as const, status: 404, body: { message: 'Not found' } };
    }
    async sync() {
        return { installations: 0, repositories: 0 };
    }
}
