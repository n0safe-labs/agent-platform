/**
 * The unified approval queue: merging, risk scoring, filtering, bulk safety and plain-language explanations.
 * Pure: no React and no network, so the rules can be tested without rendering anything.
 */
import { DURATION_LABEL, headline } from '../../lib/capabilities';
import type { CapabilityDuration, CapabilityKind, CapabilityPayload } from '../../lib/capabilities';

export type QueueType = 'repository' | 'capability' | 'person' | 'environment';

export const QUEUE_TYPES: QueueType[] = ['repository', 'capability', 'person', 'environment'];

export const QUEUE_TYPE_LABEL: Record<QueueType, string> = {
    repository: 'Repository access',
    capability: 'Capability',
    person: 'Person',
    environment: 'Environment',
};

export type QueueStatus = 'pending' | 'approved' | 'denied' | 'resolved' | 'declined';
export type RiskLevel = 'low' | 'medium' | 'high' | 'critical';

export interface RepositoryRequestLike {
    id: string;
    jobId: string;
    sourcePlugin: string;
    sourceScope: string;
    codePlugin: string;
    repository: string;
    access: 'read' | 'write';
    reason: string;
    status: 'pending' | 'approved' | 'denied';
    remember: boolean;
    decidedBy: string | null;
    decidedAt: string | null;
    createdAt: string;
}

export interface CapabilityRequestLike {
    id: string;
    jobId: string;
    jobTitle: string;
    scope: string;
    kind: CapabilityKind;
    payload: CapabilityPayload;
    reason: string;
    status: 'pending' | 'approved' | 'denied';
    decidedBy: string | null;
    duration: CapabilityDuration | null;
    note: string;
    createdAt: string;
    decidedAt: string | null;
}

export interface PersonRequestLike {
    id: string;
    platform: string;
    githubId: number;
    login: string;
    name: string | null;
    avatarUrl: string | null;
    attempts: number;
    lastRequestedAt: string;
}

export interface EnvironmentRequestLike {
    id: string;
    scope: string;
    jobId: string | null;
    need: string;
    reason: string;
    status: 'open' | 'resolved' | 'declined';
    resolvedBy: string | null;
    createdAt: string;
}

export interface CapabilityGrantLike {
    kind: string;
    jobId: string | null;
    scope: string;
    expiresAt: string | null;
}

export interface CapabilityCatalogLike {
    secrets: string[];
    tools: string[];
}

export type QueueSource =
    | { kind: 'repository'; request: RepositoryRequestLike }
    | { kind: 'capability'; request: CapabilityRequestLike }
    | { kind: 'person'; request: PersonRequestLike }
    | { kind: 'environment'; request: EnvironmentRequestLike };

export interface RiskSignals {
    destructive: boolean;
    production: boolean;
    credential: boolean;
    writeAccess: boolean;
    budget: boolean;
    unknownActor: boolean;
}

export interface RiskAssessment {
    level: RiskLevel;
    score: number;
    reasons: string[];
    signals: RiskSignals;
}

export interface QueueItem {
    key: string;
    id: string;
    type: QueueType;
    title: string;
    detail: string;
    requester: string;
    project: string | null;
    jobId: string | null;
    jobTitle: string | null;
    createdAt: string;
    status: QueueStatus;
    pending: boolean;
    risk: RiskAssessment;
    reason: string;
    /** What the agent asked for, in a few words (access mode, duration, sign-in). */
    requested: string | null;
    expiresAt: string | null;
    decidedBy: string | null;
    decidedAt: string | null;
    /** Why the approval button is off (an operator never made it requestable), or null. */
    blocked: string | null;
    payload: Record<string, unknown>;
    auditHref: string;
    source: QueueSource;
}

// ------------------------------------------------------------------ risk

export const DESTRUCTIVE = /(^|[^a-z])(delete|drop|destroy|truncate|purge|wipe|reset|force[- ]?push|overwrite|remove|revoke|rotate|rollback|downgrade)([^a-z]|$)/i;
export const PRODUCTION = /(^|[^a-z])(prod(?:uction)?|live)([^a-z]|$)/i;

export function mentionsDestructive(text: string): boolean {
    return DESTRUCTIVE.test(text);
}

export function mentionsProduction(text: string): boolean {
    return PRODUCTION.test(text);
}

const WEIGHT = { destructive: 60, production: 30, credential: 30, writeAccess: 20, unknownActor: 15, budget: 10 } as const;

