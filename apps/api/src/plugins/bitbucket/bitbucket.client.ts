import { PluginUserError } from '@agent-platform/plugin-sdk';

export interface BitbucketCredentials {
    /** Workspace slug the bot works in. */
    workspace: string;
    /** Atlassian account e-mail that owns the app password. */
    email: string;
    /** Bitbucket app password with repositories:read/write, pullrequests:write, issues:write. */
    apiToken: string;
    /** Authenticates inbound webhooks (sent in the URL, since Bitbucket Cloud does not sign). */
    webhookSecret: string;
}

export class BitbucketError extends PluginUserError {
    constructor(message: string, status = 400) {
        super(message, status);
        if (status < 400 || status >= 500) this.name = 'BitbucketError';
    }
}

const API = 'https://api.bitbucket.org/2.0';
const TIMEOUT_MS = 12_000;
const PAGE = 50;

export interface BitbucketRepo {
    full_name: string;
    is_private?: boolean;
    mainbranch?: { name?: string } | null;
}

export interface BitbucketPullRequest {
    id: number;
    title: string;
    state?: string;
    draft?: boolean;
    updated_on?: string;
    author?: { display_name?: string; uuid?: string; nickname?: string };
    links?: { html?: { href?: string } };
    source?: { branch?: { name?: string } };
    destination?: { branch?: { name?: string } };
}

export interface BitbucketPipeline {
    uuid: string;
    build_number: number;
    state?: { name?: string; result?: { name?: string } | null };
    target?: { ref_name?: string; commit?: { hash?: string } };
    created_on?: string;
    completed_on?: string | null;
    duration_in_seconds?: number | null;
}

export interface BitbucketPipelineStep {
    uuid: string;
    name?: string;
    state?: { name?: string; result?: { name?: string } | null };
    started_on?: string | null;
    completed_on?: string | null;
    duration_in_seconds?: number | null;
}

export interface BitbucketIssue {
    id: number;
    title: string;
    content?: { raw?: string };
    state?: string;
    updated_on?: string;
    reporter?: { display_name?: string };
    links?: { html?: { href?: string } };
}

interface Page<T> {
    values?: T[];
    next?: string;
}

/** The slice of Bitbucket Cloud's REST API 2.0 the platform needs, plus the team account it acts as. */
export class BitbucketClient {
    constructor(
        private readonly credentials: BitbucketCredentials,
        private readonly fetchImpl: typeof fetch,
    ) {}

    private authHeader(): string {
        return `Basic ${Buffer.from(`${this.credentials.email}:${this.credentials.apiToken}`).toString('base64')}`;
    }

    private async request<T>(path: string, init: { method?: string; body?: unknown; text?: boolean; allow404?: boolean } = {}): Promise<T> {
        let response: Response;
        try {
            response = await this.fetchImpl(path.startsWith('https://') ? path : `${API}${path}`, {
                method: init.method ?? 'GET',
                headers: {
                    accept: init.text ? 'text/plain' : 'application/json',
                    authorization: this.authHeader(),
                    ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
                },
                ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
                redirect: 'error',
                signal: AbortSignal.timeout(TIMEOUT_MS),
            });
        } catch {
            throw new BitbucketError('Could not reach Bitbucket (check the network)', 0);
        }
        if (init.allow404 && response.status === 404) return null as T;
        if (!response.ok) {
            if (response.status === 401) throw new BitbucketError('Bitbucket rejected the e-mail and app password', 401);
            if (response.status === 403) throw new BitbucketError('The app password lacks a permission Bitbucket needs for that', 403);
            if (response.status === 404) throw new BitbucketError('Bitbucket could not find that (wrong workspace, or the bot cannot see the repository)', 404);
            if (response.status === 429) throw new BitbucketError('Bitbucket is rate limiting requests; try again shortly', 429);
            throw new BitbucketError(`Bitbucket answered ${response.status}`, response.status);
        }
        return (init.text ? await response.text() : await response.json()) as T;
    }

    async user(): Promise<{ uuid: string; display_name: string; nickname?: string; links?: { avatar?: { href?: string } } }> {
        return await this.request('/user');
    }

    async repositories(): Promise<BitbucketRepo[]> {
        const out: BitbucketRepo[] = [];
        let path: string | undefined = `/repositories/${encodeURIComponent(this.credentials.workspace)}?pagelen=100&sort=-updated_on`;
        for (let page = 0; path && page < 10; page += 1) {
            const data: Page<BitbucketRepo> = await this.request(path);
            out.push(...(data.values ?? []));
            path = data.next;
        }
        return out;
    }

    async repository(fullName: string): Promise<BitbucketRepo | null> {
        return await this.request(`/repositories/${fullName}`, { allow404: true });
    }

    async branches(fullName: string): Promise<string[]> {
        const data = await this.request<Page<{ name: string }>>(`/repositories/${fullName}/refs/branches?pagelen=100`);
        return (data.values ?? []).map((branch) => branch.name);
    }

