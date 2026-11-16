import { PluginUserError } from '@agent-platform/plugin-sdk';

export interface LinearCredentials {
    apiKey: string;
    webhookSecret: string;
}

export class LinearError extends PluginUserError {
    constructor(message: string, status = 400) {
        super(message, status);
        if (status < 400 || status >= 500) this.name = 'LinearError';
    }
}

const ENDPOINT = 'https://api.linear.app/graphql';
const TIMEOUT_MS = 12_000;
const PAGE = 50;

export interface LinearIssue {
    id: string;
    identifier: string;
    title: string;
    description: string | null;
    url: string;
    updatedAt: string;
    createdAt: string;
    team?: { key: string; name: string } | null;
    state?: { name: string } | null;
    labels?: { nodes: Array<{ name: string }> } | null;
    assignee?: { id: string; name: string } | null;
    creator?: { id: string; name: string } | null;
}

export interface LinearViewer {
    id: string;
    name: string;
    displayName: string;
    email?: string;
    avatarUrl?: string | null;
}

/** The slice of Linear's GraphQL API the platform needs. */
export class LinearClient {
    constructor(
        private readonly apiKey: string,
        private readonly fetchImpl: typeof fetch,
    ) {}

    private async query<T>(document: string, variables: Record<string, unknown> = {}): Promise<T> {
        let response: Response;
        try {
            response = await this.fetchImpl(ENDPOINT, {
                method: 'POST',
                headers: { 'content-type': 'application/json', authorization: this.apiKey },
                body: JSON.stringify({ query: document, variables }),
                redirect: 'error',
                signal: AbortSignal.timeout(TIMEOUT_MS),
            });
        } catch {
            throw new LinearError('Could not reach Linear (check the network)', 0);
        }
        if (response.status === 401) throw new LinearError('Linear rejected the API key', 401);
        if (response.status === 403) throw new LinearError('The Linear API key is not allowed to do that', 403);
        if (response.status === 429) throw new LinearError('Linear is rate limiting requests; try again shortly', 429);
        if (!response.ok) throw new LinearError(`Linear answered ${response.status}`, response.status);
        const body = (await response.json()) as { data?: T; errors?: Array<{ message?: string }> };
        if (body.errors?.length) throw new LinearError(`Linear: ${body.errors[0]?.message ?? 'request failed'}`, 400);
        return body.data as T;
    }

    async viewer(): Promise<LinearViewer> {
        const data = await this.query<{ viewer: LinearViewer }>('query { viewer { id name displayName email avatarUrl } }');
        return data.viewer;
    }

    async teams(): Promise<Array<{ id: string; key: string; name: string }>> {
        const data = await this.query<{ teams: { nodes: Array<{ id: string; key: string; name: string }> } }>(
            `query { teams(first: ${PAGE}) { nodes { id key name } } }`,
        );
        return data.teams.nodes;
    }

    async users(): Promise<LinearViewer[]> {
        const data = await this.query<{ users: { nodes: LinearViewer[] } }>(`query { users(first: ${PAGE}) { nodes { id name displayName email avatarUrl } } }`);
        return data.users.nodes;
    }

    /** Projects the key can see, for the project picker. */
    async projects(limit = PAGE): Promise<Array<{ id: string; name: string; url: string; state?: string; progress?: number | null }>> {
        const data = await this.query<{ projects: { nodes: Array<{ id: string; name: string; url: string; state?: string; progress?: number | null }> } }>(
            `query($first: Int!) { projects(first: $first) { nodes { id name url state progress } } }`,
            { first: Math.min(limit, 100) },
        );
        return data.projects.nodes;
    }

    /** Cycles of one team, newest first. */
    async cycles(teamKey: string): Promise<Array<{ id: string; name?: string | null; number: number; startsAt: string; endsAt: string; completedAt?: string | null; progress?: number | null }>> {
        const data = await this.query<{ teams: { nodes: Array<{ cycles: { nodes: Array<{ id: string; name?: string | null; number: number; startsAt: string; endsAt: string; completedAt?: string | null; progress?: number | null }> } }> } }>(
            `query($team: String!) { teams(first: 1, filter: { key: { eq: $team } }) { nodes { cycles(first: 25) { nodes { id name number startsAt endsAt completedAt progress } } } } }`,
            { team: teamKey },
        );
        return data.teams.nodes[0]?.cycles.nodes ?? [];
    }

