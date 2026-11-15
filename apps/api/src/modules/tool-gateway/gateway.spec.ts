import { describe, expect, it, vi } from 'vitest';
import { ApprovalPolicy } from './approval';
import { AuditLedger } from './audit';
import { ToolResultCache } from './cache';
import { CapabilityBroker } from './capability';
import { ToolCatalog } from './catalog';
import { ToolEgressGuard } from './egress';
import { ToolGateway, type ToolCallRequest } from './gateway';
import { HeartbeatMonitor } from './heartbeat';
import { ToolRateLimiter, type RateLimitRule } from './rate-limit';
import { SecretsBroker } from './secrets';
import type { ToolDefinition } from './types';

const CAPABILITY_SECRET = 'tool-gateway-test-secret';
const NOW = 1_000_000;
const LEAKED = 'super-secret-value';

const roles = ['issue_solver'] as const;

const TOOLS: ToolDefinition[] = [
    {
        id: 'repo.read',
        name: 'Read file',
        description: 'Read a repository file.',
        input: { type: 'object', required: ['path'], properties: { path: { type: 'string' } } },
        roles: [...roles],
        access: 'read',
        deterministic: true,
        timeoutMs: 1_000,
        defaultApproval: 'allow',
        maxOutputBytes: 1_024,
    },
    {
        id: 'repo.write',
        name: 'Write file',
        description: 'Write a repository file.',
        input: {
            type: 'object',
            required: ['path', 'content'],
            properties: { path: { type: 'string' }, content: { type: 'string' } },
        },
        roles: [...roles],
        access: 'write',
        deterministic: true,
        timeoutMs: 1_000,
        defaultApproval: 'allow',
        maxOutputBytes: 1_024,
    },
    {
        id: 'shell.run',
        name: 'Run shell',
        description: 'Run a shell command.',
        input: { type: 'object', required: ['command'], properties: { command: { type: 'string' } } },
        roles: [...roles],
        access: 'shell',
        deterministic: false,
        timeoutMs: 1_000,
        defaultApproval: 'allow',
        maxOutputBytes: 1_024,
    },
    {
        id: 'net.fetch',
        name: 'Fetch URL',
        description: 'Fetch an allowlisted URL.',
        input: { type: 'object', required: ['url'], properties: { url: { type: 'string' } } },
        roles: [...roles],
        access: 'network',
        deterministic: false,
        timeoutMs: 1_000,
        defaultApproval: 'allow',
        maxOutputBytes: 1_024,
    },
    {
        id: 'approval.write',
        name: 'Approval write',
        description: 'Write that always needs approval by default.',
        input: {
            type: 'object',
            required: ['path', 'content'],
            properties: { path: { type: 'string' }, content: { type: 'string' } },
        },
        roles: [...roles],
        access: 'write',
        deterministic: false,
        timeoutMs: 1_000,
        defaultApproval: 'needs-approval',
        maxOutputBytes: 1_024,
    },
    {
        id: 'slow.read',
        name: 'Slow read',
        description: 'Read that times out quickly for tests.',
        input: { type: 'object', required: ['path'], properties: { path: { type: 'string' } } },
        roles: [...roles],
        access: 'read',
        deterministic: false,
        timeoutMs: 10,
        defaultApproval: 'allow',
        maxOutputBytes: 1_024,
    },
];

interface SetupOptions {
    rules?: RateLimitRule[];
    approval?: ApprovalPolicy;
    egress?: ToolEgressGuard;
    requireToken?: boolean;
}

function setup(options: SetupOptions = {}) {
    let now = NOW;
    const clock = () => now;

    const catalog = new ToolCatalog(TOOLS);
    const approval = options.approval ?? new ApprovalPolicy([], { defaultDecision: 'needs-approval' });
    const rateLimiter = new ToolRateLimiter(options.rules ?? [], { clock });
    const capabilities = new CapabilityBroker(CAPABILITY_SECRET, { clock });
    const secrets = new SecretsBroker();
    secrets.register({ name: 'GITHUB_TOKEN', projectId: 'proj-1', tool: 'repo.read', value: LEAKED });
    const audit = new AuditLedger({ clock, redactor: (text) => secrets.redact(text) });
    const cache = new ToolResultCache({ clock, ttlMs: 10_000 });
    const heartbeat = new HeartbeatMonitor({ clock });
    const egress = options.egress ?? new ToolEgressGuard(['https://api.example.com/*']);

    const gateway = new ToolGateway({
        catalog,
        approval,
        rateLimiter,
        capabilities,
        audit,
        cache,
        egress,
        heartbeat,
        secrets,
        clock,
        requireToken: options.requireToken ?? true,
    });

    const token = (tool: string, limits = { calls: 10 }) =>
        capabilities.issue({ jobId: 'job-1', projectId: 'proj-1', tool, ttlMs: 60_000, limits });

    return {
        gateway,
        catalog,
        approval,
        capabilities,
        audit,
        cache,
        heartbeat,
        secrets,
        token,
        advance: (ms: number) => (now += ms),
    };
}

