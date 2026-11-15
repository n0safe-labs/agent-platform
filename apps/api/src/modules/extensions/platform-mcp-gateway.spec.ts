import { describe, expect, it, vi } from 'vitest';
import { ApprovalPolicy } from '../tool-gateway/approval';
import { AuditLedger } from '../tool-gateway/audit';
import { ToolResultCache } from '../tool-gateway/cache';
import { CapabilityBroker } from '../tool-gateway/capability';
import { ToolCatalog } from '../tool-gateway/catalog';
import { ToolGateway, type ToolCallOutcome } from '../tool-gateway/gateway';
import { ToolRateLimiter, type RateLimitRule } from '../tool-gateway/rate-limit';
import type { ToolDefinition } from '../tool-gateway/types';
import {
    CACHEABLE_READS,
    callPlatformTool,
    isPlatformTool,
    platformCatalog,
    PLATFORM_RATE_LIMITS,
    toolResultOf,
    type PlatformCall,
} from './platform-mcp-gateway';
import type { ToolResult } from './platform-mcp-tools';
import { PLATFORM_TOOLS } from './platform-mcp-toolbox';

const NOW = 1_000_000;
const job = { id: 'job-1', role: 'issue_solver', sourcePlugin: 'github', sourceScope: 'acme/app', repositoryFullName: 'acme/app', issueNumber: 7, targetType: 'issue' };

interface SetupOptions {
    rules?: readonly RateLimitRule[];
    approval?: ApprovalPolicy;
    catalog?: ToolCatalog;
    cache?: ToolResultCache;
}

function setup(options: SetupOptions = {}) {
    let now = NOW;
    const clock = () => now;
    const catalog = options.catalog ?? platformCatalog();
    const audit = new AuditLedger({ clock });
    const cache = options.cache ?? new ToolResultCache({ clock, ttlMs: 10_000 });
    const gateway = new ToolGateway({
        catalog,
        approval: options.approval ?? new ApprovalPolicy([], { defaultDecision: 'allow' }),
        rateLimiter: new ToolRateLimiter(options.rules ?? PLATFORM_RATE_LIMITS, { clock }),
        capabilities: new CapabilityBroker('platform-gateway-test-secret', { clock }),
        audit,
        cache,
        clock,
        requireToken: false,
    });
    return { gateway, catalog, audit, cache, advance: (ms: number) => (now += ms) };
}

const call = (over: Partial<PlatformCall> = {}): PlatformCall => ({
    job,
    projectId: 'github:acme/app',
    role: 'issue_solver',
    tool: 'tickets_search',
    args: { query: 'flaky test' },
    ...over,
});

const ok = (content: string): ToolResult => ({ content, isError: false });

describe('platform catalog', () => {
    it('has an entry for every platform tool, with write and cache metadata', () => {
        const catalog = platformCatalog();
        const ids = catalog.list().map((tool) => tool.id);
        expect(ids).toEqual([...PLATFORM_TOOLS.map((tool) => tool.name), 'knowledge_search', 'knowledge_read'].sort());
        for (const spec of PLATFORM_TOOLS) {
            expect(catalog.get(spec.name)).toMatchObject({ access: spec.write ? 'write' : 'read', deterministic: CACHEABLE_READS.has(spec.name) });
        }
        expect(catalog.get('tickets_search')?.deterministic).toBe(true);
        expect(catalog.get('knowledge_read')?.deterministic).toBe(true);
        expect(catalog.get('ticket_create')?.deterministic).toBe(false);
    });

    it('validates roles: read-only roles never write, investigators may still write project notes', () => {
        const catalog = platformCatalog();
        expect(catalog.validateCall('ticket_create', 'investigator', { title: 't', body: 'b' })).toMatchObject({ ok: false, code: 'role-not-allowed' });
        expect(catalog.validateCall('knowledge_write', 'investigator', { body: 'b', mode: 'create' })).toMatchObject({ ok: true });
        expect(catalog.validateCall('knowledge_write', 'code_reviewer', { body: 'b', mode: 'create' })).toMatchObject({ ok: false });
        expect(catalog.validateCall('knowledge_search', 'qa_tester', { query: 'q' })).toMatchObject({ ok: true });
    });

    it('rate limits every write tool and knows which names are platform tools', () => {
        const limited = new Set(PLATFORM_RATE_LIMITS.map((rule) => rule.id));
        for (const spec of PLATFORM_TOOLS.filter((tool) => tool.write)) expect(limited.has(spec.name)).toBe(true);
        expect(limited.has('memory_save')).toBe(true);
        expect(limited.has('environment_note')).toBe(true);
        expect(limited.has('tickets_search')).toBe(false);
        expect(PLATFORM_RATE_LIMITS.every((rule) => rule.scope === 'tool')).toBe(true);
        expect(isPlatformTool('knowledge_search')).toBe(true);
        expect(isPlatformTool('acme__deploy')).toBe(false);
    });
});

