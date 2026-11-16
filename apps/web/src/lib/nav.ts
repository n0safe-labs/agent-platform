/**
 * The dashboard's information architecture: sidebar sections and the tab bars that group related pages.
 * Pure data and matching, so the grouping can be tested without rendering anything. Icons are named here and
 * resolved by the layout.
 */

import { LAB_CONSOLE_PATHS } from '@/components/labs/consoles';

export type IconName = 'chat' | 'jobs' | 'reviews' | 'activity' | 'knowledge' | 'environments' | 'inbox' | 'integrations' | 'projects' | 'studio' | 'rules' | 'labs' | 'settings' | 'people';

export interface NavItem {
    id: string;
    to: string;
    label: string;
    /** One line, shown as the tooltip. */
    description: string;
    icon: IconName;
    /** Path prefixes that make this entry the current one ('/' matches only itself and /jobs). */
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
const JOBS: NavItem = { id: 'jobs', to: '/', label: 'Jobs', description: 'Every agent run: live, waiting and finished.', icon: 'jobs', match: ['/', '/jobs'] };
const REVIEWS: NavItem = { id: 'reviews', to: '/reviews', label: 'Reviews', description: 'Pull requests the agents reviewed, and what they found.', icon: 'reviews', match: ['/reviews'] };
const RUNBOOKS: NavItem = { id: 'runbooks', to: '/runbooks', label: 'Runbooks', description: 'Team runbooks with variables that start a supervised job.', icon: 'studio', match: ['/runbooks'] };
const AUDIT: NavItem = { id: 'audit', to: '/audit', label: 'Audit', description: 'Grants, tool calls, policy changes and approvals in one searchable ledger.', icon: 'rules', match: ['/audit'] };
const DELIVERY: NavItem = { id: 'delivery', to: '/delivery', label: 'Delivery', description: 'Release gates, security fixes, previews, rollback rehearsals and multi-repo changesets.', icon: 'rules', match: ['/delivery'] };
const BOARD: NavItem = { id: 'board', to: '/board', label: 'Board', description: 'Jobs as a project board: columns, swimlanes, priority and actions.', icon: 'jobs', match: ['/board'] };
const COMPARE: NavItem = { id: 'compare-jobs', to: '/job-compare', label: 'Compare jobs', description: 'Two runs side by side: state, duration, changes and what differs.', icon: 'jobs', match: ['/job-compare'] };
const ACTIVITY: NavItem = { id: 'activity', to: '/orchestrator', label: 'Activity', description: 'What the orchestrator is doing right now: workers, queue and health.', icon: 'activity', match: ['/orchestrator'] };
const KNOWLEDGE: NavItem = { id: 'knowledge', to: '/knowledge', label: 'Knowledge', description: 'Pages, websites and wikis agents can search.', icon: 'knowledge', match: ['/knowledge'] };
const ENVIRONMENTS: NavItem = { id: 'environments', to: '/environments', label: 'Environments', description: 'The places agents can run and test code.', icon: 'environments', match: ['/environments'] };
const INBOX: NavItem = { id: 'inbox', to: '/approvals', label: 'Inbox', description: 'Everything waiting for a decision: repository access, agent requests and people asking to sign in.', icon: 'inbox', match: ['/approvals', '/requests'] };
const MY_REQUESTS: NavItem = { id: 'inbox', to: '/requests', label: 'Requests', description: 'What agents asked for beyond what they were given, and the answers.', icon: 'inbox', match: ['/requests'] };
const STUDIO: NavItem = { id: 'studio', to: '/playbooks', label: 'Studio', description: 'Harnesses, workflows, skills, prompts and templates agents run with.', icon: 'studio', match: ['/playbooks'] };
const PROJECTS: NavItem = { id: 'projects', to: '/repositories', label: 'Projects', description: 'The repositories and boards agents work on, and their policies.', icon: 'projects', match: ['/repositories'] };
const RULES: NavItem = { id: 'rules', to: '/links', label: 'Project rules', description: 'Links between platforms, scoped settings and AI routing.', icon: 'rules', match: ['/links', '/scopes', '/routing'] };
// /playbooks already belongs to Studio; Labs owns the rest so two entries never light up at once.
const LABS: NavItem = { id: 'labs', to: '/labs', label: 'Labs', description: 'Operational consoles: releases, capacity, governance, safety, quality, time travel, docs and playbooks.', icon: 'labs', match: ['/labs', ...LAB_CONSOLE_PATHS.filter((path) => path !== STUDIO.to)] };
const SETTINGS: NavItem = { id: 'settings', to: '/settings', label: 'Settings', description: 'Platform behaviour: web access, approvals, assistant, limits. Each shows where its value comes from.', icon: 'settings', match: ['/settings'] };
const PEOPLE: NavItem = { id: 'people', to: '/access', label: 'People', description: 'Who can sign in, their roles and API tokens.', icon: 'people', match: ['/access'] };
const integrations = (isAdmin: boolean): NavItem => ({
    id: 'integrations',
    to: isAdmin ? '/plugins' : '/bot',
    label: 'Integrations',
    description: 'What is connected: code hosts, AI providers, notifications, knowledge, extensions and MCP servers.',
    icon: 'integrations',
    match: ['/plugins', '/bot', '/mcp', '/extensions'],
});

/** The sidebar for this person, in reading order: daily work first, setup and administration last. */
export function navSections({ isAdmin, setup }: NavContext): NavSection[] {
    if (setup) return [{ title: 'Setup', items: [integrations(false)] }];
    const sections: NavSection[] = [
        { title: null, items: [ASSISTANT, JOBS] },
        { title: 'Work', items: [REVIEWS, BOARD, DELIVERY, RUNBOOKS, ACTIVITY, COMPARE] },
        { title: 'Context', items: [KNOWLEDGE, ENVIRONMENTS] },
        { title: 'Inbox', items: [isAdmin ? INBOX : MY_REQUESTS] },
        { title: 'Setup', items: [integrations(isAdmin), STUDIO, PROJECTS, RULES, LABS, SETTINGS] },
    ];
    if (isAdmin) sections.push({ title: 'Admin', items: [AUDIT, PEOPLE] });
    return sections;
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
}
export interface TabGroup {
    id: 'inbox' | 'integrations' | 'rules';
    title: string;
    tabs: TabDef[];
}

export const INTEGRATION_KINDS = ['connections', 'ai', 'notifications', 'knowledge', 'extensions'] as const;
export type IntegrationKind = (typeof INTEGRATION_KINDS)[number];

const GROUPS: TabGroup[] = [
    {
        id: 'inbox',
        title: 'Inbox',
        tabs: [
            { id: 'approvals', label: 'Repository access', to: '/approvals', description: 'Repositories an agent asked to use.', badge: 'approvals', adminOnly: true },
            { id: 'requests', label: 'Agent requests', to: '/requests', description: 'Web access, budget, credentials and approvals agents asked for.', badge: 'requests' },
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
    group: TabGroup['id'];
    title: string;
    tabs: TabDef[];
    activeId: string | null;
}

const kindOf = (search: string): string | null => new URLSearchParams(search).get('kind');

/** The tab bar for a page (the tabs this person may see, and the current one), or null when the page stands alone. */
export function tabsFor(pathname: string, search: string, isAdmin: boolean): ResolvedTabs | null {
    for (const group of GROUPS) {
        const owns = group.tabs.some((tab) => pathname === tab.to || pathname.startsWith(`${tab.to}/`));
        if (!owns) continue;
        const tabs = group.tabs.filter((tab) => isAdmin || !tab.adminOnly);
        if (tabs.length < 2) return null;
        let activeId: string | null;
        if (pathname.startsWith('/plugins')) {
            const kind = kindOf(search);
            activeId = kind === 'connections' ? 'connections' : kind === 'extensions' ? 'extensions' : (tabs.find((tab) => tab.search?.kind === kind && kind)?.id ?? 'overview');
        } else {
            activeId = tabs.find((tab) => !tab.search && (pathname === tab.to || pathname.startsWith(`${tab.to}/`)))?.id ?? null;
        }
        return { group: group.id, title: group.title, tabs, activeId };
    }
    return null;
}
