import { Injectable, Optional } from '@nestjs/common';
import type { CodeInsight, ScopeHint } from '@agent-platform/plugin-sdk';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { sanitizeError } from '@/core/agent-runtime/utils/redaction';
import type { ChecksReport, CommitSummary, Insights, PullRequestDetail, PullRequestSummary, ReleaseSummary, RepositoryRef } from './insights.types';

const CALL_TIMEOUT_MS = 10_000;
const LIST_TTL_MS = 20_000;
const HOST_TTL_MS = 5 * 60_000;
const PROBE_TIMEOUT_MS = 5_000;
const MAX_CACHE = 200;

/** A problem an operator can read as is. */
export class InsightError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'InsightError';
    }
}

interface Host {
    pluginId: string;
    insight: CodeInsight | null;
    repository: string;
    hint?: ScopeHint;
}

/** What the controller shows when a call throws: the cause in plain words, never a credential. */
export function describeInsightError(error: unknown): string {
    if (error instanceof InsightError) return error.message;
    const status = (error as { status?: number } | null)?.status;
    const text = sanitizeError(error).split('\n')[0].slice(0, 300);
    if (status === 401 || status === 403) return `The code host refused the request (${text}). Check that the bot may read this repository.`;
    if (status === 404) return 'The code host does not know this repository, or the bot cannot see it.';
    return text || 'The code host could not be reached.';
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new InsightError(message)), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Repository insight for the dashboard and the assistant. Finds the code host plugin that owns a repository, asks its
 * `CodeGateway.insight`, bounds every call (10 s) and remembers successful lists for 20 s. Hosts without insight answer
 * empty; `explain` says why.
 */
@Injectable()
export class InsightsService implements Insights {
    private readonly lists = new Map<string, { at: number; value: unknown }>();
    private readonly hosts = new Map<string, { at: number; pluginId: string }>();

    constructor(
        private readonly registry: PluginRegistry,
        // Tests pass a clock; Nest must not try to inject it (a function-typed parameter has no provider).
        @Optional() private readonly now: () => number = Date.now,
    ) {}

    // ------------------------------------------------------------------------------------------------ host resolution
    /** Splits an optional `codePlugin:` prefix from the repository. */
    private parse(ref: RepositoryRef): { repository: string; codePlugin?: string } {
        const match = /^([a-z0-9][a-z0-9_-]{0,59}):(?!\/\/)(.+)$/i.exec(ref.repository.trim());
        if (match && this.registry.get(match[1])) return { repository: match[2], codePlugin: ref.codePlugin ?? match[1] };
        return { repository: ref.repository.trim(), codePlugin: ref.codePlugin || undefined };
    }

    /** Whether an enabled code host knows the repository: it can hand out read access, or lists it among its repositories. */
    private async knows(entry: { plugin: { codeHost?: { gateway: { access: (repo: string, mode: 'read' | 'write') => Promise<unknown> }; listRepositories: (ctx: never) => Promise<Array<{ fullName: string }>> } }; ctx: unknown }, repository: string): Promise<boolean> {
        const facet = entry.plugin.codeHost;
        if (!facet) return false;
        try {
            await withTimeout(facet.gateway.access(repository, 'read'), PROBE_TIMEOUT_MS, 'probe timed out');
            return true;
        } catch {
            try {
                const repositories = await withTimeout(facet.listRepositories(entry.ctx as never), PROBE_TIMEOUT_MS, 'probe timed out');
                return repositories.some((candidate) => candidate.fullName.toLowerCase() === repository.toLowerCase());
            } catch {
                return false;
            }
        }
    }

