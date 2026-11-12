import { matchesPattern } from './paths';

/**
 * AI routing: which provider (and model) serves which work. Pure and unit tested.
 *
 * Rules form an ordered list. The first enabled rule whose matchers ALL fit decides; an empty matcher means "any".
 * Nothing matching means the repository policy's own provider stays in charge.
 */

export interface RoutingRule {
    id: string;
    position: number;
    name: string;
    enabled: boolean;
    sourcePlugin: string | null;
    /** Glob over the work scope (`acme/*`, `PROJ`). */
    scopePattern: string | null;
    codePlugin: string | null;
    /** Glob over the code repository. */
    repositoryPattern: string | null;
    roles: string[];
    kinds: string[];
    /** The item must carry at least one of these labels (case-insensitive). */
    labels: string[];
    agentProvider: string;
    agentModel: string | null;
}

/** What a piece of work looks like to the rules. */
export interface RoutingSubject {
    sourcePlugin: string;
    scope: string;
    codePlugin: string;
    repository: string;
    role?: string;
    kind: string;
    labels: string[];
}

const anyOf = (list: string[], value: string | undefined) => !list.length || (value !== undefined && list.includes(value));

export function ruleMatches(rule: RoutingRule, subject: RoutingSubject): boolean {
    if (!rule.enabled) return false;
    if (rule.sourcePlugin && rule.sourcePlugin !== subject.sourcePlugin) return false;
    if (rule.codePlugin && rule.codePlugin !== subject.codePlugin) return false;
    if (rule.scopePattern && !matchesPattern(subject.scope, rule.scopePattern)) return false;
    if (rule.repositoryPattern && !matchesPattern(subject.repository, rule.repositoryPattern)) return false;
    if (!anyOf(rule.roles, subject.role)) return false;
    if (!anyOf(rule.kinds, subject.kind)) return false;
    if (rule.labels.length) {
        const have = new Set(subject.labels.map((label) => label.trim().toLowerCase()));
        if (!rule.labels.some((label) => have.has(label.trim().toLowerCase()))) return false;
    }
    return true;
}

/** The rule that decides for this work, or null. Rules are evaluated by ascending position (ties by id, so it is deterministic). */
export function routeProvider(rules: readonly RoutingRule[], subject: RoutingSubject): RoutingRule | null {
    const ordered = [...rules].sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
    return ordered.find((rule) => ruleMatches(rule, subject)) ?? null;
}

/** A short human description of what a rule matches, for the dashboard and for refusal reasons. */
export function describeRule(rule: Pick<RoutingRule, 'sourcePlugin' | 'scopePattern' | 'codePlugin' | 'repositoryPattern' | 'roles' | 'kinds' | 'labels'>): string {
    const parts: string[] = [];
    if (rule.sourcePlugin) parts.push(`work from ${rule.sourcePlugin}`);
    if (rule.scopePattern) parts.push(`scope ${rule.scopePattern}`);
    if (rule.codePlugin) parts.push(`code on ${rule.codePlugin}`);
    if (rule.repositoryPattern) parts.push(`repository ${rule.repositoryPattern}`);
    if (rule.roles.length) parts.push(`role ${rule.roles.join(' or ')}`);
    if (rule.kinds.length) parts.push(rule.kinds.join(' or ').replace('pull_request', 'pull requests').replace('issue', 'issues'));
    if (rule.labels.length) parts.push(`labelled ${rule.labels.join(' or ')}`);
    return parts.length ? parts.join(', ') : 'everything';
}
