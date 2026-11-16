import { PluginUserError } from '@agent-platform/plugin-sdk';

export interface GitlabCredentials {
    /** `https://gitlab.com` or a self-managed instance. */
    baseUrl: string;
    /** Personal, group or project access token of the bot account (scope `api`). */
    token: string;
    /** Authenticates the webhook deliveries (`X-Gitlab-Token`). */
    webhookSecret: string;
    /** Optional OAuth application, only to sign in to the dashboard with GitLab. */
    oauthClientId?: string;
    oauthClientSecret?: string;
}

/** A GitLab call that failed, with a message a person can act on. */
export class GitlabError extends PluginUserError {
    constructor(message: string, status: number) {
        super(message, status);
    }
}

const TIMEOUT_MS = 15_000;

/** https only (plain http just for a local test double). Returns the origin. */
export function normaliseBase(value: string): string {
    let url: URL;
    try {
        url = new URL(value.trim());
    } catch {
        throw new GitlabError('The GitLab address is not a valid URL (expected https://gitlab.com)', 400);
    }
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) throw new GitlabError('The GitLab address must start with https://', 400);
    return `${url.protocol}//${url.host}`;
}

export interface GitlabProject {
    id: number;
    path_with_namespace: string;
    visibility?: string;
    default_branch?: string | null;
    web_url: string;
}

export interface GitlabUser {
    id: number;
    username: string;
    name?: string;
    avatar_url?: string | null;
    state?: string;
}

export interface GitlabNote {
    id: number;
    body: string;
    system?: boolean;
}

export interface GitlabMergeRequest {
    iid: number;
    title: string;
    description?: string | null;
    state: string;
    draft?: boolean;
    work_in_progress?: boolean;
    updated_at: string;
    web_url: string;
    source_branch: string;
    target_branch: string;
    labels?: string[];
    author?: { username?: string } | null;
    sha?: string | null;
    merge_status?: string | null;
    diff_refs?: { base_sha?: string; head_sha?: string } | null;
    changes_count?: string | null;
    user_notes_count?: number;
    reviewers?: Array<{ username?: string }>;
    head_pipeline?: { status?: string } | null;
}

export interface GitlabCommit {
    id: string;
    title?: string;
    message?: string;
    author_name?: string;
    committed_date?: string;
    created_at?: string;
    web_url?: string;
}

export interface GitlabRelease {
    tag_name: string;
    name?: string | null;
    released_at?: string | null;
    created_at?: string;
    upcoming_release?: boolean;
    _links?: { self?: string };
}

export interface GitlabPipeline {
    id: number;
    status: string;
    ref?: string;
    sha?: string;
    created_at?: string;
    updated_at?: string;
    duration?: number | null;
    user?: { username?: string } | null;
    web_url?: string;
}

export interface GitlabJob {
    id?: number;
    name: string;
    stage?: string;
    status: string;
    allow_failure?: boolean;
    duration?: number | null;
    started_at?: string | null;
    finished_at?: string | null;
    web_url?: string;
    failure_reason?: string | null;
}

/** `issues` or `merge_requests`: GitLab numbers them separately, so every item call says which. */
export type ItemPath = 'issues' | 'merge_requests';

/** The slice of the GitLab REST API (v4) the platform needs. */
export class GitlabClient {
    constructor(
        private readonly credentials: GitlabCredentials,
        private readonly fetchImpl: typeof fetch,
    ) {}

    get base(): string {
        return this.credentials.baseUrl;
    }

