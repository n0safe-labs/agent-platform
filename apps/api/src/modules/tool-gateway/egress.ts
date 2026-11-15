/**
 * Egress guard for network tools. Reuses the safety module's allowlist parser
 * and evaluator; this wrapper adds an explicit deny list that always wins.
 */

import {
    evaluateEgress,
    parseEgressRule,
    type EgressDecision,
    type EgressRule,
} from '@/modules/agent-jobs/safety/egress-allowlist';

export interface EgressGuardOptions {
    /** Rules that deny a URL even when the allow list matches. */
    deny?: readonly string[];
}

export class ToolEgressGuard {
    private readonly allow: readonly EgressRule[];
    private readonly deny: readonly EgressRule[];

    constructor(allow: readonly string[], options: EgressGuardOptions = {}) {
        this.allow = Object.freeze(allow.map((rule) => parseEgressRule(rule)));
        this.deny = Object.freeze((options.deny ?? []).map((rule) => parseEgressRule(rule)));
    }

    check(rawUrl: string): EgressDecision {
        const allowDecision = evaluateEgress(rawUrl, this.allow);
        if (!allowDecision.allowed) return allowDecision;

        const denyDecision = evaluateEgress(rawUrl, this.deny);
        if (denyDecision.allowed) {
            return { allowed: false, reason: 'denied-by-deny-rule', rule: denyDecision.rule };
        }

        return allowDecision;
    }
}
