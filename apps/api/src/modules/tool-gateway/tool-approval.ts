/**
 * Tool-level approval, independent of the harness.
 *
 * A pattern over tool ids maps to `none`, `before` or `after`. The first matching rule wins (higher priority first,
 * then declaration order). The gateway evaluates this policy on every call, so a harness cannot opt out of it.
 */

export const TOOL_APPROVAL_MODES = ['none', 'before', 'after'] as const;
export type ToolApprovalMode = (typeof TOOL_APPROVAL_MODES)[number];

export interface ToolApprovalRule {
    id?: string;
    /** Glob over tool ids (`*` spans anything, `?` one character). */
    pattern: string | readonly string[];
    mode: ToolApprovalMode;
    reason?: string;
    /** Higher priority rules are evaluated first. Defaults to 0. */
    priority?: number;
}

export interface ToolApprovalResult {
    mode: ToolApprovalMode;
    ruleId?: string;
    reason: string;
}

/** `*` matches across dots, so `mcp.*` covers every MCP tool. Matching is case-insensitive. */
export function matchesToolPattern(tool: string, pattern: string): boolean {
    const normalized = pattern.trim().toLowerCase();
    if (!normalized) return false;
    let source = '';
    for (const char of normalized) {
        if (char === '*') source += '.*';
        else if (char === '?') source += '.';
        else source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
    return new RegExp(`^${source}$`, 'i').test(tool.trim());
}

interface NormalizedRule {
    id?: string;
    patterns: readonly string[];
    mode: ToolApprovalMode;
    reason: string;
    priority: number;
}

export class ToolApprovalPolicy {
    private readonly rules: readonly NormalizedRule[];

    constructor(rules: readonly ToolApprovalRule[] = []) {
        this.rules = rules
            .map((rule, index) => normalizeRule(rule, index))
            .sort((left, right) => right.priority - left.priority || left.order - right.order)
            .map(({ order: _order, ...rule }) => rule);
    }

    /** The mode a call to `tool` must follow. An unmatched tool is `none`. */
    decide(tool: string): ToolApprovalResult {
        const name = typeof tool === 'string' ? tool.trim() : '';
        for (const rule of this.rules) {
            if (!rule.patterns.some((pattern) => matchesToolPattern(name, pattern))) continue;
            return { mode: rule.mode, ...(rule.id === undefined ? {} : { ruleId: rule.id }), reason: rule.reason };
        }
        return { mode: 'none', reason: 'no tool approval rule matched' };
    }

    /** Rule ids in evaluation order, for the dashboard. */
    list(): Array<{ id?: string; pattern: string | readonly string[]; mode: ToolApprovalMode; reason: string; priority: number }> {
        return this.rules.map((rule) => ({ id: rule.id, pattern: rule.patterns, mode: rule.mode, reason: rule.reason, priority: rule.priority }));
    }
}

function normalizeRule(rule: ToolApprovalRule, index: number): NormalizedRule & { order: number } {
    if (!rule || typeof rule !== 'object') throw new TypeError(`tool approval rule ${index} must be an object`);
    if (!TOOL_APPROVAL_MODES.includes(rule.mode)) throw new Error(`tool approval rule ${rule.id ?? index} has an invalid mode: ${String(rule.mode)}`);
    const patterns = (typeof rule.pattern === 'string' ? [rule.pattern] : [...rule.pattern]).map((pattern) => pattern.trim()).filter(Boolean);
    if (!patterns.length) throw new Error(`tool approval rule ${rule.id ?? index} needs a pattern`);
    const priority = rule.priority ?? 0;
    if (!Number.isFinite(priority)) throw new Error(`tool approval rule ${rule.id ?? index} priority must be finite`);
    return {
        id: rule.id,
        patterns: Object.freeze(patterns),
        mode: rule.mode,
        reason: rule.reason ?? `tool approval rule ${rule.id ?? index}: ${rule.mode}`,
        priority,
        order: index,
    };
}
