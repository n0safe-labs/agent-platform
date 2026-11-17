import { describe, expect, it } from 'vitest';
import { isActive, navSections, settingsTabs, tabsFor } from './nav';

const items = (isAdmin: boolean) => navSections({ isAdmin, setup: false }).flatMap((s) => s.items);
const labels = (isAdmin: boolean) => items(isAdmin).map((i) => i.label);
const byId = (id: string, isAdmin = true) => items(isAdmin).find((item) => item.id === id)!;

describe('navSections', () => {
    it('shrinks the sidebar to the four daily surfaces plus one Settings hub', () => {
        expect(labels(true)).toEqual(['Assistant', 'Jobs', 'Inbox', 'Delivery', 'Settings']);
        expect(items(true)).toHaveLength(5);
        expect(navSections({ isAdmin: true, setup: false }).map((s) => s.title)).toEqual([null]);
    });
    it('keeps one entry per id and per destination', () => {
        for (const admin of [true, false]) {
            const current = items(admin);
            expect(new Set(current.map((item) => item.id)).size).toBe(current.length);
            expect(new Set(current.map((item) => item.to)).size).toBe(current.length);
        }
    });
    it('keeps retired top-level entries out of the sidebar and inside Settings', () => {
        for (const label of ['Reviews', 'Activity', 'Knowledge', 'Environments', 'Studio', 'Labs', 'Projects', 'Project rules', 'Board', 'Runbooks']) expect(labels(true)).not.toContain(label);
        expect(settingsTabs('/playbooks', true)?.activeId).toBe('studio');
        expect(settingsTabs('/labs', true)?.activeId).toBe('labs');
        expect(settingsTabs('/repositories', true)?.activeId).toBe('projects');
    });
    it('gives everyone a description for the tooltip', () => {
        for (const admin of [true, false]) for (const item of items(admin)) expect(item.description.length).toBeGreaterThan(10);
    });
    it('hides admin pages from members and sends them to their own inbox', () => {
        expect(byId('inbox', false).to).toBe('/requests');
        expect(byId('inbox', true).to).toBe('/approvals');
        expect(settingsTabs('/access', false)).toBeNull();
        expect(settingsTabs('/audit', false)).toBeNull();
        expect(settingsTabs('/access', true)?.activeId).toBe('people');
        expect(settingsTabs('/audit', true)?.activeId).toBe('audit');
        expect(settingsTabs('/plugins', false)?.tabs.map((tab) => tab.id)).not.toContain('people');
    });
    it('shows only the platform setup in setup mode', () => {
        const sections = navSections({ isAdmin: false, setup: true });
        expect(sections.map((s) => s.title)).toEqual(['Setup']);
        expect(sections.flatMap((s) => s.items).map((i) => i.to)).toEqual(['/bot']);
    });
});

describe('isActive', () => {
    it('matches Jobs on the list, single jobs, the board and reviews', () => {
        const jobs = byId('jobs');
        for (const path of ['/', '/jobs', '/jobs/12', '/board', '/reviews']) expect(isActive(jobs, path)).toBe(true);
        for (const path of ['/knowledge', '/settings', '/requests', '/playbooks']) expect(isActive(jobs, path)).toBe(false);
    });
    it('keeps Inbox current on approvals, requests and notifications', () => {
        const inbox = byId('inbox');
        for (const path of ['/approvals', '/requests', '/notifications']) expect(isActive(inbox, path)).toBe(true);
        expect(isActive(inbox, '/notificationsx')).toBe(false);
        expect(isActive(inbox, '/access')).toBe(false);
    });
    it('keeps Settings current on every page the hub owns', () => {
        const settings = byId('settings');
        for (const path of ['/settings', '/plugins', '/bot', '/mcp', '/extensions', '/playbooks', '/runbooks', '/repositories', '/links', '/scopes', '/routing', '/labs', '/capacity', '/governance', '/safety', '/quality', '/tool-catalog', '/workflow-runs', '/access', '/audit'])
            expect(isActive(settings, path)).toBe(true);
        expect(isActive(settings, '/settingsx')).toBe(false);
        for (const path of ['/', '/chat', '/delivery', '/reviews']) expect(isActive(settings, path)).toBe(false);
    });
    it('leaves the daily surfaces to themselves', () => {
        expect(isActive(byId('delivery'), '/delivery')).toBe(true);
        expect(isActive(byId('delivery'), '/reviews')).toBe(false);
        expect(isActive(byId('assistant'), '/chat')).toBe(true);
        // Releases center, time travel and agent docs stay reachable but own no sidebar entry.
        for (const path of ['/releases-center', '/time-travel', '/agent-docs']) expect(items(true).some((item) => isActive(item, path))).toBe(false);
    });
});