    /** Issues of a team, a cycle or a project (any combination), newest first. */
    async issues(teamKey?: string, limit = PAGE, filter: { cycleId?: string; projectId?: string } = {}): Promise<LinearIssue[]> {
        const conditions: string[] = [];
        const variables: Record<string, unknown> = { first: Math.min(limit, 100) };
        let definitions = '$first: Int!';
        if (teamKey) {
            definitions += ', $team: String!';
            conditions.push('team: { key: { eq: $team } }');
            variables.team = teamKey;
        }
        if (filter.cycleId) {
            definitions += ', $cycle: String!';
            conditions.push('cycle: { id: { eq: $cycle } }');
            variables.cycle = filter.cycleId;
        }
        if (filter.projectId) {
            definitions += ', $project: String!';
            conditions.push('project: { id: { eq: $project } }');
            variables.project = filter.projectId;
        }
        const data = await this.query<{ issues: { nodes: LinearIssue[] } }>(
            `query(${definitions}) {
                issues(first: $first${conditions.length ? `, filter: { ${conditions.join(', ')} }` : ''}, orderBy: updatedAt) {
                    nodes { id identifier title description url updatedAt createdAt team { key name } state { name } labels { nodes { name } } assignee { id name } creator { id name } }
                }
            }`,
            variables,
        );
        return data.issues.nodes;
    }

    async issue(identifier: string): Promise<LinearIssue | null> {
        const data = await this.query<{ issue: LinearIssue | null }>(
            `query($id: String!) { issue(id: $id) { id identifier title description url updatedAt createdAt team { key name } state { name } labels { nodes { name } } assignee { id name } creator { id name } } }`,
            { id: identifier },
        );
        return data.issue ?? null;
    }

    async createIssue(teamKey: string, title: string, description: string): Promise<LinearIssue> {
        const teams = await this.teams();
        const team = teams.find((entry) => entry.key.toLowerCase() === teamKey.toLowerCase());
        if (!team) throw new LinearError(`Linear team ${teamKey} was not found`, 404);
        const data = await this.query<{ issueCreate: { success: boolean; issue: LinearIssue | null } }>(
            `mutation($teamId: String!, $title: String!, $description: String) {
                issueCreate(input: { teamId: $teamId, title: $title, description: $description }) { success issue { id identifier title url team { key name } } }
            }`,
            { teamId: team.id, title, description },
        );
        if (!data.issueCreate.success || !data.issueCreate.issue) throw new LinearError('Linear refused to create the issue', 400);
        return data.issueCreate.issue;
    }

    async createComment(identifier: string, body: string): Promise<{ id: string; url: string | null }> {
        const issue = await this.issue(identifier);
        if (!issue) throw new LinearError(`Linear issue ${identifier} was not found`, 404);
        const data = await this.query<{ commentCreate: { success: boolean; comment: { id: string; url?: string | null } | null } }>(
            `mutation($issueId: String!, $body: String!) { commentCreate(input: { issueId: $issueId, body: $body }) { success comment { id url } } }`,
            { issueId: issue.id, body },
        );
        if (!data.commentCreate.success || !data.commentCreate.comment) throw new LinearError('Linear refused to add the comment', 400);
        return { id: data.commentCreate.comment.id, url: data.commentCreate.comment.url ?? null };
    }

    async comments(identifier: string): Promise<Array<{ id: string; body: string }>> {
        const data = await this.query<{ issue: { comments: { nodes: Array<{ id: string; body: string }> } } | null }>(
            `query($id: String!) { issue(id: $id) { comments(first: 100) { nodes { id body } } } }`,
            { id: identifier },
        );
        return data.issue?.comments.nodes ?? [];
    }

    async labels(): Promise<string[]> {
        const data = await this.query<{ issueLabels: { nodes: Array<{ name: string }> } }>(`query { issueLabels(first: 250) { nodes { name } } }`);
        return data.issueLabels.nodes.map((label) => label.name);
    }

    /** Bounded workspace-wide issue search; each hit carries its team key in the identifier (`ENG-12`). */
    async searchIssues(term: string, limit: number): Promise<Array<{ identifier: string; title: string; url: string; updatedAt: string; state?: { name?: string } | null }>> {
        const data = await this.query<{ searchIssues: { nodes: Array<{ identifier: string; title: string; url: string; updatedAt: string; state?: { name?: string } | null }> } }>(
            `query($term: String!, $first: Int!) { searchIssues(term: $term, first: $first) { nodes { identifier title url updatedAt state { name } } } }`,
            { term, first: Math.min(Math.max(1, limit), 20) },
        );
        return data.searchIssues.nodes;
    }
}