const REASON: Record<keyof RiskSignals, string> = {
    destructive: 'Touches something destructive (delete, reset, overwrite…)',
    production: 'Points at production',
    credential: 'Hands a credential to the agent',
    writeAccess: 'Grants write access',
    unknownActor: 'Requester is unknown (not on the allowlist)',
    budget: 'Raises the agent’s budget',
};

/** Score the signals and say why. Thresholds: ≥60 critical, ≥30 high, ≥15 medium, else low. */
export function assessRisk(signals: RiskSignals): RiskAssessment {
    const order: Array<keyof RiskSignals> = ['destructive', 'production', 'credential', 'writeAccess', 'unknownActor', 'budget'];
    const reasons = order.filter((key) => signals[key]).map((key) => REASON[key]);
    const score = order.reduce((total, key) => total + (signals[key] ? WEIGHT[key] : 0), 0);
    const level: RiskLevel = score >= 60 ? 'critical' : score >= 30 ? 'high' : score >= 15 ? 'medium' : 'low';
    return { level, score, reasons, signals };
}

const NO_SIGNALS: RiskSignals = { destructive: false, production: false, credential: false, writeAccess: false, budget: false, unknownActor: false };

const ACTION_WRITE = /\b(write|update|delete|create|send|post|merge|close|deploy|publish)\b/i;

// ------------------------------------------------------------------ merge

function statusOf(value: 'pending' | 'approved' | 'denied' | 'open' | 'resolved' | 'declined'): QueueStatus {
    if (value === 'open') return 'pending';
    return value;
}

function expiryFor(jobId: string, scope: string, kind: CapabilityKind, grants: CapabilityGrantLike[]): string | null {
    const match = grants.find((grant) => grant.kind === kind && grant.expiresAt && (grant.jobId ? grant.jobId === jobId : grant.scope === scope));
    return match?.expiresAt ?? null;
}

export interface QueueInput {
    repositories?: RepositoryRequestLike[];
    capabilities?: CapabilityRequestLike[];
    people?: PersonRequestLike[];
    environments?: EnvironmentRequestLike[];
    grants?: CapabilityGrantLike[];
    catalog?: CapabilityCatalogLike;
}

