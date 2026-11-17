/**
 * The dashboard's information architecture: four daily surfaces (Assistant, Jobs, Inbox, Delivery) and one Settings hub.
 * Everything that used to stand alone (Studio, Labs, Projects, rules, People, Audit) is a tab inside Settings.
 * Pure data and matching, so the grouping can be tested without rendering anything.
 */

import { LAB_CONSOLE_PATHS } from '@/components/labs/consoles';

export type IconName = 'chat' | 'jobs' | 'inbox' | 'delivery' | 'settings';

export interface NavItem {
    id: string;
    to: string;
    label: string;
    /** One line, shown as the tooltip. */
    description: string;
    icon: IconName;
    /** Path prefixes that make this entry the current one ('/' matches only itself). */
    match: string[];
}
export interface NavSection {
    /** Plain heading; null for the unlabeled top block. */
    title: string | null;
    items: NavItem[];
}

export interface NavContext {
    isAdmin: boolean;
    /** First-run session: only the platform setup page may be used. */
    setup: boolean;
}

const ASSISTANT: NavItem = { id: 'assistant', to: '/chat', label: 'Assistant', description: 'Ask the assistant about your projects, jobs and settings.', icon: 'chat', match: ['/chat'] };
// Jobs owns the list, the board, the single-job pages and reviews: one entry, so a deep link lights it up too.
const JOBS: NavItem = { id: 'jobs', to: '/', label: 'Jobs', description: 'Every agent run: list, board, live, waiting, finished and the reviews they produced.', icon: 'jobs', match: ['/', '/jobs', '/board', '/reviews'] };
const DELIVERY: NavItem = { id: 'delivery', to: '/delivery', label: 'Delivery', description: 'Release gates, security fixes, previews, rollback rehearsals and multi-repo changesets.', icon: 'delivery', match: ['/delivery'] };
const inbox = (isAdmin: boolean): NavItem => ({
    id: 'inbox',
    to: isAdmin ? '/approvals' : '/requests',
    label: 'Inbox',
    description: 'Everything waiting for a decision: repository access, agent requests, notifications and people asking to sign in.',
    icon: 'inbox',
    match: ['/approvals', '/requests', '/notifications'],
});

// Every settings page (and the Labs consoles) lives under the one Settings entry.
const SETTINGS_PATHS = ['/settings', '/plugins', '/bot', '/mcp', '/extensions', '/playbooks', '/runbooks', '/repositories', '/links', '/scopes', '/routing', '/labs', ...LAB_CONSOLE_PATHS, '/access', '/audit'];
const SETTINGS: NavItem = { id: 'settings', to: '/settings', label: 'Settings', description: 'Integrations, Studio, projects, rules, Labs consoles, platform settings, people and audit.', icon: 'settings', match: SETTINGS_PATHS };

const integrations = (isAdmin: boolean): NavItem => ({
    id: 'integrations',
    to: isAdmin ? '/plugins' : '/bot',
    label: 'Integrations',
    description: 'What is connected: code hosts, AI providers, notifications, knowledge, extensions and MCP servers.',
    icon: 'settings',
    match: ['/plugins', '/bot', '/mcp', '/extensions'],
});

/** The sidebar for this person: the four daily surfaces, then one hub for everything configurable. */
export function navSections({ isAdmin, setup }: NavContext): NavSection[] {
    if (setup) return [{ title: 'Setup', items: [integrations(false)] }];
    return [{ title: null, items: [ASSISTANT, JOBS, inbox(isAdmin), DELIVERY, SETTINGS] }];
}

/** Whether a sidebar entry is the current page. */
export function isActive(item: Pick<NavItem, 'match'>, pathname: string): boolean {
    return item.match.some((prefix) => (prefix === '/' ? pathname === '/' : pathname === prefix || pathname.startsWith(`${prefix}/`)));
}

export interface TabDef {
    id: string;
    label: string;
    to: string;
    search?: Record<string, string>;
    description: string;
    /** Names a pending-count the layout knows (for the badge). */
    badge?: 'approvals' | 'requests' | 'people';
    adminOnly?: boolean;
    /** Paths this tab owns when they differ from `to`; defaults to `[to]`. */
    match?: string[];
}
export interface TabGroup {
    id: 'jobs' | 'inbox' | 'integrations' | 'rules';
    title: string;
    tabs: TabDef[];
}

export const INTEGRATION_KINDS = ['connections', 'ai', 'notifications', 'knowledge', 'extensions'] as const;
export type IntegrationKind = (typeof INTEGRATION_KINDS)[number];

const owns = (tab: Pick<TabDef, 'to' | 'match'>, pathname: string): boolean =>
    (tab.match ?? [tab.to]).some((prefix) => (prefix === '/' ? pathname === '/' : pathname === prefix || pathname.startsWith(`${prefix}/`)));

