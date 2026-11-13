import { describe, expect, it } from 'vitest';
import { agentCapabilities, countStatuses, filterEntries, missingSettings, nextStep, primaryActionOf, statusOf, whatItGives, type Entry, type PluginLike } from './integrations';

const base = { enabled: true, provides: [] as string[], fields: [], values: {}, secrets: {} };
const make = (over: Partial<PluginLike> & { id: string; kind: PluginLike['kind'] }): PluginLike => ({ name: over.id, ...base, ...over });
const entry = (plugin: PluginLike, extra?: Parameters<typeof statusOf>[1]): Entry => ({ plugin, status: statusOf(plugin, extra) });

describe('missingSettings', () => {
    it('names required settings with no value, counting stored secrets as set', () => {
        const plugin = make({
            id: 'p',
            kind: 'agent-provider',
            fields: [
                { key: 'url', label: 'Address', type: 'url', required: true },
                { key: 'key', label: 'API key', type: 'secret', required: true },
                { key: 'opt', label: 'Optional', type: 'text' },
            ],
            values: { url: ' ' },
            secrets: {},
        });
        expect(missingSettings(plugin)).toEqual(['Address', 'API key']);
        expect(missingSettings({ ...plugin, values: { url: 'http://x' }, secrets: { key: { set: true } } })).toEqual([]);
    });
});

describe('statusOf', () => {
    it('is disabled when off, whatever else is true', () => {
        expect(statusOf(make({ id: 'a', kind: 'notifier', enabled: false })).state).toBe('disabled');
    });
    it('names the missing setting', () => {
        const plugin = make({ id: 'a', kind: 'notifier', fields: [{ key: 'hook', label: 'Webhook URL', type: 'secret', required: true }] });
        expect(statusOf(plugin).label).toBe('Needs setup: Webhook URL');
    });
    it('platforms need their bot connected, then warn, then are healthy', () => {
        const plugin = make({ id: 'gh', kind: 'platform', provides: ['work-source', 'code-host'] });
        expect(statusOf(plugin, { platform: { configured: false, warnings: [] } }).state).toBe('setup');
        expect(statusOf(plugin, { platform: { configured: true, warnings: ['Webhook missing'] } }).state).toBe('attention');
        expect(statusOf(plugin, { platform: { configured: true, warnings: [], bot: { handle: '@bot' } } })).toMatchObject({ state: 'healthy', label: 'Connected & healthy' });
    });
    it('providers: untested, ready, error, and a fresh check wins', () => {
        const plugin = make({ id: 'ai', kind: 'agent-provider' });
        expect(statusOf(plugin).state).toBe('unverified');
        expect(statusOf(plugin, { readiness: { ready: true } }).state).toBe('healthy');
        expect(statusOf(plugin, { readiness: { ready: false, detail: '401' } })).toMatchObject({ state: 'error', label: 'Error: 401' });
        expect(statusOf(plugin, { readiness: { ready: false, detail: '401' }, check: { ready: true } }).state).toBe('healthy');
    });
});

describe('copy helpers', () => {
    it('explains platforms by what they provide', () => {
        expect(whatItGives({ kind: 'platform', provides: ['work-source'] })).toMatch(/^Source of work/);
        expect(whatItGives({ kind: 'platform', provides: ['code-host'] })).toMatch(/^Where code lives/);
        expect(agentCapabilities({ kind: 'platform', provides: ['work-source', 'code-host'] }).map((c) => c.label)).toEqual(['Read tickets', 'Comment & update', 'Read code', 'Push branches & PRs']);
    });
    it('picks one primary action', () => {
        const plugin = make({ id: 'a', kind: 'platform' });
        expect(primaryActionOf(plugin, { state: 'disabled', tone: 'plain', label: '', missing: [] })).toBe('enable');
        expect(primaryActionOf(plugin, { state: 'setup', tone: 'warn', label: '', missing: [] })).toBe('connect');
        expect(primaryActionOf(make({ id: 'b', kind: 'notifier' }), { state: 'error', tone: 'err', label: '', missing: [] })).toBe('fix');
    });
});

describe('nextStep', () => {
    const github = make({ id: 'github', kind: 'platform', provides: ['work-source', 'code-host'] });
    const ai = make({ id: 'ai', kind: 'agent-provider' });
    const connected = () => entry(github, { platform: { configured: true, warnings: [] } });
    it('asks for a source of work first', () => {
        expect(nextStep([])).toMatchObject({ kind: 'required', title: 'Connect a source of work', category: 'connections' });
        expect(nextStep([entry({ ...github, enabled: false })]).title).toBe('Connect a source of work');
    });
    it('finishes a half-connected platform by name', () => {
        expect(nextStep([entry(github, { platform: { configured: false, warnings: [] } })]).title).toBe('Finish connecting github');
    });
    it('then wants an AI provider', () => {
        expect(nextStep([connected()]).title).toBe('Add an AI provider');
        expect(nextStep([connected(), entry({ ...ai, enabled: false })]).title).toBe('Enable ai');
    });
    it('then fixes what is broken, then suggests notifications, then is done', () => {
        const ready = entry(ai, { readiness: { ready: true } });
        const slack = make({ id: 'slack', kind: 'notifier' });
        expect(nextStep([connected(), ready, entry(slack, { check: { ready: false, detail: 'bad token' } })]).kind).toBe('fix');
        expect(nextStep([connected(), ready]).kind).toBe('optional');
        expect(nextStep([connected(), ready, entry(slack, { check: { ready: true } })]).kind).toBe('done');
    });
});

describe('counts and filters', () => {
    const list = [
        entry(make({ id: 'a', kind: 'notifier', enabled: false })),
        entry(make({ id: 'b', kind: 'harness' })),
        entry(make({ id: 'c', kind: 'notifier', fields: [{ key: 'k', label: 'K', type: 'secret', required: true }] })),
    ];
    it('counts by outcome', () => expect(countStatuses(list)).toEqual({ total: 3, healthy: 1, needsAction: 1, disabled: 1 }));
    it('filters by status and text', () => {
        expect(filterEntries(list, '', 'action').map((e) => e.plugin.id)).toEqual(['c']);
        expect(filterEntries(list, '', 'disabled').map((e) => e.plugin.id)).toEqual(['a']);
        expect(filterEntries(list, ' B ', 'all').map((e) => e.plugin.id)).toEqual(['b']);
    });
});