describe('callPlatformTool', () => {
    it('runs the call through the gateway and reports one bounded, redacted audit notice', async () => {
        const { gateway, audit } = setup();
        const sink = vi.fn();
        const execute = vi.fn(async () => ok('ticket A: ghp_abcdefghijklmnopqrstuvwxyz0123'));

        const result = await callPlatformTool({ gateway, audit, sink }, call(), execute);

        expect(result).toEqual({ content: 'ticket A: ghp_abcdefghijklmnopqrstuvwxyz0123', isError: false });
        expect(execute).toHaveBeenCalledTimes(1);
        expect(audit.list()).toHaveLength(1);

        const notice = sink.mock.calls[0][0];
        expect(notice).toMatchObject({ seq: 1, tool: 'tickets_search', outcome: 'success', ledger: 'allowed' });
        expect(notice.preview).toBeTruthy();
        expect(notice.preview.length).toBeLessThanOrEqual(600);
        expect(notice.preview).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz0123');
    });

    it('serves repeat deterministic reads from the cache and marks the text', async () => {
        const { gateway, audit } = setup();
        const execute = vi.fn(async () => ok('results'));
        const deps = { gateway, audit };

        const first = await callPlatformTool(deps, call({ tool: 'knowledge_search', args: { query: 'deploy' } }), execute);
        const second = await callPlatformTool(deps, call({ tool: 'knowledge_search', args: { query: 'deploy' } }), execute);

        expect(first).toEqual({ content: 'results', isError: false });
        expect(second.content.startsWith('(cached)')).toBe(true);
        expect(second.content).toContain('results');
        expect(execute).toHaveBeenCalledTimes(1);
    });

    it('does not cache writes', async () => {
        const { gateway, audit } = setup();
        const execute = vi.fn(async () => ok('saved'));
        const deps = { gateway, audit };
        const write = call({ tool: 'memory_save', args: { title: 't', body: 'b' } });

        await callPlatformTool(deps, write, execute);
        await callPlatformTool(deps, write, execute);

        expect(execute).toHaveBeenCalledTimes(2);
    });

    it('consults the cache with the job scope, for deterministic reads only', async () => {
        const cache = {
            get: vi.fn(() => ({ hit: false as const })),
            set: vi.fn(),
        } as unknown as ToolResultCache;
        const { gateway, audit } = setup({ cache });
        const execute = vi.fn(async () => ok('x'));
        const deps = { gateway, audit };

        await callPlatformTool(deps, call(), execute);
        await callPlatformTool(deps, call({ tool: 'memory_save', args: { title: 't', body: 'b' } }), execute);

        expect(cache.get).toHaveBeenCalledTimes(1);
        expect(cache.set).toHaveBeenCalledTimes(1);
        expect(vi.mocked(cache.get).mock.calls[0][0]).toMatchObject({ tool: 'tickets_search', scope: 'github:acme/app:job-1' });
    });

    it('denies a write tool for a read-only role before executing, with a clear message', async () => {
        const { gateway, audit } = setup();
        const execute = vi.fn(async () => ok('created'));

        const result = await callPlatformTool({ gateway, audit }, call({ role: 'qa_tester', tool: 'ticket_create', args: { title: 't', body: 'b' } }), execute);

        expect(result.isError).toBe(true);
        expect(result.code).toBe('denied');
        expect(result.content).toContain('role qa_tester may not call ticket_create');
        expect(execute).not.toHaveBeenCalled();
    });

    it('turns a rate-limit denial into text that says when to retry', async () => {
        const { gateway, audit } = setup({ rules: [{ scope: 'tool', id: 'ticket_create', limit: 1, windowMs: 60_000 }] });
        const execute = vi.fn(async () => ok('created'));
        const deps = { gateway, audit };
        const request = call({ tool: 'ticket_create', args: { title: 't', body: 'b' } });

        expect((await callPlatformTool(deps, request, execute)).isError).toBe(false);
        const denied = await callPlatformTool(deps, request, execute);

        expect(denied.code).toBe('denied');
        expect(denied.content).toContain('rate limit exceeded');
        expect(denied.content).toContain('Retry in about 60s');
        expect(execute).toHaveBeenCalledTimes(1);
    });

    it('honours the per-tool timeout from the catalog', async () => {
        const catalog = platformCatalog();
        const slow: ToolDefinition = {
            id: 'slow.read',
            name: 'Slow read',
            description: 'Never answers.',
            input: { type: 'object', properties: {} },
            roles: ['issue_solver'],
            access: 'read',
            deterministic: false,
            timeoutMs: 10,
            defaultApproval: 'allow',
            maxOutputBytes: 1_024,
        };
        catalog.register(slow);
        const { gateway, audit } = setup({ catalog });

        const result = await callPlatformTool({ gateway, audit }, call({ tool: 'slow.read', args: {} }), () => new Promise<never>(() => undefined));

        expect(result).toEqual({ content: 'The tool failed: tool timed out after 10ms', isError: true });
    });

    it('turns executor errors into a failure text, and the sink still sees them', async () => {
        const { gateway, audit } = setup();
        const sink = vi.fn();

        const result = await callPlatformTool({ gateway, audit, sink }, call(), async () => {
            throw new Error('upstream 502');
        });

        expect(result).toEqual({ content: 'The tool failed: upstream 502', isError: true });
        expect(sink.mock.calls[0][0]).toMatchObject({ outcome: 'error', ledger: 'error' });
    });

    it('keeps the tool result when persisting the audit fails', async () => {
        const { gateway, audit } = setup();
        const sink = vi.fn(async () => {
            throw new Error('database is down');
        });

        expect(await callPlatformTool({ gateway, audit, sink }, call(), async () => ok('fine'))).toEqual({ content: 'fine', isError: false });
    });

    it('keeps a tool-reported needs_approval result and lets the same call succeed once approved', async () => {
        const { gateway, audit } = setup();
        const deps = { gateway, audit };
        let granted = false;
        const execute = async (): Promise<ToolResult> =>
            granted ? ok('Ticket created: github:acme/app#9') : { content: 'needs_approval: ask with request_capability', isError: true, code: 'needs_approval' };
        const request = call({ tool: 'ticket_create', args: { title: 't', body: 'b' } });

        const blocked = await callPlatformTool(deps, request, execute);
        expect(blocked).toMatchObject({ isError: true, code: 'needs_approval' });

        granted = true;
        expect(await callPlatformTool(deps, request, execute)).toEqual({ content: 'Ticket created: github:acme/app#9', isError: false });
    });

    it('lets a person\'s grant satisfy a gateway needs-approval rule, but not for free tools', async () => {
        const approval = new ApprovalPolicy([
            { tool: 'ticket_create', decision: 'needs-approval', reason: 'opening tickets needs approval' },
            { tool: 'tickets_search', decision: 'needs-approval', reason: 'searching needs approval' },
        ]);
        const { gateway, audit } = setup({ approval });
        const execute = vi.fn(async () => ok('done'));

        expect((await callPlatformTool({ gateway, audit }, call({ tool: 'ticket_create', args: { title: 't', body: 'b' } }), execute)).isError).toBe(false);
        expect((await callPlatformTool({ gateway, audit }, call(), execute))).toMatchObject({ isError: true, code: 'needs_approval' });
    });
});

