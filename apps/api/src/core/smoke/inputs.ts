import type { SmokeProcedure } from './walk';

type Json = Record<string, unknown>;
/** Bodies of earlier calls, by procedure name. */
export type SmokeBodies = Record<string, unknown>;

export interface SampleRule {
    /** Procedures whose response the sample is built from (called first, even when not selected). */
    from: string[];
    /** The input, or `undefined` when the earlier responses hold nothing to build it from (an empty list). */
    build: (bodies: SmokeBodies) => Json | undefined;
}

const first = (value: unknown, key: string): Json | undefined => {
    const list = (value as Json | undefined)?.[key];
    return Array.isArray(list) && list.length > 0 ? (list[0] as Json) : undefined;
};
const str = (value: unknown): string | undefined => (typeof value === 'string' && value.length > 0 ? value : undefined);
const all = <T extends Json>(input: { [K in keyof T]: T[K] | undefined }): T | undefined =>
    Object.values(input).every((v) => v !== undefined) ? (input as T) : undefined;

const firstJobId = (b: SmokeBodies) => {
    const id = str(first(b['agentJobs.list'], 'jobs')?.id);
    return id ? { jobId: id } : undefined;
};
const firstRepository = (b: SmokeBodies) => str(first(b['codeHost.repositories'], 'repositories')?.fullName);
const firstConversation = (b: SmokeBodies) => {
    const id = str(first(b['assistant.conversations'], 'conversations')?.id);
    return id ? { conversationId: id } : undefined;
};

/**
 * Well-known sample inputs for procedures whose input has required fields, by procedure name. Each one reuses the response
 * of an earlier call (the "follow-up" pattern: list, then get the first item).
 */
