import { describe, expect, it, vi } from 'vitest';
import { ApprovalPolicy } from './approval';
import { AuditLedger } from './audit';
import { CapabilityBroker } from './capability';
import { ToolCatalog } from './catalog';
import { scanOutbound } from './dlp';
import { ToolEgressGuard } from './egress';
import { ToolGateway, type ToolCallRequest, type ToolGatewayOptions } from './gateway';
import { ToolRateLimiter } from './rate-limit';
import { ToolApprovalPolicy } from './tool-approval';
import type { ToolDefinition } from './types';

const SECRET = 'gateway-integration-secret';
const tools: ToolDefinition[] = [
    {
        id: 'repo.write',
        name: 'Write',
        description: 'Write a file.',
        input: { type: 'object', required: ['path', 'content'], properties: { path: { type: 'string' }, content: { type: 'string' } } },
        roles: ['issue_solver'],
        access: 'write',
        deterministic: false,
        timeoutMs: 1_000,
        defaultApproval: 'allow',
        maxOutputBytes: 1_024,
    },
    {
        id: 'net.fetch',
        name: 'Fetch',
        description: 'Fetch a URL.',
        input: { type: 'object', required: ['url'], properties: { url: { type: 'string' } } },
        roles: ['issue_solver'],
        access: 'network',
        deterministic: false,
        timeoutMs: 1_000,
        defaultApproval: 'allow',
        maxOutputBytes: 1_024,
    },
];

function setup(extra: Partial<ToolGatewayOptions> = {}) {
    const catalog = new ToolCatalog(tools);
    const capabilities = new CapabilityBroker(SECRET);
    const audit = new AuditLedger();
    const gateway = new ToolGateway({
        catalog,
        approval: new ApprovalPolicy([], { defaultDecision: 'allow' }),
        rateLimiter: new ToolRateLimiter([]),
        capabilities,
        audit,
        egress: new ToolEgressGuard(['https://api.example.com/*']),
        ...extra,
    });
    const token = capabilities.issue({ jobId: 'job-1', projectId: 'proj-1', tool: 'repo.write', ttlMs: 60_000, limits: { calls: 10 } });
    return { gateway, audit, token };
}

const request = (patch: Partial<ToolCallRequest> = {}): ToolCallRequest => ({
    jobId: 'job-1',
    projectId: 'proj-1',
    agentId: 'agent-1',
    role: 'issue_solver',
    tool: 'repo.write',
    args: { path: 'src/a.ts', content: 'hello' },
    ...patch,
});

describe('ToolGateway DLP and tool approval', () => {
    it('denies outbound content DLP blocks before anything runs', async () => {
        const { gateway, audit, token } = setup({ dlp: { action: 'block' } });
        const execute = vi.fn(async () => 'ran');
        const outcome = await gateway.call(request({ args: { path: 'src/a.ts', content: `token=ghp_${'a'.repeat(36)}` }, capabilityToken: token }), execute);
        expect(outcome).toMatchObject({ outcome: 'denied', stage: 'dlp' });
        expect(execute).not.toHaveBeenCalled();
        expect(audit.list()[0].detail).not.toContain('ghp_');
    });

    it('executes with redacted arguments when DLP is in redact mode', async () => {
        const { gateway, token } = setup({ dlp: { action: 'redact' } });
        const execute = vi.fn(async (args: Record<string, unknown>) => args);
        const outcome = await gateway.call(request({ args: { path: 'src/a.ts', content: 'mail alice@example.com' }, capabilityToken: token }), execute);
        expect(outcome.outcome).toBe('success');
        expect(execute.mock.calls[0][0]).toMatchObject({ content: 'mail [redacted:email]' });
        expect(scanOutbound(execute.mock.calls[0][0], { action: 'block' }).action).toBe('allow');
    });

    it('requires approval before a tool the tool policy marks before', async () => {
        const { gateway, token } = setup({ toolApproval: new ToolApprovalPolicy([{ pattern: 'repo.*', mode: 'before' }]) });
        const execute = vi.fn(async () => 'ran');
        expect(await gateway.call(request({ capabilityToken: token }), execute)).toMatchObject({ outcome: 'needs-approval', stage: 'policy' });
        expect(execute).not.toHaveBeenCalled();
        expect(await gateway.call(request({ capabilityToken: token, approved: true }), execute)).toMatchObject({ outcome: 'success' });
        expect(execute).toHaveBeenCalledTimes(1);
    });

    it('executes in after mode and records the post-approval requirement', async () => {
        const { gateway, audit, token } = setup({ toolApproval: new ToolApprovalPolicy([{ pattern: 'repo.write', mode: 'after', reason: 'sample reviewed later' }]) });
        const outcome = await gateway.call(request({ capabilityToken: token }), async () => 'ran');
        expect(outcome).toMatchObject({ outcome: 'success' });
        expect(audit.list()[0].reason).toContain('post-approval required');
    });
});