function request(overrides: Partial<ToolCallRequest> = {}): ToolCallRequest {
    return {
        jobId: 'job-1',
        projectId: 'proj-1',
        agentId: 'agent-1',
        role: 'issue_solver',
        tool: 'repo.read',
        args: { path: 'src/a.ts' },
        ...overrides,
    };
}

describe('ToolGateway.call', () => {
    it('executes, redacts results, and appends one audit record', async () => {
        const { gateway, audit, token } = setup();
        const execute = vi.fn(async () => ({ value: 42, token: LEAKED }));

        const outcome = await gateway.call(request({ capabilityToken: token('repo.read') }), execute);

        expect(outcome).toMatchObject({ outcome: 'success', tool: 'repo.read', jobId: 'job-1', auditSeq: 1 });
        if (outcome.outcome === 'success') {
            expect(outcome.result).toEqual({ value: 42, token: LEAKED });
            expect(outcome.resultPreview).not.toContain(LEAKED);
            expect(outcome.resultPreview).toContain('[redacted]');
        }
        expect(execute).toHaveBeenCalledTimes(1);

        const records = audit.list();
        expect(records).toHaveLength(1);
        expect(records[0]).toMatchObject({ outcome: 'allowed', tool: 'repo.read', jobId: 'job-1', projectId: 'proj-1' });
        expect(records[0].detail).not.toContain(LEAKED);
    });

    it('serves repeat deterministic reads from the cache', async () => {
        const { gateway, token } = setup();
        const execute = vi.fn(async () => 'content');
        const first = await gateway.call(request({ capabilityToken: token('repo.read') }), execute);
        const second = await gateway.call(request({ capabilityToken: token('repo.read') }), execute);

        expect(first.outcome).toBe('success');
        expect(second).toMatchObject({ outcome: 'cached', result: 'content', durationMs: 0 });
        expect(execute).toHaveBeenCalledTimes(1);
    });

    it('returns a destructive write preview without executing', async () => {
        const { gateway, token } = setup();
        const execute = vi.fn(async () => 'executed');

        const outcome = await gateway.call(
            request({
                tool: 'repo.write',
                args: { path: 'src/a.ts', content: 'new', previousContent: 'old' },
                dryRun: true,
                capabilityToken: token('repo.write'),
            }),
            execute,
        );

        expect(outcome).toMatchObject({
            outcome: 'dry-run',
            preview: { kind: 'write', destructive: true, executes: false, reasons: expect.arrayContaining(['overwrites-content']) },
        });
        expect(execute).not.toHaveBeenCalled();
    });

    it('returns a shell preview without executing', async () => {
        const { gateway, token } = setup();
        const execute = vi.fn(async () => 'executed');

        const outcome = await gateway.call(
            request({
                tool: 'shell.run',
                args: { command: 'rm -rf /' },
                dryRun: true,
                capabilityToken: token('shell.run'),
            }),
            execute,
        );

        expect(outcome).toMatchObject({
            outcome: 'dry-run',
            preview: { kind: 'shell', destructive: true, reasons: expect.arrayContaining(['recursive-delete']) },
        });
        expect(execute).not.toHaveBeenCalled();
    });

    it('stops at needs-approval unless the request was approved', async () => {
        const { gateway, token } = setup();
        const execute = vi.fn(async () => 'written');
        const base = {
            tool: 'approval.write',
            args: { path: 'src/a.ts', content: 'x' },
            capabilityToken: token('approval.write'),
        };

        const blocked = await gateway.call(request(base), execute);
        expect(blocked).toMatchObject({ outcome: 'needs-approval', stage: 'policy' });
        expect(execute).not.toHaveBeenCalled();

        const approved = await gateway.call(request({ ...base, approved: true }), execute);
        expect(approved.outcome).toBe('success');
        expect(execute).toHaveBeenCalledTimes(1);
    });

    it('denies by policy even when the caller claims approval', async () => {
        const approval = new ApprovalPolicy([
            { id: 'no-writes', tool: 'repo.write', decision: 'deny', reason: 'writes are blocked' },
        ]);
        const { gateway, token } = setup({ approval });
        const execute = vi.fn(async () => 'written');

        const outcome = await gateway.call(
            request({
                tool: 'repo.write',
                args: { path: 'src/a.ts', content: 'x' },
                approved: true,
                capabilityToken: token('repo.write'),
            }),
            execute,
        );

        expect(outcome).toMatchObject({ outcome: 'denied', stage: 'policy', reason: 'writes are blocked' });
        expect(execute).not.toHaveBeenCalled();
    });

    it('denies on rate limit with retry-after and recovers after the window', async () => {
        const { gateway, token, advance } = setup({
            rules: [{ scope: 'tool', id: 'repo.read', limit: 1, windowMs: 1_000 }],
        });
        const execute = vi.fn(async () => 'content');
        const capabilityToken = token('repo.read');

        expect(
            (await gateway.call(request({ args: { path: 'a.ts' }, capabilityToken }), execute)).outcome,
        ).toBe('success');
        const denied = await gateway.call(request({ args: { path: 'b.ts' }, capabilityToken }), execute);
        expect(denied).toMatchObject({ outcome: 'denied', stage: 'rate-limit', retryAfterMs: 1_000 });

        advance(1_000);
        expect(
            (await gateway.call(request({ args: { path: 'c.ts' }, capabilityToken }), execute)).outcome,
        ).toBe('success');
    });

    it('denies missing and exhausted capability tokens', async () => {
        const { gateway, token } = setup();
        const execute = vi.fn(async () => 'content');

        expect(await gateway.call(request(), execute)).toMatchObject({
            outcome: 'denied',
            stage: 'capability',
            reason: 'missing capability token',
        });

        expect(await gateway.call(request({ capabilityToken: 'bad-token' }), execute)).toMatchObject({
            outcome: 'denied',
            stage: 'capability',
        });

        const limited = token('repo.read', { calls: 1 });
        expect((await gateway.call(request({ capabilityToken: limited }), execute)).outcome).toBe('success');
        expect(
            await gateway.call(request({ args: { path: 'src/b.ts' }, capabilityToken: limited }), execute),
        ).toMatchObject({ outcome: 'denied', stage: 'capability', reason: 'capability denied: calls-exhausted' });
    });

    it('evaluates egress for network tools', async () => {
        const { gateway, token } = setup();
        const execute = vi.fn(async () => 'body');

        const allowed = await gateway.call(
            request({ tool: 'net.fetch', args: { url: 'https://api.example.com/v1/x' }, capabilityToken: token('net.fetch') }),
            execute,
        );
        expect(allowed.outcome).toBe('success');

        const blocked = await gateway.call(
            request({ tool: 'net.fetch', args: { url: 'https://evil.example.com/x' }, capabilityToken: token('net.fetch') }),
            execute,
        );
        expect(blocked).toMatchObject({ outcome: 'denied', stage: 'egress' });

        const missingUrl = await gateway.call(
            request({ tool: 'net.fetch', args: {}, capabilityToken: token('net.fetch') }),
            execute,
        );
        expect(missingUrl).toMatchObject({ outcome: 'denied', stage: 'validation' });
        expect(execute).toHaveBeenCalledTimes(1);
    });

    it('denies invalid arguments and unknown tools before executing', async () => {
        const { gateway, token } = setup();
        const execute = vi.fn(async () => 'content');

        expect(await gateway.call(request({ args: {}, capabilityToken: token('repo.read') }), execute)).toMatchObject({
            outcome: 'denied',
            stage: 'validation',
        });
        expect(await gateway.call(request({ tool: 'missing', capabilityToken: token('repo.read') }), execute)).toMatchObject({
            outcome: 'denied',
            stage: 'validation',
        });
        expect(await gateway.call(request({ role: 'investigator' as never, capabilityToken: token('repo.read') }), execute)).toMatchObject({
            outcome: 'denied',
            stage: 'validation',
        });
        expect(execute).not.toHaveBeenCalled();
    });

    it('turns executor errors into redacted error outcomes and fails the heartbeat', async () => {
        const { gateway, token, heartbeat, audit } = setup();
        const execute = vi.fn(async () => {
            throw new Error(`boom ${LEAKED}`);
        });

        const outcome = await gateway.call(request({ capabilityToken: token('repo.read') }), execute);

        expect(outcome).toMatchObject({ outcome: 'error', stage: 'execution' });
        if (outcome.outcome === 'error') {
            expect(outcome.reason).not.toContain(LEAKED);
            expect(outcome.reason).toContain('[redacted]');
        }
        expect(heartbeat.list()[0]).toMatchObject({ status: 'failed', tool: 'repo.read' });
        expect(audit.list()[0].detail).not.toContain(LEAKED);
    });

    it('enforces the tool timeout and marks the execution timed-out', async () => {
        const { gateway, token, heartbeat } = setup();
        const execute = vi.fn(() => new Promise<never>(() => undefined));

        const outcome = await gateway.call(request({ tool: 'slow.read', capabilityToken: token('slow.read') }), execute);

        expect(outcome).toMatchObject({ outcome: 'error', stage: 'execution', reason: 'tool timed out after 10ms' });
        expect(heartbeat.list()[0]).toMatchObject({ status: 'timed-out', tool: 'slow.read' });
    });

    it('can run without capability tokens when explicitly configured', async () => {
        const { gateway } = setup({ requireToken: false });
        const execute = vi.fn(async () => 'content');
        expect((await gateway.call(request(), execute)).outcome).toBe('success');
    });
});