    private async send(path: string, init: { method?: string; body?: unknown; form?: FormData; allow404?: boolean } = {}): Promise<Response | null> {
        let response: Response;
        try {
            response = await this.fetchImpl(`${this.credentials.baseUrl}/api/v4${path}`, {
                method: init.method ?? 'GET',
                headers: {
                    accept: 'application/json',
                    'private-token': this.credentials.token,
                    ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
                },
                ...(init.form ? { body: init.form } : init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
                // The token must never follow a redirect to another host.
                redirect: 'error',
                signal: AbortSignal.timeout(TIMEOUT_MS),
            });
        } catch {
            throw new GitlabError('Could not reach GitLab (check the address and the network)', 502);
        }
        if (init.allow404 && response.status === 404) return null;
        if (!response.ok) {
            if (response.status === 401) throw new GitlabError('GitLab rejected the access token', 400);
            if (response.status === 403) throw new GitlabError('The bot account is not allowed to do that on GitLab (check its role and the token scope)', 400);
            if (response.status === 404) throw new GitlabError('GitLab could not find that (wrong address, or the bot cannot see the project)', 404);
            if (response.status === 429) throw new GitlabError('GitLab is rate limiting requests; try again shortly', 429);
            throw new GitlabError(`GitLab answered ${response.status}`, 502);
        }
        return response;
    }

    private async request<T>(path: string, init: { method?: string; body?: unknown; form?: FormData; allow404?: boolean } = {}): Promise<T> {
        const response = await this.send(path, init);
        if (!response || response.status === 204) return null as T;
        return (await response.json()) as T;
    }

    /** Follows `x-next-page`; `max` bounds the total so a huge instance cannot stall a request. */
    private async paged<T>(path: string, max = 500): Promise<T[]> {
        const out: T[] = [];
        const join = path.includes('?') ? '&' : '?';
        for (let page = 1; out.length < max && page < 50; ) {
            const response = await this.send(`${path}${join}per_page=100&page=${page}`);
            out.push(...((await response!.json()) as T[]));
            const next = Number(response!.headers.get('x-next-page'));
            if (!next) break;
            page = next;
        }
        return out.slice(0, max);
    }

    static id(projectPath: string): string {
        return encodeURIComponent(projectPath);
    }

    user(): Promise<GitlabUser & { bot?: boolean }> {
        return this.request('/user');
    }

    userById(id: number | string): Promise<GitlabUser | null> {
        return this.request(`/users/${encodeURIComponent(String(id))}`, { allow404: true });
    }

    users(): Promise<GitlabUser[]> {
        return this.paged('/users?active=true&humans=true', 200);
    }

    /** Projects where the bot can push (Developer or above): the ones it can open merge requests on. */
    projects(): Promise<GitlabProject[]> {
        return this.paged('/projects?membership=true&min_access_level=30&archived=false&simple=true');
    }

    project(path: string): Promise<GitlabProject | null> {
        return this.request(`/projects/${GitlabClient.id(path)}`, { allow404: true });
    }

    /** Role of a user in a project, inheritance included (0 = none). */
    async accessLevel(projectPath: string, userId: number): Promise<number> {
        const member = await this.request<{ access_level?: number } | null>(`/projects/${GitlabClient.id(projectPath)}/members/all/${userId}`, { allow404: true });
        return member?.access_level ?? 0;
    }

    async branches(path: string): Promise<string[]> {
        return (await this.paged<{ name: string }>(`/projects/${GitlabClient.id(path)}/repository/branches`, 300)).map((branch) => branch.name);
    }

    labels(path: string): Promise<Array<{ name: string }>> {
        return this.paged(`/projects/${GitlabClient.id(path)}/labels`, 500);
    }

    createLabel(path: string, name: string, color: string): Promise<unknown> {
        return this.request(`/projects/${GitlabClient.id(path)}/labels`, { method: 'POST', body: { name, color } });
    }

    items(path: string, kind: ItemPath): Promise<Array<{ iid: number; title: string; description?: string | null; web_url: string; updated_at: string; labels: string[]; author?: { username: string } }>> {
        return this.paged(`/projects/${GitlabClient.id(path)}/${kind}?state=opened&order_by=updated_at`, 100);
    }

    item(path: string, kind: ItemPath, iid: number): Promise<{ iid: number; title: string; description?: string | null; state?: string; labels?: string[]; milestone?: { title?: string } | null; epic?: { iid?: number; title?: string } | null; web_url?: string; sha?: string; diff_refs?: { base_sha: string; start_sha: string; head_sha: string } } | null> {
        return this.request(`/projects/${GitlabClient.id(path)}/${kind}/${iid}`, { allow404: true });
    }

    /** Instance-wide issue search; each hit carries its project reference (`group/project#12`). */
    searchIssues(query: string, limit: number): Promise<Array<{ iid: number; title: string; web_url: string; state?: string; updated_at?: string; references?: { full?: string } }>> {
        return this.request(`/search?scope=issues&search=${encodeURIComponent(query)}&per_page=${Math.min(Math.max(1, limit), 20)}`);
    }

    createIssue(path: string, title: string, description: string, labels?: string[]): Promise<{ iid: number; web_url: string }> {
        return this.request(`/projects/${GitlabClient.id(path)}/issues`, { method: 'POST', body: { title, description, ...(labels?.length ? { labels: labels.join(',') } : {}) } });
    }

    openMergeRequestFrom(path: string, sourceBranch: string): Promise<Array<{ iid: number; web_url: string }>> {
        return this.request(`/projects/${GitlabClient.id(path)}/merge_requests?state=opened&source_branch=${encodeURIComponent(sourceBranch)}`);
    }

    createMergeRequest(path: string, body: { source_branch: string; target_branch: string; title: string; description: string; labels?: string }): Promise<{ iid: number; web_url: string }> {
        return this.request(`/projects/${GitlabClient.id(path)}/merge_requests`, { method: 'POST', body: { remove_source_branch: true, ...body } });
    }

    /** Unified diff of a merge request, assembled from its per-file diffs. */
    async mergeRequestDiffs(path: string, iid: number): Promise<Array<{ old_path: string; new_path: string; diff: string; new_file?: boolean; deleted_file?: boolean }>> {
        return await this.paged(`/projects/${GitlabClient.id(path)}/merge_requests/${iid}/diffs`, 300);
    }

    notes(path: string, kind: ItemPath, iid: number): Promise<GitlabNote[]> {
        return this.paged(`/projects/${GitlabClient.id(path)}/${kind}/${iid}/notes?sort=desc&order_by=created_at`, 300);
    }

    createNote(path: string, kind: ItemPath, iid: number, body: string): Promise<GitlabNote> {
        return this.request(`/projects/${GitlabClient.id(path)}/${kind}/${iid}/notes`, { method: 'POST', body: { body } });
    }

    approveMergeRequest(path: string, iid: number): Promise<unknown> {
        return this.request(`/projects/${GitlabClient.id(path)}/merge_requests/${iid}/approve`, { method: 'POST', body: {} });
    }

    unapproveMergeRequest(path: string, iid: number): Promise<unknown> {
        return this.request(`/projects/${GitlabClient.id(path)}/merge_requests/${iid}/unapprove`, { method: 'POST', body: {} });
    }

    mergeRequestApprovals(path: string, iid: number): Promise<{ approved_by?: Array<{ user?: { username?: string } }>; approvals_required?: number; approvals_left?: number } | null> {
        return this.request(`/projects/${GitlabClient.id(path)}/merge_requests/${iid}/approvals`, { allow404: true });
    }

    /** Approval rules of one merge request (available where the instance supports approval rules; 404 elsewhere). */
    mergeRequestApprovalState(path: string, iid: number): Promise<{
        approval_rules_overwritten?: boolean;
        rules?: Array<{
            id?: number;
            name?: string;
            approvals_required?: number;
            approved_by?: Array<{ username?: string }>;
            eligible_approvers?: Array<{ username?: string }>;
            users?: Array<{ username?: string }>;
            groups?: Array<{ name?: string }>;
        }>;
    } | null> {
        return this.request(`/projects/${GitlabClient.id(path)}/merge_requests/${iid}/approval_state`, { allow404: true });
    }

    updateNote(path: string, kind: ItemPath, iid: number, id: number, body: string): Promise<GitlabNote | null> {
        return this.request(`/projects/${GitlabClient.id(path)}/${kind}/${iid}/notes/${id}`, { method: 'PUT', body: { body }, allow404: true });
    }

    createDiscussion(path: string, iid: number, body: string, position: Record<string, unknown>): Promise<unknown> {
        return this.request(`/projects/${GitlabClient.id(path)}/merge_requests/${iid}/discussions`, { method: 'POST', body: { body, position } });
    }

    award(path: string, kind: ItemPath, iid: number, emoji: string, noteId?: number): Promise<unknown> {
        const target = noteId ? `${kind}/${iid}/notes/${noteId}` : `${kind}/${iid}`;
        return this.request(`/projects/${GitlabClient.id(path)}/${target}/award_emoji`, { method: 'POST', body: { name: emoji } });
    }

    setStatus(path: string, sha: string, body: { state: string; name: string; description: string; target_url?: string }): Promise<unknown> {
        return this.request(`/projects/${GitlabClient.id(path)}/statuses/${sha}`, { method: 'POST', body });
    }

    // ---------------------------------------------------------------------------------------------- insight (read-only, single page)
    private query(params: Record<string, string | number | undefined>): string {
        const parts = Object.entries(params).filter(([, value]) => value !== undefined && value !== '').map(([key, value]) => `${key}=${encodeURIComponent(String(value))}`);
        return parts.length ? `?${parts.join('&')}` : '';
    }

    listMergeRequests(path: string, params: { state: string; per_page: number; author_username?: string; search?: string }): Promise<GitlabMergeRequest[] | null> {
        return this.request(`/projects/${GitlabClient.id(path)}/merge_requests${this.query({ ...params, order_by: 'updated_at', sort: 'desc' })}`, { allow404: true });
    }

    mergeRequest(path: string, iid: number): Promise<GitlabMergeRequest | null> {
        return this.request(`/projects/${GitlabClient.id(path)}/merge_requests/${iid}`, { allow404: true });
    }

    listCommits(path: string, params: { ref_name?: string; since?: string; path?: string; per_page: number }): Promise<GitlabCommit[] | null> {
        return this.request(`/projects/${GitlabClient.id(path)}/repository/commits${this.query(params)}`, { allow404: true });
    }

    listReleases(path: string, perPage: number): Promise<GitlabRelease[] | null> {
        return this.request(`/projects/${GitlabClient.id(path)}/releases${this.query({ per_page: perPage, order_by: 'released_at', sort: 'desc' })}`, { allow404: true });
    }

    searchBranches(path: string, search: string | undefined, perPage: number): Promise<Array<{ name: string }> | null> {
        return this.request(`/projects/${GitlabClient.id(path)}/repository/branches${this.query({ search, per_page: perPage })}`, { allow404: true });
    }

    /** Recent pipelines of a project, newest first (whatever the ref). */
    recentPipelines(path: string, perPage = 10): Promise<GitlabPipeline[] | null> {
        return this.request(`/projects/${GitlabClient.id(path)}/pipelines${this.query({ per_page: perPage, order_by: 'id', sort: 'desc' })}`, { allow404: true });
    }

    /** Pipelines of a ref (or of a commit when `ref` is a full sha), newest first. */
    listPipelines(path: string, ref: string, perPage = 1): Promise<GitlabPipeline[] | null> {
        const key = /^[0-9a-f]{40}$/i.test(ref) ? 'sha' : 'ref';
        return this.request(`/projects/${GitlabClient.id(path)}/pipelines${this.query({ [key]: ref, per_page: perPage, order_by: 'id', sort: 'desc' })}`, { allow404: true });
    }

    pipelineJobs(path: string, pipelineId: number): Promise<GitlabJob[] | null> {
        return this.request(`/projects/${GitlabClient.id(path)}/pipelines/${pipelineId}/jobs?per_page=100`, { allow404: true });
    }

    /** Upload a file to the project's uploads; `url` is relative to the instance (`/uploads/<hash>/<name>`). */
    async uploadFile(path: string, file: { name: string; contentType: string; bytes: Uint8Array }): Promise<{ url: string; markdown?: string }> {
        const form = new FormData();
        form.append('file', new Blob([file.bytes], { type: file.contentType }), file.name);
        return (await this.request(`/projects/${GitlabClient.id(path)}/uploads`, { method: 'POST', form })) as { url: string; markdown?: string };
    }

    /** Read the bytes of a private upload or attachment. Only the GitLab host itself is contacted. */
    async download(url: string): Promise<{ bytes: Uint8Array; contentType: string }> {
        const target = new URL(url, `${this.credentials.baseUrl}/`);
        if (target.host !== new URL(this.credentials.baseUrl).host) throw new GitlabError('Refusing to download an attachment from another host', 400);
        let response: Response;
        try {
            response = await this.fetchImpl(target.toString(), { headers: { 'private-token': this.credentials.token }, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
        } catch {
            throw new GitlabError('Could not download that attachment from GitLab', 502);
        }
        if (!response.ok) throw new GitlabError(`GitLab answered ${response.status} for that attachment`, 502);
        return { bytes: new Uint8Array(await response.arrayBuffer()), contentType: response.headers.get('content-type')?.split(';')[0] ?? 'application/octet-stream' };
    }
}