describe('toolResultOf', () => {
    const outcome = (value: Record<string, unknown>) => value as unknown as ToolCallOutcome;

    it('explains a gateway needs-approval with the request_capability instructions', () => {
        const result = toolResultOf(outcome({ outcome: 'needs-approval', stage: 'policy', reason: 'team knowledge needs approval', tool: 'knowledge_write', jobId: 'job-1', projectId: 'github:acme/app', auditSeq: 1 }), job);
        expect(result).toMatchObject({ isError: true, code: 'needs_approval' });
        expect(result.content).toContain('request_capability');
        expect(result.content).toContain('"knowledge_write"');
        expect(result.content).toContain('"github:acme/app"');
    });

    it('describes a dry run without pretending anything ran', () => {
        const result = toolResultOf(
            outcome({
                outcome: 'dry-run',
                tool: 'ticket_create',
                jobId: 'job-1',
                projectId: 'github:acme/app',
                auditSeq: 2,
                durationMs: 1,
                preview: { kind: 'write', summary: 'write tickets/new (12 bytes, destructive)', destructive: true, reasons: ['overwrites-content'], executes: false, diff: '--- a/x\n+++ b/x' },
            }),
            job,
        );
        expect(result).toMatchObject({ isError: false, code: 'dry_run' });
        expect(result.content).toContain('nothing was executed');
        expect(result.content).toContain('overwrites-content');
    });

    it('passes the tool text through on success and prefixes it when cached', () => {
        const base = { tool: 'tickets_search', jobId: 'job-1', projectId: 'github:acme/app', auditSeq: 3, durationMs: 0, resultPreview: 'x' };
        expect(toolResultOf(outcome({ ...base, outcome: 'success', result: ok('found it') }), job)).toEqual({ content: 'found it', isError: false });
        expect(toolResultOf(outcome({ ...base, outcome: 'cached', result: ok('found it') }), job)).toEqual({ content: '(cached) found it', isError: false });
    });
});
