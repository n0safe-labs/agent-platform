/**
 * Approval policy. Rules match a tool call by tool id, repository glob, role,
 * path glob and/or command glob. The first matching rule wins; rules are
 * ordered by descending priority (stable for equal priorities), so the policy
 * is deterministic and easy to audit.
 */

import { matchesPattern } from '@/modules/agent-jobs/policy/paths';
import type { ApprovalDecision } from './types';

const DECISIONS: readonly ApprovalDecision[] = ['allow', 'deny', 'needs-approval'];

export interface ApprovalRule {
    id?: string;
    decision: ApprovalDecision;
    /** Shown in the outcome and the audit ledger. Required for every rule. */
    reason: string;
    /** Higher priority rules are evaluated first. Defaults to 0. */
    priority?: number;
    tool?: string | readonly string[];
    /** Glob matched against the request repository, e.g. `acme/*`. */
    repository?: string | readonly string[];
    role?: string | readonly string[];
    /** Glob matched against any requested path. */
    path?: string;
    /** Glob matched against the normalized command. */
    command?: string;
}

export interface ApprovalRequest {
    tool: string;
    repository?: string;
    role?: string;
    paths?: readonly string[];
    command?: string;
    /** Catalog-level fallback when no rule matches. */
    defaultDecision?: ApprovalDecision;
}

export interface ApprovalResult {
    decision: ApprovalDecision;
    reason: string;
    ruleId?: string;
}

export interface ApprovalPolicyOptions {
    defaultDecision?: ApprovalDecision;
}

export class ApprovalPolicy {
    private readonly rules: ApprovalRule[];
    private readonly defaultDecision: ApprovalDecision;

    constructor(rules: readonly ApprovalRule[] = [], options: ApprovalPolicyOptions = {}) {
        this.defaultDecision = options.defaultDecision ?? 'needs-approval';
        assertDecision(this.defaultDecision, 'default decision');

        this.rules = rules
            .map((rule, index) => ({ rule: normalizeRule(rule, index), index }))
            .sort((left, right) => {
                const byPriority = (right.rule.priority ?? 0) - (left.rule.priority ?? 0);
                return byPriority !== 0 ? byPriority : left.index - right.index;
            })
            .map(({ rule }) => rule);
    }

    decide(request: ApprovalRequest): ApprovalResult {
        for (const rule of this.rules) {
            if (!matches(rule, request)) continue;
            return { decision: rule.decision, reason: rule.reason, ruleId: rule.id };
        }

        const decision = request.defaultDecision ?? this.defaultDecision;
        assertDecision(decision, 'request default decision');
        return {
            decision,
            reason: request.defaultDecision ? `tool default: ${decision}` : 'no approval rule matched',
        };
    }
}

function matches(rule: ApprovalRule, request: ApprovalRequest): boolean {
    if (rule.tool !== undefined && !matchesOneOf(request.tool, rule.tool)) return false;
    if (rule.role !== undefined && !matchesOneOf(request.role, rule.role)) return false;

    if (rule.repository !== undefined) {
        const repository = request.repository;
        if (repository === undefined || !matchesAnyPattern(repository, rule.repository)) return false;
    }

    if (rule.path !== undefined) {
        const pathPattern = rule.path;
        if (!request.paths || request.paths.length === 0) return false;
        if (!request.paths.some((path) => matchesPattern(path, pathPattern))) return false;
    }

    if (rule.command !== undefined) {
        if (request.command === undefined || !matchesCommandPattern(request.command, rule.command)) return false;
    }

    return true;
}

function matchesOneOf(value: string | undefined, expected: string | readonly string[]): boolean {
    if (value === undefined) return false;
    return typeof expected === 'string' ? value === expected : expected.includes(value);
}

function matchesAnyPattern(value: string, patterns: string | readonly string[]): boolean {
    const list = typeof patterns === 'string' ? [patterns] : patterns;
    return list.some((pattern) => matchesPattern(value, pattern));
}

/** Glob command matching: `*` spans anything, `?` spans one character. */
export function matchesCommandPattern(command: string, pattern: string): boolean {
    const normalizedCommand = normalizeCommand(command);
    const normalizedPattern = normalizeCommand(pattern);
    if (normalizedPattern.length === 0) return false;

    let source = '';
    for (const char of normalizedPattern) {
        if (char === '*') source += '.*';
        else if (char === '?') source += '.';
        else source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
    return new RegExp(`^${source}$`).test(normalizedCommand);
}

export function normalizeCommand(command: string): string {
    return command.trim().replace(/\s+/g, ' ');
}

function normalizeRule(rule: ApprovalRule, index: number): ApprovalRule {
    assertDecision(rule.decision, `rule ${rule.id ?? index} decision`);
    if (typeof rule.reason !== 'string' || rule.reason.trim().length === 0) {
        throw new Error(`approval rule ${rule.id ?? index} needs a reason`);
    }
    if (rule.priority !== undefined && !Number.isFinite(rule.priority)) {
        throw new Error(`approval rule ${rule.id ?? index} priority must be finite`);
    }
    assertMatcher(rule.tool, `rule ${rule.id ?? index} tool`);
    assertMatcher(rule.repository, `rule ${rule.id ?? index} repository`);
    assertMatcher(rule.role, `rule ${rule.id ?? index} role`);
    if (rule.path !== undefined && rule.path.trim().length === 0) {
        throw new Error(`approval rule ${rule.id ?? index} path must not be empty`);
    }
    if (rule.command !== undefined && rule.command.trim().length === 0) {
        throw new Error(`approval rule ${rule.id ?? index} command must not be empty`);
    }

    return Object.freeze({
        ...rule,
        tool: freezeMatcher(rule.tool),
        repository: freezeMatcher(rule.repository),
        role: freezeMatcher(rule.role),
    });
}

function assertMatcher(value: string | readonly string[] | undefined, name: string): void {
    if (value === undefined) return;
    const list = typeof value === 'string' ? [value] : value;
    if (list.length === 0) throw new Error(`${name} must not be empty`);
    for (const entry of list) {
        if (typeof entry !== 'string' || entry.trim().length === 0) throw new Error(`${name} entries must be non-empty strings`);
    }
}

function freezeMatcher(value: string | readonly string[] | undefined): string | readonly string[] | undefined {
    if (value === undefined || typeof value === 'string') return value;
    return Object.freeze([...value]);
}

function assertDecision(value: ApprovalDecision, name: string): void {
    if (!DECISIONS.includes(value)) throw new Error(`${name} is invalid: ${String(value)}`);
}