export function buildQueue(input: QueueInput): QueueItem[] {
    const grants = input.grants ?? [];
    const secrets = input.catalog?.secrets ?? [];
    const tools = input.catalog?.tools ?? [];

    const repositories: QueueItem[] = (input.repositories ?? []).map((request) => {
        const status = statusOf(request.status);
        const write = request.access === 'write';
        return {
            key: `repository:${request.id}`,
            id: request.id,
            type: 'repository',
            title: `${write ? 'Write' : 'Read'} access to ${request.repository}`,
            detail: `${request.codePlugin} repository`,
            requester: 'agent',
            project: `${request.sourcePlugin}:${request.sourceScope}`,
            jobId: request.jobId,
            jobTitle: `Job ${request.jobId.slice(0, 8)}`,
            createdAt: request.createdAt,
            status,
            pending: status === 'pending',
            risk: assessRisk({ ...NO_SIGNALS, writeAccess: write, production: mentionsProduction(`${request.repository} ${request.reason}`) }),
            reason: request.reason,
            requested: write ? 'Write access' : 'Read access',
            expiresAt: null,
            decidedBy: request.decidedBy,
            decidedAt: request.decidedAt,
            blocked: null,
            payload: { repository: request.repository, access: request.access, codePlugin: request.codePlugin, sourcePlugin: request.sourcePlugin, sourceScope: request.sourceScope, jobId: request.jobId },
            auditHref: `/jobs/${request.jobId}`,
            source: { kind: 'repository', request },
        };
    });

    const capabilities: QueueItem[] = (input.capabilities ?? []).map((request) => {
        const { payload, kind } = request;
        const status = statusOf(request.status);
        const destructive = mentionsDestructive(`${payload.action ?? ''} ${payload.risk ?? ''} ${payload.tool ?? ''} ${payload.target ?? ''}`);
        const blocked =
            kind === 'secret' && !secrets.includes(payload.name ?? '')
                ? 'not requestable: ask an operator to add it to AGENT_REQUESTABLE_SECRETS'
                : kind === 'tool' && !tools.includes(payload.server ?? '')
                  ? 'not requestable: ask an operator to add this MCP server to the requestable tools'
                  : null;
        return {
            key: `capability:${request.id}`,
            id: request.id,
            type: 'capability',
            title: headline(kind, payload),
            detail: request.jobTitle || request.jobId,
            requester: 'agent',
            project: request.scope,
            jobId: request.jobId,
            jobTitle: request.jobTitle || null,
            createdAt: request.createdAt,
            status,
            pending: status === 'pending',
            risk: assessRisk({
                ...NO_SIGNALS,
                destructive: kind === 'approval' || kind === 'action' ? destructive : false,
                production: mentionsProduction(`${payload.action ?? ''} ${payload.target ?? ''} ${payload.risk ?? ''} ${request.reason}`),
                credential: kind === 'secret',
                writeAccess: kind === 'action' && ACTION_WRITE.test(`${payload.tool ?? ''} ${payload.target ?? ''}`),
                budget: kind === 'budget',
            }),
            reason: request.reason,
            requested: request.duration ? DURATION_LABEL[request.duration] : null,
            expiresAt: status === 'approved' ? expiryFor(request.jobId, request.scope, kind, grants) : null,
            decidedBy: request.decidedBy,
            decidedAt: request.decidedAt,
            blocked,
            payload: { ...payload, note: request.note || undefined, duration: request.duration ?? undefined },
            auditHref: `/jobs/${request.jobId}`,
            source: { kind: 'capability', request },
        };
    });

    const people: QueueItem[] = (input.people ?? []).map((request) => ({
        key: `person:${request.id}`,
        id: request.id,
        type: 'person',
        title: `${request.login} wants to sign in`,
        detail: request.name ?? request.platform,
        requester: request.login,
        project: null,
        jobId: null,
        jobTitle: null,
        createdAt: request.lastRequestedAt,
        status: 'pending',
        pending: true,
        risk: assessRisk({ ...NO_SIGNALS, unknownActor: true }),
        reason: `Tried ${request.attempts} time${request.attempts === 1 ? '' : 's'} on ${request.platform}.`,
        requested: 'Sign-in access',
        expiresAt: null,
        decidedBy: null,
        decidedAt: null,
        blocked: null,
        payload: { login: request.login, platform: request.platform, githubId: request.githubId, attempts: request.attempts },
        auditHref: '/access',
        source: { kind: 'person', request },
    }));

    const environments: QueueItem[] = (input.environments ?? []).map((request) => {
        const status = statusOf(request.status);
        return {
            key: `environment:${request.id}`,
            id: request.id,
            type: 'environment',
            title: request.need,
            detail: projectLabel(request.scope),
            requester: 'agent',
            project: request.scope,
            jobId: request.jobId,
            jobTitle: request.jobId ? `Job ${request.jobId.slice(0, 8)}` : null,
            createdAt: request.createdAt,
            status,
            pending: status === 'pending',
            risk: assessRisk({ ...NO_SIGNALS, production: mentionsProduction(`${request.scope} ${request.need} ${request.reason}`) }),
            reason: request.reason,
            requested: 'An environment',
            expiresAt: null,
            decidedBy: request.resolvedBy,
            decidedAt: null,
            blocked: null,
            payload: { scope: request.scope, need: request.need, jobId: request.jobId },
            auditHref: request.jobId ? `/jobs/${request.jobId}` : '/environments',
            source: { kind: 'environment', request },
        };
    });

    return [...repositories, ...capabilities, ...people, ...environments];
}

export function projectLabel(scope: string | null): string {
    if (!scope) return '—';
    if (scope === 'global') return 'Organisation';
    if (scope.startsWith('repo:')) return `Repository ${scope.slice(5)}`;
    return scope;
}

// ------------------------------------------------------------------ sort and filter

export const RISK_RANK: Record<RiskLevel, number> = { critical: 4, high: 3, medium: 2, low: 1 };

/** Pending first, then riskiest, then oldest: the order someone should work through them. */
export function sortQueue(items: QueueItem[]): QueueItem[] {
    return [...items].sort((a, b) => {
        if (a.pending !== b.pending) return a.pending ? -1 : 1;
        const risk = RISK_RANK[b.risk.level] - RISK_RANK[a.risk.level];
        if (risk) return risk;
        return Date.parse(a.createdAt) - Date.parse(b.createdAt);
    });
}

export type AgeBucket = 'any' | 'hour' | 'day' | 'week' | 'older';

export const AGE_LABEL: Record<AgeBucket, string> = {
    any: 'Any age',
    hour: 'Under an hour',
    day: 'Under a day',
    week: 'Under a week',
    older: 'A week or more',
};