export const SAMPLES: Record<string, SampleRule> = {
    'agentJobs.get': { from: ['agentJobs.list'], build: firstJobId },
    'agentJobs.children': { from: ['agentJobs.list'], build: firstJobId },
    'agentJobs.events': { from: ['agentJobs.list'], build: firstJobId },
    'agentJobs.checkpoints': { from: ['agentJobs.list'], build: firstJobId },
    'projects.jobAccessRequests': { from: ['agentJobs.list'], build: firstJobId },
    'agentJobs.similar': {
        from: ['agentJobs.list'],
        build: (b) => {
            const job = first(b['agentJobs.list'], 'jobs');
            return all({ repositoryFullName: str(job?.repositoryFullName), title: str(job?.title) ?? 'smoke test' });
        },
    },
    'agentJobs.assignItems': {
        from: ['agentJobs.assignOptions'],
        build: (b) => {
            const repo = first(b['agentJobs.assignOptions'], 'repositories');
            const kinds = repo?.kinds;
            return all({ repositoryFullName: str(repo?.repositoryFullName), kind: Array.isArray(kinds) ? str(kinds[0]) : undefined });
        },
    },
    'codeHost.workItems': {
        from: ['agentJobs.assignOptions'],
        build: (b) => {
            const repo = first(b['agentJobs.assignOptions'], 'repositories');
            const kinds = repo?.kinds;
            return all({ repositoryFullName: str(repo?.repositoryFullName), kind: Array.isArray(kinds) ? str(kinds[0]) : undefined });
        },
    },
    'codeHost.botCheckName': { from: [], build: () => ({ name: 'smoke-test-bot' }) },
    'codeHost.labels': { from: ['codeHost.repositories'], build: (b) => all({ repositoryFullName: firstRepository(b) }) },
    'codeHost.operations': { from: ['codeHost.repositories'], build: (b) => all({ platform: 'github', repositoryFullName: firstRepository(b) }) },
    'codeHost.releases': { from: ['codeHost.repositories'], build: (b) => all({ platform: 'github', repositoryFullName: firstRepository(b), limit: 5 }) },
    'codeHost.deployments': { from: ['codeHost.repositories'], build: (b) => all({ platform: 'github', repositoryFullName: firstRepository(b), limit: 5 }) },
    'codeHost.search': { from: [], build: () => ({ query: 'smoke', limit: 5 }) },
    'codeHost.permissionWizard': { from: [], build: () => ({}) },
    'codeHost.workflows': { from: ['codeHost.repositories'], build: (b) => all({ platform: 'github', repositoryFullName: firstRepository(b) }) },
    'codeHost.issueTemplates': { from: ['codeHost.repositories'], build: (b) => all({ platform: 'github', repositoryFullName: firstRepository(b) }) },
    'codeHost.branchProtection': { from: ['codeHost.repositories'], build: (b) => all({ platform: 'github', repositoryFullName: firstRepository(b) }) },
    'codeHost.pullRequestAutoMerge': {
        from: ['codeHost.repositories', 'codeHost.pullRequestReviews'],
        build: (b) => {
            const review = first(b['codeHost.pullRequestReviews'], 'reviews');
            return all({ platform: 'github', repositoryFullName: firstRepository(b), number: typeof review?.number === 'number' ? review.number : undefined });
        },
    },
    'codeHost.pullRequestApprovalRules': {
        from: ['codeHost.repositories', 'codeHost.pullRequestReviews'],
        build: (b) => {
            const review = first(b['codeHost.pullRequestReviews'], 'reviews');
            return all({ repositoryFullName: firstRepository(b), number: typeof review?.number === 'number' ? review.number : undefined });
        },
    },
    'codeHost.health': { from: [], build: () => ({}) },
    'codeHost.transitions': {
        from: ['codeHost.scopes'],
        build: (b) => {
            const scope = first(b['codeHost.scopes'], 'scopes');
            return all({ platform: str(scope?.platform), repositoryFullName: str(scope?.id), number: 1 });
        },
    },
    'codeHost.mirrorStatus': {
        from: ['codeHost.scopes'],
        build: (b) => {
            const scope = first(b['codeHost.scopes'], 'scopes');
            return all({ platform: str(scope?.platform), repositoryFullName: str(scope?.id), number: 1 });
        },
    },
    'codeHost.runJobs': {
        from: ['codeHost.operations'],
        build: (b) => {
            const operations = b['codeHost.operations'] as Json | undefined;
            const run = first(operations, 'actions');
            return all({ platform: 'github', repositoryFullName: str(operations?.repository), runId: typeof run?.id === 'number' ? run.id : undefined });
        },
    },
    'codeHost.runLogs': {
        from: ['codeHost.operations'],
        build: (b) => {
            const operations = b['codeHost.operations'] as Json | undefined;
            const actions = Array.isArray(operations?.actions) ? (operations.actions as Json[]) : [];
            const run = actions.find((entry) => entry.conclusion === 'failure' || entry.conclusion === 'timed_out') ?? actions[0];
            return all({ platform: 'github', repositoryFullName: str(operations?.repository), runId: typeof run?.id === 'number' ? run.id : undefined, maxChars: 4000 });
        },
    },
    'codeHost.checkAnnotations': {
        from: ['codeHost.checks'],
        build: (b) => {
            const check = first(b['codeHost.checks'], 'checks');
            return all({ platform: 'github', repositoryFullName: str(first(b['codeHost.repositories'], 'repositories')?.fullName), checkRunId: typeof check?.id === 'number' ? check.id : undefined });
        },
    },
    'codeHost.relationshipGraph': {
        from: ['codeHost.repositories', 'codeHost.triageWorkItems'],
        build: (b) => {
            const item = first(b['codeHost.triageWorkItems'], 'items');
            return all({ platform: 'github', repositoryFullName: firstRepository(b), number: typeof item?.number === 'number' ? item.number : undefined });
        },
    },
    'codeHost.discussions': { from: ['codeHost.repositories'], build: (b) => all({ platform: 'github', repositoryFullName: firstRepository(b) }) },
    'codeHost.discussionCategories': { from: ['codeHost.repositories'], build: (b) => all({ platform: 'github', repositoryFullName: firstRepository(b) }) },
    'codeHost.assignableUsers': { from: ['codeHost.repositories'], build: (b) => all({ platform: 'github', repositoryFullName: firstRepository(b) }) },
    'codeHost.milestones': { from: ['codeHost.repositories'], build: (b) => all({ platform: 'github', repositoryFullName: firstRepository(b) }) },
    'codeHost.triageWorkItems': { from: ['codeHost.repositories'], build: (b) => all({ platform: 'github', repositoryFullName: firstRepository(b) }) },
    'codeHost.triageSuggestions': { from: ['codeHost.repositories'], build: (b) => all({ platform: 'github', repositoryFullName: firstRepository(b) }) },
    'codeHost.projectFields': { from: ['codeHost.repositories'], build: (b) => all({ platform: 'github', repositoryFullName: firstRepository(b) }) },
    'codeHost.reviewThreads': {
        from: ['codeHost.repositories', 'codeHost.pullRequestReviews'],
        build: (b) => {
            const review = first(b['codeHost.pullRequestReviews'], 'reviews');
            return all({ platform: 'github', repositoryFullName: firstRepository(b), number: typeof review?.number === 'number' ? review.number : undefined });
        },
    },
    'codeHost.codeOwners': { from: ['codeHost.repositories'], build: (b) => all({ platform: 'github', repositoryFullName: firstRepository(b) }) },
    'codeHost.mergeQueue': { from: ['codeHost.repositories'], build: (b) => all({ platform: 'github', repositoryFullName: firstRepository(b) }) },
    'codeHost.reviewSla': { from: ['codeHost.repositories'], build: (b) => all({ platform: 'github', repositoryFullName: firstRepository(b) }) },
    'codeHost.lifecycle': {
        from: ['codeHost.repositories'],
        build: (b) => {
            const repositoryFullName = firstRepository(b);
            return repositoryFullName ? { platform: 'github', repositoryFullName, limit: 10 } : undefined;
        },
    },
    'codeHost.discussionTriage': { from: ['codeHost.repositories'], build: (b) => all({ platform: 'github', repositoryFullName: firstRepository(b) }) },
    'skills.get': { from: ['skills.list'], build: (b) => { const skill = first(b['skills.list'], 'skills'); return skill ? all({ scope: str(skill.scope) ?? 'global', key: str(skill.key) }) : undefined; } },
    'skills.versions': { from: ['skills.list'], build: (b) => { const skill = first(b['skills.list'], 'skills'); return skill ? all({ scope: str(skill.scope) ?? 'global', key: str(skill.key) }) : undefined; } },
    'skills.exportMarkdown': { from: ['skills.list'], build: (b) => { const skill = first(b['skills.list'], 'skills'); return skill ? all({ scope: str(skill.scope) ?? 'global', key: str(skill.key) }) : undefined; } },
    'skills.bindings': { from: [], build: () => ({ projectScope: 'smoke:project' }) },
    'skills.resolve': { from: [], build: () => ({ projectScope: 'smoke:project' }) },
    'skills.autocomplete': { from: [], build: () => ({ projectScope: 'smoke:project', query: 'release' }) },
    'assistant.agents': { from: ['assistant.conversations'], build: (b) => { const row = first(b['assistant.conversations'], 'conversations'); return row ? all({ conversationId: str(row.id) }) : undefined; } },
    'assistant.agentTranscript': { from: ['assistant.conversations'], build: (b) => { const row = first(b['assistant.conversations'], 'conversations'); return row ? all({ conversationId: str(row.id), agentId: '00000000-0000-0000-0000-000000000000' }) : undefined; } },
    'promptPreview.forJob': { from: ['agentJobs.list'], build: firstJobId },
    'promptPreview.sections': { from: [], build: () => ({ scope: 'github:smoke/project' }) },
    'runbooks.get': { from: ['runbooks.list'], build: (b) => { const row = first(b['runbooks.list'], 'runbooks'); return row ? all({ scope: str(row.scope), key: str(row.key) }) : undefined; } },
    'automations.get': { from: ['automations.list'], build: (b) => { const row = first(b['automations.list'], 'automations'); return row ? all({ id: str(row.id) }) : undefined; } },
    'knowledge.freshness': { from: [], build: () => ({ project: 'github:smoke/project' }) },
    'actions.health': { from: [], build: () => ({ project: 'github:smoke/project' }) },
    'insights.search': { from: [], build: () => ({ query: 'smoke' }) },
    'evals.validateSuite': { from: ['evals.listSuites'], build: (b) => { const suite = first(b['evals.listSuites'], 'suites'); return suite ? all({ scope: str(suite.scope), key: str(suite.key) }) : undefined; } },
    'evals.getSuite': { from: ['evals.listSuites'], build: (b) => { const suite = first(b['evals.listSuites'], 'suites'); return suite ? all({ scope: str(suite.scope), key: str(suite.key) }) : undefined; } },
    'evals.getCase': { from: ['evals.listCases'], build: (b) => { const row = first(b['evals.listCases'], 'cases'); return row ? all({ scope: str(row.scope), key: str(row.key) }) : undefined; } },
    'evals.getExperiment': { from: ['evals.listExperiments'], build: (b) => { const row = first(b['evals.listExperiments'], 'experiments'); return row ? all({ scope: str(row.scope), key: str(row.key) }) : undefined; } },
    'evals.experimentReport': { from: ['evals.listExperiments'], build: (b) => { const row = first(b['evals.listExperiments'], 'experiments'); return row ? all({ scope: str(row.scope), experimentKey: str(row.key) }) : undefined; } },
    'knowledge.notesOverview': { from: ['knowledge.overview'], build: (b) => { const source = (b['knowledge.overview'] as { sources?: Array<{ scope?: string }> } | undefined)?.sources?.find((entry) => entry.scope && entry.scope !== 'global'); const scope = str(source?.scope); return scope ? { scope } : undefined; } },
    'knowledge.notesPage': { from: ['knowledge.notesOverview'], build: (b) => { const page = first(b['knowledge.notesOverview'], 'pages'); const scope = str((b['knowledge.notesOverview'] as { source?: { scope?: string } } | undefined)?.source?.scope); return page && scope ? all({ scope, id: str(page.id) }) : undefined; } },
    'evals.getRun': { from: ['evals.listRuns'], build: (b) => { const run = first(b['evals.listRuns'], 'runs'); return run ? all({ scope: str(run.scope), key: str(run.key) }) : undefined; } },
    'evals.compare': { from: ['evals.listRuns'], build: (b) => { const run = first(b['evals.listRuns'], 'runs'); return run ? all({ scope: str(run.scope), runKey: str(run.key) }) : undefined; } },
    'codeHost.branches': { from: ['codeHost.repositories'], build: (b) => all({ repositoryFullName: firstRepository(b) }) },
    'insights.pullRequests': { from: ['codeHost.repositories'], build: (b) => all({ repository: firstRepository(b) }) },
    'insights.commits': { from: ['codeHost.repositories'], build: (b) => all({ repository: firstRepository(b) }) },
    'insights.releases': { from: ['codeHost.repositories'], build: (b) => all({ repository: firstRepository(b) }) },
    'insights.branches': { from: ['codeHost.repositories'], build: (b) => all({ repository: firstRepository(b) }) },
    'insights.checks': {
        from: ['codeHost.repositories'],
        build: (b) => all({ repository: firstRepository(b), ref: str(first(b['codeHost.repositories'], 'repositories')?.defaultBranch) ?? 'main' }),
    },
    'plugins.models': {
        from: ['plugins.providers'],
        build: (b) => all({ pluginId: str(first(b['plugins.providers'], 'providers')?.id) }),
    },
    'plugins.fieldOptions': {
        from: ['plugins.list'],
        build: (b) => {
            const plugins = (b['plugins.list'] as Json | undefined)?.plugins;
            if (!Array.isArray(plugins)) return undefined;
            for (const plugin of plugins as Json[]) {
                const fields = Array.isArray(plugin.fields) ? (plugin.fields as Json[]) : [];
                const dynamic = fields.find((f) => Object.values(f).some((v) => (v as Json | null)?.from === 'dynamic'));
                if (dynamic && str(plugin.id) && str(dynamic.key)) return { pluginId: plugin.id, key: dynamic.key };
            }
            return undefined;
        },
    },
    'links.reachable': {
        from: ['codeHost.platforms', 'codeHost.scopes'],
        build: (b) =>
            all({
                sourcePlugin: str(first(b['codeHost.platforms'], 'platforms')?.id),
                sourceScope: str(first(b['codeHost.scopes'], 'scopes')?.id),
            }),
    },
    'scopes.values': {
        from: ['scopes.dimensions'],
        build: (b) => {
            const platform = first(b['scopes.dimensions'], 'platforms');
            const dims = platform?.dimensions;
            return all({ platform: str(platform?.id), dimension: Array.isArray(dims) ? str((dims[0] as Json | undefined)?.id) : undefined });
        },
    },
    'knowledge.docs': {
        from: ['knowledge.overview'],
        build: (b) => all({ sourceId: str(first(b['knowledge.overview'], 'sources')?.id) }),
    },
    'assistant.messages': { from: ['assistant.conversations'], build: firstConversation },
    'assistant.exportMarkdown': { from: ['assistant.conversations'], build: firstConversation },
    'assistant.search': { from: [], build: () => ({ query: 'smoke' }) },
    'assistant.exportShare': { from: ['assistant.conversations'], build: firstConversation },
    'documents.get': {
        from: ['documents.list'],
        build: (b) => {
            const document = first(b['documents.list'], 'documents');
            return document ? all({ kind: str(document.kind), scope: str(document.scope), key: str(document.key) }) : undefined;
        },
    },
    'documents.versions': {
        from: ['documents.list'],
        build: (b) => {
            const document = first(b['documents.list'], 'documents');
            return document ? all({ kind: str(document.kind), scope: str(document.scope), key: str(document.key) }) : undefined;
        },
    },
    'workflowRuns.events': { from: ['workflowRuns.list'], build: (b) => { const run = first(b['workflowRuns.list'], 'runs'); return run ? all({ runScope: str(run.runScope), runId: str(run.id) }) : undefined; } },
    'workflows.validate': { from: ['documents.list'], build: (b) => { const document = first(b['documents.list'], 'documents'); return document ? all({ scope: str(document.scope), key: str(document.key) }) : undefined; } },
    'workflowRuns.get': {
        from: ['workflowRuns.list'],
        build: (b) => {
            const run = first(b['workflowRuns.list'], 'runs');
            return run ? all({ runScope: str(run.runScope), runId: str(run.id) }) : undefined;
        },
    },
    'costs.job': { from: ['agentJobs.list'], build: firstJobId },
    'playbooks.get': {
        from: ['playbooks.list'],
        build: (b) => {
            const id = str(first(b['playbooks.list'], 'playbooks')?.id);
            return id ? { id } : undefined;
        },
    },
    'schedules.runs': {
        from: ['schedules.list'],
        build: (b) => {
            const id = str(first(b['schedules.list'], 'schedules')?.id);
            return id ? { scheduleId: id } : undefined;
        },
    },
};

