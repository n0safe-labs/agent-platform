import { PluginUserError } from '@agent-platform/plugin-sdk';
import type { AdfDoc } from './adf';

export interface JiraCredentials {
    /** `https://acme.atlassian.net` */
    siteUrl: string;
    /** The bot user's Atlassian account e-mail. */
    email: string;
    apiToken: string;
    /** Authenticates the webhook deliveries Jira sends us. */
    webhookSecret: string;
}

/** A Jira call that failed, with a message a person can act on. */
export class JiraError extends PluginUserError {
    constructor(message: string, status: number) {
        // 4xx are the operator's to fix (shown as is); anything else stays a server error.
        super(message, status);
        if (status < 400 || status >= 500) this.name = 'JiraError';
    }
}

const TIMEOUT_MS = 10_000;

/** Normalises the site address; Jira Cloud is https. Plain http is only accepted for a local test double. */
export function normaliseSite(value: string): string {
    let url: URL;
    try {
        url = new URL(value.trim());
    } catch {
        throw new JiraError('The site address is not a valid URL (expected https://your-company.atlassian.net)', 400);
    }
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) throw new JiraError('The site address must start with https://', 400);
    return `${url.protocol}//${url.host}`;
}

/** The slice of the Jira Cloud REST API (v3) the platform needs. */
export class JiraClient {
    constructor(
        private readonly credentials: JiraCredentials,
        private readonly fetchImpl: typeof fetch,
    ) {}

    get site(): string {
        return this.credentials.siteUrl;
    }

    private async request<T>(path: string, init: { method?: string; body?: unknown; allow404?: boolean } = {}): Promise<T> {
        const { email, apiToken } = this.credentials;
        let response: Response;
        try {
            response = await this.fetchImpl(`${this.credentials.siteUrl}${path}`, {
                method: init.method ?? 'GET',
                headers: {
                    accept: 'application/json',
                    authorization: `Basic ${Buffer.from(`${email}:${apiToken}`).toString('base64')}`,
                    ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
                },
                ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
                // Credentials must never follow a redirect to another host.
                redirect: 'error',
                signal: AbortSignal.timeout(TIMEOUT_MS),
            });
        } catch {
            throw new JiraError('Could not reach Jira (check the site address and the network)', 0);
        }
        if (init.allow404 && response.status === 404) return null as T;
        if (!response.ok) {
            if (response.status === 401) throw new JiraError('Jira rejected the e-mail and API token', 401);
            if (response.status === 403) throw new JiraError('The bot account is not allowed to do that in Jira (check its project permissions)', 403);
            if (response.status === 404) throw new JiraError('Jira could not find that (wrong site address, or the bot cannot see the project)', 404);
            if (response.status === 429) throw new JiraError('Jira is rate limiting requests; try again shortly', 429);
            throw new JiraError(`Jira answered ${response.status}`, response.status);
        }
        if (response.status === 204) return null as T;
        return (await response.json()) as T;
    }

    myself(): Promise<{ accountId: string; displayName: string; emailAddress?: string; active?: boolean; avatarUrls?: Record<string, string> }> {
        return this.request('/rest/api/3/myself');
    }

    /** Whether the bot holds each global permission (BROWSE_PROJECTS, ADD_COMMENTS, CREATE_ISSUES...). */
    async permissions(keys: string[]): Promise<Record<string, boolean>> {
        const data = await this.request<{ permissions?: Record<string, { havePermission?: boolean }> }>(`/rest/api/3/mypermissions?permissions=${keys.join(',')}`);
        return Object.fromEntries(keys.map((key) => [key, Boolean(data.permissions?.[key]?.havePermission)]));
    }

    async projects(): Promise<Array<{ id: string; key: string; name: string }>> {
        const out: Array<{ id: string; key: string; name: string }> = [];
        for (let startAt = 0; startAt < 1000; ) {
            const page = await this.request<{ values?: Array<{ id: string; key: string; name: string }>; isLast?: boolean }>(`/rest/api/3/project/search?maxResults=100&startAt=${startAt}`);
            const values = page.values ?? [];
            out.push(...values);
            if (page.isLast !== false || !values.length) break;
            startAt += values.length;
        }
        return out;
    }

    async search(jql: string, fields: string[], maxResults = 50): Promise<Array<{ key: string; fields: Record<string, any> }>> {
        const data = await this.request<{ issues?: Array<{ key: string; fields: Record<string, any> }> }>('/rest/api/3/search/jql', { method: 'POST', body: { jql, fields, maxResults } });
        return data.issues ?? [];
    }

    /** Boards of a project (Jira Software). Empty when the bot has no software access. */
    async boards(projectKey: string): Promise<Array<{ id: number; name: string }>> {
        const data = await this.request<{ values?: Array<{ id: number; name: string }> } | null>(`/rest/agile/1.0/board?projectKeyOrId=${encodeURIComponent(projectKey)}&maxResults=50`, { allow404: true });
        return (data?.values ?? []).map((board) => ({ id: board.id, name: board.name }));
    }

