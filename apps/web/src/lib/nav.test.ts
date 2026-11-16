import { describe, expect, it } from 'vitest';
import { isActive, navSections, tabsFor } from './nav';

describe('navSections', () => {
    it('groups an administrator\'s sidebar into a few plain sections', () => {
        const sections = navSections({ isAdmin: true, setup: false });
        expect(sections.map((s) => s.title)).toEqual([null, 'Work', 'Context', 'Inbox', 'Setup', 'Admin']);
        expect(sections.flatMap((s) => s.items.map((i) => i.label))).toEqual(['Assistant', 'Jobs', 'Reviews', 'Board', 'Delivery', 'Runbooks', 'Activity', 'Compare jobs', 'Knowledge', 'Environments', 'Inbox', 'Integrations', 'Studio', 'Projects', 'Project rules', 'Labs', 'Settings', 'Audit', 'People']);
    });
    it('gives everyone a description for the tooltip', () => {
        for (const admin of [true, false]) for (const item of navSections({ isAdmin: admin, setup: false }).flatMap((s) => s.items)) expect(item.description.length).toBeGreaterThan(10);
    });
    it('hides admin pages from members and sends integrations to the platforms page', () => {
        const items = navSections({ isAdmin: false, setup: false }).flatMap((s) => s.items);
        expect(items.map((i) => i.label)).not.toContain('People');
        expect(items.find((i) => i.id === 'integrations')?.to).toBe('/bot');
        expect(items.find((i) => i.id === 'inbox')?.to).toBe('/requests');
    });
    it('shows only the platform setup in setup mode', () => {
        const items = navSections({ isAdmin: false, setup: true }).flatMap((s) => s.items);
        expect(items.map((i) => i.to)).toEqual(['/bot']);
    });
});

describe('isActive', () => {
    const [jobs, integrations] = [navSections({ isAdmin: true, setup: false })[0].items[1], navSections({ isAdmin: true, setup: false })[4].items[0]];
    it('matches jobs on / and /jobs/*, not everything', () => {
        expect(isActive(jobs, '/')).toBe(true);
        expect(isActive(jobs, '/jobs/12')).toBe(true);
        expect(isActive(jobs, '/knowledge')).toBe(false);
    });
    it('keeps the integrations entry current on its sibling pages', () => {
        for (const path of ['/plugins', '/bot', '/mcp', '/extensions']) expect(isActive(integrations, path)).toBe(true);
        expect(isActive(integrations, '/pluginsx')).toBe(false);
    });
    it('keeps Labs current on the hub and on the consoles it links', () => {
        const labs = navSections({ isAdmin: true, setup: false })[4].items.find((item) => item.id === 'labs');
        expect(labs).toBeDefined();
        for (const path of ['/labs', '/releases-center', '/capacity']) expect(isActive(labs!, path)).toBe(true);
        expect(isActive(labs!, '/labsx')).toBe(false);
        // Playbooks is Studio's page; Labs must not light up there too.
        expect(isActive(labs!, '/playbooks')).toBe(false);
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
    });
});