    async pullRequests(fullName: string, state: 'OPEN' | 'MERGED' | 'DECLINED' = 'OPEN'): Promise<BitbucketPullRequest[]> {
        const data = await this.request<Page<BitbucketPullRequest>>(`/repositories/${fullName}/pullrequests?state=${state}&pagelen=${PAGE}`);
        return data.values ?? [];
    }

    async pullRequest(fullName: string, id: number): Promise<BitbucketPullRequest | null> {
        return await this.request(`/repositories/${fullName}/pullrequests/${id}`, { allow404: true });
    }

    async pullRequestDiff(fullName: string, id: number): Promise<string> {
        return await this.request(`/repositories/${fullName}/pullrequests/${id}/diff`, { text: true });
    }

    async openPullRequestFrom(fullName: string, head: string): Promise<BitbucketPullRequest[]> {
        const query = encodeURIComponent(`source.branch.name="${head}" AND state="OPEN"`);
        const data = await this.request<Page<BitbucketPullRequest>>(`/repositories/${fullName}/pullrequests?q=${query}&pagelen=10`);
        return data.values ?? [];
    }

    async createPullRequest(fullName: string, input: { title: string; description: string; source: string; destination: string; draft: boolean }): Promise<BitbucketPullRequest> {
        return await this.request(`/repositories/${fullName}/pullrequests`, {
            method: 'POST',
            body: { title: input.title, description: input.description, source: { branch: { name: input.source } }, destination: { branch: { name: input.destination } }, draft: input.draft },
        });
    }

    async issues(fullName: string, state: 'open' | 'closed' | 'all' = 'open'): Promise<BitbucketIssue[]> {
        const data = await this.request<Page<BitbucketIssue>>(`/repositories/${fullName}/issues?state=${state}&pagelen=${PAGE}`);
        return data.values ?? [];
    }

    async issue(fullName: string, id: number): Promise<BitbucketIssue | null> {
        return await this.request(`/repositories/${fullName}/issues/${id}`, { allow404: true });
    }

    async createIssue(fullName: string, title: string, body: string): Promise<BitbucketIssue> {
        return await this.request(`/repositories/${fullName}/issues`, { method: 'POST', body: { title, content: { raw: body }, kind: 'task' } });
    }

    /** Recent pipeline runs of a repository, newest first. */
    async pipelines(fullName: string, limit = 10): Promise<BitbucketPipeline[]> {
        const data = await this.request<Page<BitbucketPipeline>>(`/repositories/${fullName}/pipelines/?sort=-created_on&pagelen=${Math.min(Math.max(1, limit), 50)}`);
        return data.values ?? [];
    }

    /** Steps of one pipeline run (build, test, deploy...). */
    async pipelineSteps(fullName: string, uuid: string): Promise<BitbucketPipelineStep[]> {
        const data = await this.request<Page<BitbucketPipelineStep>>(`/repositories/${fullName}/pipelines/${encodeURIComponent(uuid)}/steps/?pagelen=50`);
        return data.values ?? [];
    }

    async comments(fullName: string, kind: 'issues' | 'pullrequests', number: number): Promise<Array<{ id: number; content?: { raw?: string } }>> {
        const data = await this.request<Page<{ id: number; content?: { raw?: string } }>>(`/repositories/${fullName}/${kind}/${number}/comments?pagelen=100`);
        return data.values ?? [];
    }

    /** Create one comment, or edit the one whose body carries `marker`. Returns its id. */
    async upsertComment(fullName: string, kind: 'issues' | 'pullrequests', number: number, marker: string, body: string): Promise<number> {
        const existing = (await this.comments(fullName, kind, number)).find((comment) => comment.content?.raw?.includes(marker));
        if (existing) {
            await this.request(`/repositories/${fullName}/${kind}/${number}/comments/${existing.id}`, { method: 'PUT', body: { content: { raw: `${body}\n\n<!-- ${marker} -->` } } });
            return existing.id;
        }
        const created = await this.request<{ id: number }>(`/repositories/${fullName}/${kind}/${number}/comments`, { method: 'POST', body: { content: { raw: `${body}\n\n<!-- ${marker} -->` } } });
        return created.id;
    }

    async members(): Promise<Array<{ account_id?: string; uuid?: string; nickname?: string; display_name?: string; links?: { avatar?: { href?: string } } }>> {
        const data = await this.request<Page<{ user?: { account_id?: string; uuid?: string; nickname?: string; display_name?: string; links?: { avatar?: { href?: string } } } }>>(
            `/workspaces/${encodeURIComponent(this.credentials.workspace)}/members?pagelen=100`,
        );
        return (data.values ?? []).map((entry) => entry.user ?? {}).filter((user) => Boolean(user.account_id ?? user.uuid));
    }
}
