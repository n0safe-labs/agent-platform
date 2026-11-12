import { matchesPattern } from '../policy/paths';

/**
 * Links between platforms, as pure rules.
 *
 * A link says: work from a source (a platform, optionally a scope glob) may use a target (a platform and a glob over
 * its repositories or projects) for some capabilities. It decides what an agent may reach on ANOTHER platform without
 * asking an administrator each time, and what the dashboard offers in its pickers.
 */
export const LINK_CAPABILITIES = ['code-read', 'code-write', 'sub-issues', 'notify', 'pick'] as const;
export type LinkCapability = (typeof LINK_CAPABILITIES)[number];

export interface PlatformLink {
    id: string;
    name: string;
    enabled: boolean;
    position: number;
    /** Source of the work; null = any platform. */
    sourcePlugin: string | null;
    /** Glob over the source scope; null = any. */
    sourcePattern: string | null;
    targetPlugin: string;
    /** Glob over the target's repositories or projects (`acme/*`, `PROJ`, `*`). */
    targetPattern: string;
    capabilities: LinkCapability[];
    /** Narrowing conditions on the work itself (all must fit; empty = any). */
    roles: string[];
    kinds: string[];
    /** The item must carry at least one of these labels. */
    labels: string[];
}

/** What a piece of work looks like to the links. */
export interface LinkSubject {
    sourcePlugin: string;
    scope: string;
    role?: string;
    kind?: string;
    labels?: string[];
}

const anyOf = (list: string[], value: string | undefined) => !list.length || (value !== undefined && list.includes(value));

export function linkApplies(link: PlatformLink, subject: LinkSubject): boolean {
    if (!link.enabled) return false;
    if (link.sourcePlugin && link.sourcePlugin !== subject.sourcePlugin) return false;
    if (link.sourcePattern && !matchesPattern(subject.scope, link.sourcePattern)) return false;
    if (!anyOf(link.roles, subject.role) || !anyOf(link.kinds, subject.kind)) return false;
    if (link.labels.length) {
        const have = new Set((subject.labels ?? []).map((label) => label.trim().toLowerCase()));
        if (!link.labels.some((label) => have.has(label.trim().toLowerCase()))) return false;
    }
    return true;
}

/** The enabled links that apply to this work, in order. */
export function linksFor(links: readonly PlatformLink[], subject: LinkSubject): PlatformLink[] {
    return [...links].filter((link) => linkApplies(link, subject)).sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
}

/** Whether a link with the capability covers the target; `code-write` also covers reading. */
export function linkAllows(applicable: readonly PlatformLink[], capability: LinkCapability, target: { platform: string; scope: string }): PlatformLink | null {
    const wanted = capability === 'code-read' ? ['code-read', 'code-write'] : [capability];
    return (
        applicable.find((link) => link.targetPlugin === target.platform && matchesPattern(target.scope, link.targetPattern) && link.capabilities.some((entry) => wanted.includes(entry))) ?? null
    );
}

/** Links that make a target visible in pickers (any capability counts: you can only pick what you may use). */
export function pickableTargets(applicable: readonly PlatformLink[]): PlatformLink[] {
    return applicable.filter((link) => link.capabilities.length > 0);
}