describe('tabsFor', () => {
    it('shares the inbox tabs across its pages, with notifications for everyone', () => {
        expect(tabsFor('/requests', '', true)?.tabs.map((t) => t.id)).toEqual(['approvals', 'requests', 'notifications', 'access']);
        expect(tabsFor('/notifications', '', true)?.activeId).toBe('notifications');
        expect(tabsFor('/requests', '', true)?.activeId).toBe('requests');
        expect(tabsFor('/approvals', '', true)?.activeId).toBe('approvals');
    });
    it('keeps admin queues out of a member tab bar and shows no bar on a page they cannot open', () => {
        expect(tabsFor('/requests', '', false)?.tabs.map((t) => t.id)).toEqual(['requests', 'notifications']);
        expect(tabsFor('/approvals', '', false)).toBeNull();
    });
    it('keeps Reviews reachable from the Jobs tabs', () => {
        expect(tabsFor('/', '', true)?.tabs.map((t) => t.id)).toEqual(['jobs', 'board', 'reviews']);
        expect(tabsFor('/', '', true)?.activeId).toBe('jobs');
        expect(tabsFor('/jobs/12', '', true)?.activeId).toBe('jobs');
        expect(tabsFor('/board', '', true)?.activeId).toBe('board');
        expect(tabsFor('/reviews', '', true)?.activeId).toBe('reviews');
    });
    it('shares project rules between links, scopes and routing', () => {
        expect(tabsFor('/routing', '', false)?.tabs.map((t) => t.id)).toEqual(['links', 'scopes', 'routing']);
        expect(tabsFor('/scopes', '', true)?.activeId).toBe('scopes');
    });
    it('tells the integration tabs apart by the kind in the query', () => {
        expect(tabsFor('/plugins', '', true)?.activeId).toBe('overview');
        expect(tabsFor('/plugins', '?kind=ai', true)?.activeId).toBe('ai');
        expect(tabsFor('/plugins', '?kind=knowledge', true)?.activeId).toBe('knowledge');
        expect(tabsFor('/bot', '', true)?.activeId).toBe('connections');
        expect(tabsFor('/mcp', '', true)?.activeId).toBe('mcp');
    });
    it('leaves members with the integration pages they may open', () => {
        expect(tabsFor('/bot', '', false)?.tabs.map((t) => t.id)).toEqual(['connections', 'extensions']);
    });
    it('is absent on pages that stand alone', () => {
        for (const path of ['/knowledge', '/chat', '/delivery', '/runbooks']) expect(tabsFor(path, '', true)).toBeNull();
    });
});

describe('settingsTabs', () => {
    it('groups every settings page behind one hub with a clear active tab', () => {
        expect(settingsTabs('/settings', true)?.activeId).toBe('platform');
        for (const path of ['/plugins', '/bot', '/mcp', '/extensions']) expect(settingsTabs(path, true)?.activeId).toBe('integrations');
        for (const path of ['/playbooks', '/runbooks']) expect(settingsTabs(path, true)?.activeId).toBe('studio');
        expect(settingsTabs('/scopes', true)?.activeId).toBe('rules');
        for (const path of ['/labs', '/capacity', '/workflow-runs']) expect(settingsTabs(path, true)?.activeId).toBe('labs');
    });
    it('names the eight hub groups for an administrator', () => {
        expect(settingsTabs('/settings', true)?.tabs.map((t) => t.id)).toEqual(['integrations', 'studio', 'projects', 'rules', 'labs', 'platform', 'people', 'audit']);
    });
    it('stays off the daily surfaces', () => {
        for (const path of ['/', '/chat', '/jobs/12', '/approvals', '/requests', '/notifications', '/delivery', '/reviews']) expect(settingsTabs(path, true)).toBeNull();
    });
});