    /** Sprints an issue is in (Jira Software): the open one and the closed ones. Empty without Jira Software access. */
    async sprintsOf(key: string): Promise<string[]> {
        const data = await this.request<{ fields?: { sprint?: { name?: string } | null; closedSprints?: Array<{ name?: string }> } } | null>(`/rest/agile/1.0/issue/${encodeURIComponent(key)}?fields=sprint,closedSprints`, { allow404: true });
        return [data?.fields?.sprint?.name, ...(data?.fields?.closedSprints ?? []).map((sprint) => sprint.name)].filter((name): name is string => typeof name === 'string' && name.length > 0);
    }

    /** Sprints of a board (active, future and closed), for the board/sprint picker. */
    async boardSprints(boardId: number): Promise<Array<{ id: number; name: string; state?: string; startDate?: string | null; endDate?: string | null }>> {
        const data = await this.request<{ values?: Array<{ id: number; name: string; state?: string; startDate?: string | null; endDate?: string | null }> } | null>(
            `/rest/agile/1.0/board/${boardId}/sprint?maxResults=50&state=active,future,closed`,
            { allow404: true },
        );
        return data?.values ?? [];
    }

    /** Move a ticket into a sprint (Jira Software). */
    async moveIssueToSprint(sprintId: number, key: string): Promise<void> {
        await this.request(`/rest/agile/1.0/sprint/${sprintId}/issue`, { method: 'POST', body: { issues: [key] } });
    }

    /** Every board the bot can see (Jira Software), optionally for one project. */
    async allBoards(projectKey?: string): Promise<Array<{ id: number; name: string }>> {
        const data = await this.request<{ values?: Array<{ id: number; name: string }> } | null>(`/rest/agile/1.0/board?maxResults=50${projectKey ? `&projectKeyOrId=${encodeURIComponent(projectKey)}` : ''}`, { allow404: true });
        return (data?.values ?? []).map((board) => ({ id: board.id, name: board.name }));
    }

    /** Components of a project. */
    async components(projectKey: string): Promise<string[]> {
        const data = await this.request<Array<{ name?: string }> | null>(`/rest/api/3/project/${encodeURIComponent(projectKey)}/components`, { allow404: true });
        return (data ?? []).map((component) => component.name).filter((name): name is string => Boolean(name));
    }

    /** The issue types the bot can see, by name. */
    async allIssueTypeNames(): Promise<string[]> {
        const data = await this.request<Array<{ name?: string }> | null>('/rest/api/3/issuetype', { allow404: true });
        return [...new Set((data ?? []).map((type) => type.name).filter((name): name is string => Boolean(name)))];
    }

    getIssue(key: string, fields: string[]): Promise<{ key: string; fields: Record<string, any> } | null> {
        return this.request(`/rest/api/3/issue/${encodeURIComponent(key)}?fields=${fields.join(',')}`, { allow404: true });
    }

    /** The statuses the ticket's workflow allows right now. */
    async transitions(key: string): Promise<Array<{ id: string; name: string; to?: { name?: string } }>> {
        const data = await this.request<{ transitions?: Array<{ id: string; name: string; to?: { name?: string } }> }>(
            `/rest/api/3/issue/${encodeURIComponent(key)}/transitions?expand=transitions.fields`,
        );
        return data.transitions ?? [];
    }

    async transition(key: string, id: string): Promise<void> {
        await this.request(`/rest/api/3/issue/${encodeURIComponent(key)}/transitions`, { method: 'POST', body: { transition: { id } } });
    }

    async comments(key: string): Promise<Array<{ id: string; body: unknown }>> {
        const out: Array<{ id: string; body: unknown }> = [];
        for (let startAt = 0; startAt < 1000; ) {
            const page = await this.request<{ comments?: Array<{ id: string; body: unknown }>; total?: number }>(`/rest/api/3/issue/${encodeURIComponent(key)}/comment?startAt=${startAt}&maxResults=100&orderBy=-created`);
            const comments = page.comments ?? [];
            out.push(...comments);
            startAt += comments.length;
            if (!comments.length || startAt >= (page.total ?? 0)) break;
        }
        return out;
    }

    async addComment(key: string, body: AdfDoc): Promise<string> {
        const created = await this.request<{ id: string }>(`/rest/api/3/issue/${encodeURIComponent(key)}/comment`, { method: 'POST', body: { body } });
        return created.id;
    }

    async updateComment(key: string, id: string, body: AdfDoc): Promise<void> {
        await this.request(`/rest/api/3/issue/${encodeURIComponent(key)}/comment/${encodeURIComponent(id)}`, { method: 'PUT', body: { body } });
    }