export interface QueueFilters {
    type: QueueType | 'all';
    project: string | 'all';
    risk: RiskLevel | 'all';
    status: 'pending' | 'decided' | 'all';
    age: AgeBucket;
}

export const DEFAULT_FILTERS: QueueFilters = { type: 'all', project: 'all', risk: 'all', status: 'pending', age: 'any' };

export function ageBucket(iso: string, now = Date.now()): Exclude<AgeBucket, 'any'> {
    const age = now - Date.parse(iso);
    if (Number.isNaN(age)) return 'older';
    if (age < 60 * 60 * 1000) return 'hour';
    if (age < 24 * 60 * 60 * 1000) return 'day';
    if (age < 7 * 24 * 60 * 60 * 1000) return 'week';
    return 'older';
}

function matchesAge(iso: string, bucket: AgeBucket, now: number): boolean {
    if (bucket === 'any') return true;
    const age = ageBucket(iso, now);
    if (bucket === 'hour') return age === 'hour';
    if (bucket === 'day') return age === 'hour' || age === 'day';
    if (bucket === 'week') return age !== 'older';
    return age === 'older';
}

export function matchesFilters(item: QueueItem, filters: QueueFilters, now = Date.now()): boolean {
    if (filters.type !== 'all' && item.type !== filters.type) return false;
    if (filters.project !== 'all' && item.project !== filters.project) return false;
    if (filters.risk !== 'all' && item.risk.level !== filters.risk) return false;
    if (filters.status === 'pending' && !item.pending) return false;
    if (filters.status === 'decided' && item.pending) return false;
    return matchesAge(item.createdAt, filters.age, now);
}

export function filterQueue(items: QueueItem[], filters: QueueFilters, now = Date.now()): QueueItem[] {
    return items.filter((item) => matchesFilters(item, filters, now));
}

// ------------------------------------------------------------------ bulk safety

export interface BulkGuard {
    /** Whether the selection can be decided at all. */
    allowed: boolean;
    /** Approving must go through a confirmation (destructive, production, people…), never silently. */
    needsConfirmation: boolean;
    /** Why it cannot be done, or null. */
    blocked: string | null;
}

export function bulkGuard(items: QueueItem[]): BulkGuard {
    if (!items.length) return { allowed: false, needsConfirmation: false, blocked: 'Nothing selected.' };
    if (items.some((item) => !item.pending)) return { allowed: false, needsConfirmation: false, blocked: 'Only pending requests can be decided.' };
    if (items.some((item) => item.blocked)) return { allowed: false, needsConfirmation: false, blocked: items.find((item) => item.blocked)?.blocked ?? 'One of the requests cannot be approved.' };
    if (!items.every((item) => item.type === items[0].type)) return { allowed: false, needsConfirmation: false, blocked: 'Select requests of one type.' };
    const risky = items.some(
        (item) => item.risk.level === 'critical' || item.risk.level === 'high' || item.risk.signals.destructive || item.type === 'person',
    );
    return { allowed: true, needsConfirmation: risky, blocked: null };
}

// ------------------------------------------------------------------ explanation

/** A short paragraph a person can read before deciding, without knowing the schema. */
export function explain(item: QueueItem): string {
    const risk = item.risk.reasons.length ? ` Risk: ${item.risk.reasons.join('; ').toLowerCase()}.` : '';
    const source = item.source;
    switch (source.kind) {
        case 'repository': {
            const request = source.request;
            return `Agent job ${request.jobId} asked for ${request.access === 'write' ? 'write' : 'read'} access to ${request.repository}. Approving lets this job use it; approving for the project also stores it for future jobs. Nothing is granted to other jobs.${risk}`;
        }
        case 'capability': {
            const request = source.request;
            const lifetime = request.duration ? ` for ${DURATION_LABEL[request.duration].toLowerCase()}` : '';
            return `The agent’s request: ${headline(request.kind, request.payload)}. If approved, it is available${lifetime || ' to this job'}.${risk}`;
        }
        case 'person': {
            const request = source.request;
            return `${request.login} tried to sign in ${request.attempts} time${request.attempts === 1 ? '' : 's'} but is not on the allowlist. Approving lets this account in with the role you pick; dismissing leaves the request on this page.${risk}`;
        }
        case 'environment': {
            const request = source.request;
            return `The agent needs “${request.need}”${request.jobId ? ` for job ${request.jobId}` : ''}. Resolving records which environment answers it; declining leaves the agent without one.${risk}`;
        }
    }
}
