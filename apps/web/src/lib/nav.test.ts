import { describe, expect, it } from 'vitest';
import { isActive, navSections, tabsFor } from './nav';

const labels = (isAdmin: boolean) => navSections({ isAdmin, setup: false }).flatMap((s) => s.items.map((i) => i.label));

describe('navSections', () => {
    it('groups an administrator\'s sidebar into a few plain sections', () => {
        const sections = navSections({ isAdmin: true, setup: false });
        expect(sections.map((s) => s.title)).toEqual([null, 'Work', 'Context', 'Inbox', 'Setup', 'Admin']);
        expect(labels(true)).toEqual(['Assistant', 'Jobs', 'Reviews', 'Delivery', 'Activity', 'Knowledge', 'Environments', 'Inbox', 'Integrations', 'Studio', 'Projects', 'Project rules', 'Labs', 'Settings', 'Audit', 'People']);
    });
    it('keeps one entry per destination and per id', () => {
        for (const admin of [true, false]) {
            const items = navSections({ isAdmin: admin, setup: false }).flatMap((s) => s.items);
            expect(new Set(items.map((item) => item.id)).size).toBe(items.length);
        }
    });
    it('no longer repeats board, runbooks or job comparison in the sidebar', () => {
        expect(labels(true)).not.toContain('Board');
        expect(labels(true)).not.toContain('Runbooks');
        expect(labels(true)).not.toContain('Compare jobs');
    });
    it('gives everyone a description for the tooltip', () => {
        for (const admin of [true, false]) for (const item of navSections({ isAdmin: admin, setup: false }).flatMap((s) => s.items)) expect(item.description.length).toBeGreaterThan(10);
    });
    it('hides admin pages from members and sends integrations to the platforms page', () => {
        const items = navSections({ isAdmin: false, setup: false }).flatMap((s) => s.items);
        expect(items.map((i) => i.label)).not.toContain('People');
        expect(items.find((i) => i.id === 'integrations')?.to).toBe('/bot');
        expect(items.find((i) => i.id === 'requests')?.to).toBe('/requests');
    });
    it('shows only the platform setup in setup mode', () => {
        const items = navSections({ isAdmin: false, setup: true }).flatMap((s) => s.items);
        expect(items.map((i) => i.to)).toEqual(['/bot']);
    });
});

describe('isActive', () => {
    const sections = navSections({ isAdmin: true, setup: false });
    const byId = (id: string) => sections.flatMap((s) => s.items).find((item) => item.id === id)!;
    const jobs = byId('jobs');
    const integrations = byId('integrations');

    it('matches jobs on /, /jobs/* and the board', () => {
        expect(isActive(jobs, '/')).toBe(true);
        expect(isActive(jobs, '/jobs/12')).toBe(true);
        expect(isActive(jobs, '/board')).toBe(true);
        expect(isActive(jobs, '/knowledge')).toBe(false);
    });
    it('keeps the integrations entry current on its sibling pages', () => {
        for (const path of ['/plugins', '/bot', '/mcp', '/extensions']) expect(isActive(integrations, path)).toBe(true);
        expect(isActive(integrations, '/pluginsx')).toBe(false);
    });
    it('keeps Labs current on the hub and on the operational consoles it links', () => {
        const labs = byId('labs');
        for (const path of ['/labs', '/capacity', '/governance', '/safety', '/quality', '/tool-catalog', '/workflow-runs']) expect(isActive(labs, path)).toBe(true);
        expect(isActive(labs, '/labsx')).toBe(false);
    });
    it('leaves the pages that moved elsewhere to their new owner', () => {
        expect(isActive(byId('studio'), '/playbooks')).toBe(true);
        expect(isActive(byId('studio'), '/runbooks')).toBe(true);
        expect(isActive(byId('delivery'), '/delivery')).toBe(true);
        // Releases center, time travel and agent docs stay reachable but no longer own a sidebar entry.
        for (const path of ['/releases-center', '/time-travel', '/agent-docs'])
            expect(sections.flatMap((s) => s.items).some((item) => isActive(item, path))).toBe(false);
        // Labs and Studio never light up at once.
        expect(isActive(byId('labs'), '/workflow-runs')).toBe(true);
        expect(isActive(byId('studio'), '/workflow-runs')).toBe(false);
    });
});

describe('tabsFor', () => {
    it('shares the inbox tabs across its three pages', () => {
        for (const path of ['/approvals', '/requests', '/access']) expect(tabsFor(path, '', true)?.tabs.map((t) => t.id)).toEqual(['approvals', 'requests', 'access']);
        expect(tabsFor('/requests', '', true)?.activeId).toBe('requests');
    });
    it('shows no tab bar when a member would see a single tab', () => {
        expect(tabsFor('/requests', '', false)).toBeNull();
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
    it('leaves members with the pages they may open', () => {
        expect(tabsFor('/bot', '', false)?.tabs.map((t) => t.id)).toEqual(['connections', 'extensions']);
    });
    it('is absent on standalone pages', () => {
        expect(tabsFor('/knowledge', '', true)).toBeNull();
        expect(tabsFor('/', '', true)).toBeNull();
        expect(tabsFor('/board', '', true)).toBeNull();
    });
});