    async issueTypes(projectKey: string): Promise<Array<{ id: string; name: string; subtask?: boolean }>> {
        const project = await this.request<{ issueTypes?: Array<{ id: string; name: string; subtask?: boolean }> }>(`/rest/api/3/project/${encodeURIComponent(projectKey)}`);
        return project.issueTypes ?? [];
    }

    async createIssue(projectKey: string, issueTypeId: string, summary: string, description: AdfDoc, extra: { priority?: string; labels?: string[] } = {}): Promise<{ id: string; key: string }> {
        return await this.request('/rest/api/3/issue', {
            method: 'POST',
            body: {
                fields: {
                    project: { key: projectKey },
                    issuetype: { id: issueTypeId },
                    summary,
                    description,
                    ...(extra.priority ? { priority: { name: extra.priority } } : {}),
                    ...(extra.labels?.length ? { labels: extra.labels } : {}),
                },
            },
        });
    }

    async labels(): Promise<string[]> {
        const data = await this.request<{ values?: string[] }>('/rest/api/3/label?maxResults=1000');
        return data.values ?? [];
    }

    async users(): Promise<Array<{ accountId: string; displayName: string; accountType?: string; active?: boolean; avatarUrls?: Record<string, string> }>> {
        return await this.request('/rest/api/3/users/search?maxResults=200');
    }

    /** Files attached to a ticket; `content` is the authenticated download address. */
    async attachments(key: string): Promise<Array<{ id: string; filename: string; mimeType?: string; size?: number; content: string }>> {
        const issue = await this.request<{ fields?: { attachment?: Array<{ id: string; filename: string; mimeType?: string; size?: number; content: string }> } } | null>(
            `/rest/api/3/issue/${encodeURIComponent(key)}?fields=attachment`,
            { allow404: true },
        );
        return issue?.fields?.attachment ?? [];
    }

    /** The web links people added to a ticket (Confluence pages, specs...). */
    async remoteLinks(key: string): Promise<Array<{ id?: number; globalId?: string; object?: { url?: string; title?: string } }>> {
        return (await this.request<Array<{ id?: number; globalId?: string; object?: { url?: string; title?: string } }> | null>(`/rest/api/3/issue/${encodeURIComponent(key)}/remotelink`, { allow404: true })) ?? [];
    }

    async addRemoteLink(key: string, link: { url: string; title: string }): Promise<void> {
        await this.request(`/rest/api/3/issue/${encodeURIComponent(key)}/remotelink`, { method: 'POST', body: { object: { url: link.url, title: link.title } } });
    }

    /** Attach a file (multipart). Jira needs `X-Atlassian-Token: no-check` on this endpoint. */
    async uploadAttachment(key: string, file: { name: string; contentType: string; bytes: Uint8Array }): Promise<{ id: string; filename: string; content?: string } | null> {
        const form = new FormData();
        form.append('file', new Blob([file.bytes], { type: file.contentType }), file.name);
        let response: Response;
        try {
            response = await this.fetchImpl(`${this.credentials.siteUrl}/rest/api/3/issue/${encodeURIComponent(key)}/attachments`, {
                method: 'POST',
                headers: { accept: 'application/json', 'X-Atlassian-Token': 'no-check', authorization: this.authHeader() },
                body: form,
                redirect: 'error',
                signal: AbortSignal.timeout(TIMEOUT_MS),
            });
        } catch {
            throw new JiraError('Could not reach Jira to upload the attachment', 0);
        }
        if (!response.ok) throw new JiraError(`Jira answered ${response.status} for the attachment upload`, response.status);
        const created = (await response.json().catch(() => [])) as Array<{ id: string; filename: string; content?: string }>;
        return created[0] ?? null;
    }

    /** Read an attachment's bytes through the bot's token. */
    async download(url: string): Promise<{ bytes: Uint8Array; contentType: string }> {
        // The address Jira returns is on the site itself (media API); never follow one to another host.
        if (new URL(url).host !== new URL(this.credentials.siteUrl).host) throw new JiraError('Refusing to download an attachment from another host', 400);
        let response: Response;
        try {
            response = await this.fetchImpl(url, { headers: { authorization: this.authHeader() }, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
        } catch {
            throw new JiraError('Could not download that attachment from Jira', 0);
        }
        if (!response.ok) throw new JiraError(`Jira answered ${response.status} for that attachment`, response.status);
        return { bytes: new Uint8Array(await response.arrayBuffer()), contentType: response.headers.get('content-type')?.split(';')[0] ?? 'application/octet-stream' };
    }

    private authHeader(): string {
        return `Basic ${Buffer.from(`${this.credentials.email}:${this.credentials.apiToken}`).toString('base64')}`;
    }
}

/** The ticket type new follow-up items get: "Task" when the project has it, else the first non-subtask type. */
export function pickIssueType(types: Array<{ id: string; name: string; subtask?: boolean }>): { id: string; name: string } | null {
    const usable = types.filter((type) => !type.subtask);
    return usable.find((type) => type.name.toLowerCase() === 'task') ?? usable[0] ?? null;
}
