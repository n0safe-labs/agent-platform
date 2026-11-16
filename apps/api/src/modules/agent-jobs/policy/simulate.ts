/**
 * Policy dry-run. Pure: it answers "would this job be allowed here, and which rule decided?" from an already-resolved
 * policy and a hypothetical job shape. It never reads the database and never starts work.
 */

import { matchesPattern } from './paths';
import { checkEligibility, providerAllowed, type EffectivePolicy, type PolicyTrigger, type TargetKind } from './policy';
import type { AgentRole } from '../utils/roles';

export type SimulationDecision = 'allow' | 'deny' | 'needs-approval';
export type SimulationApproval = 'none' | 'before' | 'after';

/** What the caller imagines the job to be. Everything optional uses the policy's own choice. */
export interface SimulationJob {
    kind: TargetKind;
    labels?: readonly string[];
    trigger?: PolicyTrigger;
    role?: AgentRole;
    provider?: string;
    model?: string | null;
    paths?: readonly string[];
    tools?: readonly string[];
    webHosts?: readonly string[];
    capabilities?: readonly string[];
    /** Rolling usage already recorded for the scope. */
    dailyUsed?: number;
    monthlyUsed?: number;
    budgetBlocked?: boolean;
    /** A tool-level approval policy's answer for this job's tools. */
    approval?: SimulationApproval;
}

export interface SimulationCheck {
    rule: string;
    ok: boolean;
    decision: SimulationDecision;
    reason: string;
}

export interface PolicySimulation {
    decision: SimulationDecision;
    /** The first rule that refused, or the approval rule that gated the job. Null when everything passed. */
    rule: string | null;
    reason: string;
    checks: SimulationCheck[];
}

const lower = (values: readonly string[]) => values.map((value) => value.trim().toLowerCase());
const invalid = (value: string, patterns: readonly string[]) => patterns.some((pattern) => pattern.trim() && matchesPattern(value, pattern));

/** Simulates a job against a resolved policy. The first refusal wins; checks after it are not evaluated. */
export function simulatePolicy(policy: EffectivePolicy, job: SimulationJob): PolicySimulation {
    const checks: SimulationCheck[] = [];
    const deny = (rule: string, reason: string): PolicySimulation => {
        checks.push({ rule, ok: false, decision: 'deny', reason });
        return { decision: 'deny', rule, reason, checks };
    };
    const add = (rule: string, reason: string) => checks.push({ rule, ok: true, decision: 'allow', reason });

    const eligibility = checkEligibility(
        policy,
        { kind: job.kind, labels: [...(job.labels ?? [])], trigger: job.trigger ?? 'manual' },
        job.role,
    );
    if (!eligibility.ok) return deny(eligibility.code, eligibility.reason);
    add('eligibility', 'The policy lets the bot take this item');

    const provider = job.provider ?? policy.agentProvider;
    const model = job.model === undefined ? policy.agentModel : job.model;
    const providerProblem = providerAllowed({ ...policy, agentProvider: provider, agentModel: model });
    if (providerProblem) return deny('provider', providerProblem);
    add('provider', `The policy allows ${provider}${model ? ` / ${model}` : ''}`);

    const paths = job.paths ?? [];
    const blockedPath = paths.find((path) => invalid(path, policy.blockedPaths));
    if (blockedPath) return deny('blocked-path', `The policy blocks “${blockedPath}”`);
    if (policy.allowedPaths.length && paths.some((path) => !invalid(path, policy.allowedPaths))) {
        return deny('allowed-path', 'A changed file is outside the paths the policy allows');
    }
    add('paths', paths.length ? `${paths.length} path${paths.length === 1 ? '' : 's'} allowed` : 'No paths to check');

    const tools = lower(job.tools ?? []);
    const blockedTool = tools.find((tool) => policy.blockedTools.includes(tool));
    if (blockedTool) return deny('blocked-tool', `The policy blocks the tool “${blockedTool}”`);
    const allowedTools = lower(policy.allowedTools);
    const outsideTools = allowedTools.length ? tools.filter((tool) => !allowedTools.includes(tool)) : [];
    if (outsideTools.length) return deny('allowed-tool', `The policy does not allow ${outsideTools.join(', ')}`);
    add('tools', tools.length ? `${tools.length} tool${tools.length === 1 ? '' : 's'} allowed` : 'No tools to check');

    const hosts = lower(job.webHosts ?? []);
    const outsideHosts = policy.allowedWebHosts.length ? hosts.filter((host) => !policy.allowedWebHosts.includes(host)) : [];
    if (outsideHosts.length) return deny('allowed-web-host', `The policy does not let the web reach ${outsideHosts.join(', ')}`);
    add('web', hosts.length ? `${hosts.length} host${hosts.length === 1 ? '' : 's'} allowed` : 'No hosts to check');

    const capabilities = job.capabilities ?? [];
    const outsideCapabilities = policy.allowedCapabilities.length ? capabilities.filter((kind) => !policy.allowedCapabilities.includes(kind)) : [];
    if (outsideCapabilities.length) return deny('allowed-capability', `The policy does not allow asking for ${outsideCapabilities.join(', ')}`);
    add('capabilities', capabilities.length ? `${capabilities.length} request kind${capabilities.length === 1 ? '' : 's'} allowed` : 'No requests to check');

    if (policy.dailyJobLimit > 0 && (job.dailyUsed ?? 0) >= policy.dailyJobLimit) {
        return deny('daily-limit', `The daily limit of ${policy.dailyJobLimit} jobs is reached`);
    }
    if (policy.monthlyJobLimit > 0 && (job.monthlyUsed ?? 0) >= policy.monthlyJobLimit) {
        return deny('monthly-limit', `The monthly limit of ${policy.monthlyJobLimit} jobs is reached`);
    }
    add('limits', 'No limit is reached');

    if (job.budgetBlocked) return deny('budget', 'The project’s monthly budget is exhausted');

    // Tool-level approval is the last gate: a policy that would refuse never gets here.
    if (job.approval === 'before') {
        const reason = 'A tool in this job needs a person’s approval before it runs';
        checks.push({ rule: 'approval', ok: false, decision: 'needs-approval', reason });
        return { decision: 'needs-approval', rule: 'approval', reason, checks };
    }
    if (job.approval === 'after') {
        const reason = 'The job may run; its tool call is reviewed afterwards';
        checks.push({ rule: 'approval', ok: true, decision: 'allow', reason });
        return { decision: 'allow', rule: 'approval', reason, checks };
    }
    add('approval', 'No tool-level approval is required');
    return { decision: 'allow', rule: null, reason: 'The policy allows this job', checks };
}