export type DerivedInput =
    | { kind: 'input'; input: Json }
    | { kind: 'needs-input'; required: string[]; reason: string };

/** The names of the top-level keys a schema complained about when given `{}`. */
export function requiredKeys(procedure: SmokeProcedure): string[] {
    const parsed = procedure.inputSchema?.safeParse({});
    if (!parsed || parsed.success) return [];
    const keys = new Set<string>();
    for (const issue of parsed.error.issues) if (issue.path.length > 0) keys.add(String(issue.path[0]));
    return [...keys];
}

/** Dependencies a procedure's sample needs before it can be built (empty when `{}` is valid). */
export function dependenciesOf(procedure: SmokeProcedure, samples: Record<string, SampleRule>): string[] {
    if (isEmptyInputValid(procedure)) return [];
    return samples[procedure.name]?.from ?? [];
}

function isEmptyInputValid(procedure: SmokeProcedure): boolean {
    return !procedure.inputSchema || procedure.inputSchema.safeParse({}).success;
}

/**
 * Input for one procedure: `{}` when the schema accepts it (defaults fill in), else the well-known sample built from earlier
 * responses (and validated against the schema), else "needs input" listing the required keys.
 */
export function deriveInput(procedure: SmokeProcedure, bodies: SmokeBodies, samples: Record<string, SampleRule>): DerivedInput {
    if (isEmptyInputValid(procedure)) return { kind: 'input', input: {} };
    const required = requiredKeys(procedure);
    const rule = samples[procedure.name];
    if (!rule) return { kind: 'needs-input', required, reason: `needs input (required: ${required.join(', ') || 'unknown'})` };
    const missing = rule.from.filter((dep) => bodies[dep] === undefined);
    if (missing.length > 0) {
        return { kind: 'needs-input', required, reason: `needs input (required: ${required.join(', ')}); no usable response from ${missing.join(', ')}` };
    }
    const sample = rule.build(bodies);
    if (!sample) {
        return { kind: 'needs-input', required, reason: `needs input (required: ${required.join(', ')}); ${rule.from.join(', ')} returned nothing to build it from` };
    }
    const parsed = procedure.inputSchema?.safeParse(sample);
    if (parsed && !parsed.success) {
        return { kind: 'needs-input', required, reason: `needs input (required: ${required.join(', ')}); the sample input was rejected by the schema` };
    }
    return { kind: 'input', input: sample };
}