    private async resolve(ref: RepositoryRef): Promise<Host> {
        const { repository, codePlugin } = this.parse(ref);
        let pluginId = codePlugin;
        if (!pluginId) {
            const cached = this.hosts.get(repository);
            if (cached && this.now() - cached.at < HOST_TTL_MS) pluginId = cached.pluginId;
        }
        if (!pluginId) {
            for (const entry of await this.registry.enabledWith('code-host')) {
                if (await this.knows(entry as never, repository)) {
                    pluginId = entry.plugin.manifest.id;
                    this.hosts.set(repository, { at: this.now(), pluginId });
                    break;
                }
            }
            if (!pluginId) throw new InsightError(`No enabled code host knows the repository ${repository}. Check its name and that the bot has access to it.`);
        }
        let host;
        try {
            host = await this.registry.codeHost(pluginId);
        } catch (error) {
            throw new InsightError(error instanceof Error ? error.message : `The code host ${pluginId} is not available`);
        }
        return { pluginId, repository, insight: host.facet.gateway.insight ?? null };
    }

    /** Why a call answered nothing: the host is missing or cannot look into repositories; null when there is no such problem. */
    async explain(ref: RepositoryRef): Promise<string | null> {
        try {
            const host = await this.resolve(ref);
            return host.insight ? null : `The code host "${host.pluginId}" cannot list pull requests, commits, releases or checks yet.`;
        } catch (error) {
            return describeInsightError(error);
        }
    }

    // ------------------------------------------------------------------------------------------------------- calls
    private async call<T>(ref: RepositoryRef, empty: T, run: (insight: CodeInsight, repository: string) => Promise<T>, cache?: { name: string; input: object }): Promise<T> {
        const host = await this.resolve(ref);
        if (!host.insight) return empty;
        const key = cache ? `${host.pluginId}|${host.repository}|${cache.name}|${JSON.stringify(cache.input)}` : null;
        if (key) {
            const hit = this.lists.get(key);
            if (hit && this.now() - hit.at < LIST_TTL_MS) return hit.value as T;
        }
        const value = await withTimeout(run(host.insight, host.repository), CALL_TIMEOUT_MS, `The code host "${host.pluginId}" did not answer within ${CALL_TIMEOUT_MS / 1000} seconds.`);
        if (key) {
            if (this.lists.size >= MAX_CACHE) this.lists.delete(this.lists.keys().next().value as string);
            this.lists.set(key, { at: this.now(), value });
        }
        return value;
    }

    private static input(input: RepositoryRef): object {
        const { codePlugin: _plugin, repository: _repository, ...rest } = input;
        return rest;
    }

    listPullRequests(input: RepositoryRef & { state?: 'open' | 'closed' | 'all'; limit?: number; author?: string; query?: string }): Promise<PullRequestSummary[]> {
        return this.call(input, [] as PullRequestSummary[], (insight, repository) => insight.listPullRequests({ ...input, repository }), { name: 'prs', input: InsightsService.input(input) });
    }

    getPullRequest(input: RepositoryRef & { number: number }): Promise<PullRequestDetail | null> {
        return this.call<PullRequestDetail | null>(input, null, (insight, repository) => insight.getPullRequest({ repository, number: input.number }));
    }

    listCommits(input: RepositoryRef & { ref?: string; limit?: number; since?: string; path?: string }): Promise<CommitSummary[]> {
        return this.call(input, [] as CommitSummary[], (insight, repository) => insight.listCommits({ ...input, repository }), { name: 'commits', input: InsightsService.input(input) });
    }

    listReleases(input: RepositoryRef & { limit?: number }): Promise<ReleaseSummary[]> {
        return this.call(input, [] as ReleaseSummary[], (insight, repository) => insight.listReleases({ ...input, repository }), { name: 'releases', input: InsightsService.input(input) });
    }

    listBranches(input: RepositoryRef & { query?: string; limit?: number }): Promise<string[]> {
        return this.call(input, [] as string[], (insight, repository) => insight.listBranches({ ...input, repository }), { name: 'branches', input: InsightsService.input(input) });
    }

    checksFor(input: RepositoryRef & { ref: string }): Promise<ChecksReport | null> {
        return this.call<ChecksReport | null>(input, null, (insight, repository) => insight.checksFor({ repository, ref: input.ref }));
    }
}