const GROUPS: TabGroup[] = [
    {
        id: 'jobs',
        title: 'Jobs',
        tabs: [
            { id: 'jobs', label: 'Jobs', to: '/', match: ['/', '/jobs'], description: 'Every agent run, live or finished.' },
            { id: 'board', label: 'Board', to: '/board', description: 'Runs by column: queued, running, waiting and done.' },
            { id: 'reviews', label: 'Reviews', to: '/reviews', description: 'Pull requests the agents reviewed, and what they found.' },
        ],
    },
    {
        id: 'inbox',
        title: 'Inbox',
        tabs: [
            { id: 'approvals', label: 'Repository access', to: '/approvals', description: 'Repositories an agent asked to use.', badge: 'approvals', adminOnly: true },
            { id: 'requests', label: 'Agent requests', to: '/requests', description: 'Web access, budget, credentials and approvals agents asked for.', badge: 'requests' },
            { id: 'notifications', label: 'Notifications', to: '/notifications', description: 'What happened while you were away: mentions, failures and signs of progress.' },
            { id: 'access', label: 'People', to: '/access', description: 'People asking to sign in, and who is allowed.', badge: 'people', adminOnly: true },
        ],
    },
    {
        id: 'integrations',
        title: 'Integrations',
        tabs: [
            { id: 'overview', label: 'Overview', to: '/plugins', description: 'Everything connected, what is healthy and what to do next.', adminOnly: true },
            { id: 'connections', label: 'Connections', to: '/bot', description: 'GitHub, GitLab, Jira: the bot accounts and their repositories.' },
            { id: 'ai', label: 'AI providers', to: '/plugins', search: { kind: 'ai' }, description: 'The models that do the work, and their instructions.', adminOnly: true },
            { id: 'notifications', label: 'Notifications', to: '/plugins', search: { kind: 'notifications' }, description: 'Chat channels and tools that hear about activity.', adminOnly: true },
            { id: 'knowledge', label: 'Knowledge connectors', to: '/plugins', search: { kind: 'knowledge' }, description: 'Wikis and archives agents can search.', adminOnly: true },
            { id: 'extensions', label: 'Extensions', to: '/extensions', description: 'Extra tools and pages, and the permissions you granted.' },
            { id: 'mcp', label: 'MCP servers', to: '/mcp', description: 'Outside tool servers offered to agents.', adminOnly: true },
        ],
    },
    {
        id: 'rules',
        title: 'Project rules',
        tabs: [
            { id: 'links', label: 'Links', to: '/links', description: 'What work from one platform may use on another.' },
            { id: 'scopes', label: 'Scoped settings', to: '/scopes', description: 'Different agent settings for one project, board or epic.' },
            { id: 'routing', label: 'AI routing', to: '/routing', description: 'Which AI serves which work.' },
        ],
    },
];

export interface ResolvedTabs {
    group: TabGroup['id'] | 'settings';
    title: string;
    tabs: TabDef[];
    activeId: string | null;
}

const kindOf = (search: string): string | null => new URLSearchParams(search).get('kind');

/** The tab bar for a page (the tabs this person may see, and the current one), or null when the page stands alone. */
export function tabsFor(pathname: string, search: string, isAdmin: boolean): ResolvedTabs | null {
    for (const group of GROUPS) {
        if (!group.tabs.some((tab) => owns(tab, pathname))) continue;
        const tabs = group.tabs.filter((tab) => isAdmin || !tab.adminOnly);
        // A page this person cannot see (or a member's deep link to an admin queue) gets no tab bar at all.
        if (!tabs.some((tab) => owns(tab, pathname))) return null;
        if (tabs.length < 2) return null;
        let activeId: string | null;
        if (pathname.startsWith('/plugins')) {
            const kind = kindOf(search);
            activeId = kind === 'connections' ? 'connections' : kind === 'extensions' ? 'extensions' : (tabs.find((tab) => tab.search?.kind === kind && kind)?.id ?? 'overview');
        } else {
            activeId = tabs.find((tab) => owns(tab, pathname))?.id ?? null;
        }
        return { group: group.id, title: group.title, tabs, activeId };
    }
    return null;
}

/** The Settings hub tabs: one per group, each a real route. Rendered above the page's own tabs. */
export function settingsTabs(pathname: string, isAdmin: boolean): ResolvedTabs | null {
    const all: TabDef[] = [
        { id: 'integrations', label: 'Integrations', to: isAdmin ? '/plugins' : '/bot', match: ['/plugins', '/bot', '/mcp', '/extensions'], description: 'Code hosts, AI providers, notifications, knowledge, extensions and MCP servers.' },
        { id: 'studio', label: 'Studio', to: '/playbooks', match: ['/playbooks', '/runbooks'], description: 'Harnesses, workflows, skills, prompts, templates, playbooks and runbooks.' },
        { id: 'projects', label: 'Projects', to: '/repositories', description: 'The repositories and boards agents work on, and their policies.' },
        { id: 'rules', label: 'Project rules', to: '/links', match: ['/links', '/scopes', '/routing'], description: 'Links between platforms, scoped settings and AI routing.' },
        { id: 'labs', label: 'Labs', to: '/labs', match: ['/labs', ...LAB_CONSOLE_PATHS], description: 'Operational consoles: capacity, governance, safety, quality, tools and workflow runs.' },
        { id: 'platform', label: 'Platform settings', to: '/settings', description: 'Platform behaviour: web access, approvals, assistant, limits. Each shows where its value comes from.' },
        { id: 'people', label: 'People', to: '/access', description: 'Who can sign in, their roles and API tokens.', adminOnly: true },
        { id: 'audit', label: 'Audit', to: '/audit', description: 'Grants, tool calls, policy changes and approvals in one searchable ledger.', adminOnly: true },
    ];
    const tabs = all.filter((tab) => isAdmin || !tab.adminOnly);
    const activeId = tabs.find((tab) => owns(tab, pathname))?.id ?? null;
    return activeId ? { group: 'settings', title: 'Settings', tabs, activeId } : null;
}