const escapeSegment = (segment: string): string => segment.replace(/[\\[\]]/g, (c) => `\\${c}`);

/**
 * Bracket notation, exactly as oRPC's OpenAPILink encodes GET inputs (the web client): `a=1&b[c]=2&d[0]=x`.
 * `undefined` is dropped, `null` becomes an empty value, Dates become ISO strings.
 */
export function encodeBracketQuery(input: unknown): Array<[string, string]> {
    const out: Array<[string, string]> = [];
    const visit = (value: unknown, segments: string[]): void => {
        if (value === undefined) return;
        if (Array.isArray(value)) return value.forEach((item, i) => visit(item, [...segments, String(i)]));
        if (value instanceof Date) return push(segments, Number.isNaN(value.getTime()) ? '' : value.toISOString());
        if (value !== null && typeof value === 'object') {
            for (const key of Object.keys(value)) visit((value as Json)[key], [...segments, key]);
            return;
        }
        push(segments, value === null ? '' : String(value));
    };
    const push = (segments: string[], text: string): void => {
        if (segments.length === 0) return;
        const [head, ...rest] = segments.map(escapeSegment);
        out.push([rest.reduce((acc, s) => `${acc}[${s}]`, head), text]);
    };
    visit(input, []);
    return out;
}

/** `{name}` path parameters (none today): filled from the input and removed from the query, like the web client does. */
export function buildUrl(baseUrl: string, procedure: Pick<SmokeProcedure, 'path'>, input: Json): string {
    let path = procedure.path;
    const rest: Json = { ...input };
    for (const match of path.match(/\/\{\+?[^}]+\}/g) ?? []) {
        const name = /\{\+?([^}]+)\}/.exec(match)![1]!;
        path = path.replace(match, `/${encodeURIComponent(String(rest[name] ?? ''))}`);
        delete rest[name];
    }
    const url = new URL(baseUrl);
    url.pathname = `${url.pathname.replace(/\/$/, '')}${path}`;
    for (const [key, value] of encodeBracketQuery(rest)) url.searchParams.append(key, value);
    return url.toString();
}
