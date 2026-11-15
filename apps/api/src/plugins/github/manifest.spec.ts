import { describe, expect, it } from 'vitest';
import { appSettingsUrl, buildAppManifest, DEFAULT_APP_EVENTS, DEFAULT_APP_PERMISSIONS, installUrl, manifestActionUrl, parseAppRef } from './manifest';

describe('buildAppManifest', () => {
    const manifest = buildAppManifest({
        name: 'my-agent',
        url: 'https://agent.example.com',
        redirectUrl: 'https://agent.example.com/agent-github/manifest/callback',
        webhookUrl: 'https://agent.example.com/webhooks/github',
    });

    it('requests the events the platform reacts to', () => {
        for (const event of ['issues', 'issue_comment', 'pull_request']) {
            expect(manifest.default_events).toContain(event);
        }
        expect(manifest.default_events).toEqual(DEFAULT_APP_EVENTS);
    });

    it('requests write access to issues, PRs and contents', () => {
        expect(manifest.default_permissions.issues).toBe('write');
        expect(manifest.default_permissions.pull_requests).toBe('write');
        expect(manifest.default_permissions.contents).toBe('write');
    });

    it('declares the webhook it was given, and none when there is no public address (GitHub refuses localhost)', () => {
        expect(manifest.hook_attributes).toEqual({ url: 'https://agent.example.com/webhooks/github', active: true });
        const bare = buildAppManifest({ name: 'n', url: 'https://agent.example.com', redirectUrl: 'https://agent.example.com/cb' });
        expect(bare).not.toHaveProperty('hook_attributes');
        // Events stay subscribed even without a public hook: the hook URL can be added later.
        expect(bare.default_events).toEqual(DEFAULT_APP_EVENTS);
        const local = buildAppManifest({ name: 'n', url: 'http://localhost:3000', redirectUrl: 'http://localhost:3005/cb', webhookUrl: 'http://localhost:3005/webhooks/github' });
        expect(local).not.toHaveProperty('hook_attributes');
    });
});

describe('manifest/install URLs', () => {
    it('builds personal and organization manifest actions', () => {
        expect(manifestActionUrl('https://github.com')).toBe('https://github.com/settings/apps/new');
        expect(manifestActionUrl('https://github.com/', 'acme')).toBe(
            'https://github.com/organizations/acme/settings/apps/new',
        );
    });

    it('carries the state in the action URL so GitHub returns it on the redirect (regression: "Missing code or state")', () => {
        expect(manifestActionUrl('https://github.com', null, 'abc-123_XYZ')).toBe('https://github.com/settings/apps/new?state=abc-123_XYZ');
        expect(manifestActionUrl('https://github.com', 'acme', 'a b&c')).toBe('https://github.com/organizations/acme/settings/apps/new?state=a%20b%26c');
    });

    it('refuses an organization name that could alter the path', () => {
        for (const bad of ['../x', 'a/b', 'a?b', 'a#b', '-x', 'x'.repeat(40)]) {
            expect(() => manifestActionUrl('https://github.com', bad, 's'), bad).toThrow();
        }
    });

    it('builds the install URL', () => {
        expect(installUrl('https://github.com', 'my-agent')).toBe('https://github.com/apps/my-agent/installations/new');
    });
});

describe('manifest validity (rules enforced by github.com)', () => {
    // Events GitHub sends to every App; listing them in a manifest is an error.
    const ALWAYS_DELIVERED = ['installation', 'installation_repositories', 'ping', 'github_app_authorization', 'meta'];
    // Permission that must be granted for each subscribable event we use.
    const REQUIRED_PERMISSION: Record<string, string[]> = {
        issues: ['issues'],
        issue_comment: ['issues', 'pull_requests'],
        pull_request: ['pull_requests'],
        pull_request_review: ['pull_requests'],
        pull_request_review_comment: ['pull_requests'],
    };

    it('never lists events GitHub delivers automatically', () => {
        for (const event of DEFAULT_APP_EVENTS) expect(ALWAYS_DELIVERED).not.toContain(event);
    });

    it('only subscribes to events its granted permissions allow', () => {
        for (const event of DEFAULT_APP_EVENTS) {
            const needs = REQUIRED_PERMISSION[event];
            expect(needs, `unknown event ${event}: add its permission rule`).toBeDefined();
            expect(needs.some((permission) => DEFAULT_APP_PERMISSIONS[permission]), event).toBe(true);
        }
    });

    it('the built manifest carries exactly those events', () => {
        const manifest = buildAppManifest({ name: 'n', url: 'http://u', redirectUrl: 'http://u/cb', webhookUrl: 'https://bot.example.com/webhooks/github' });
        expect(manifest.default_events).toEqual([...DEFAULT_APP_EVENTS]);
    });
});

describe('onboarding URLs', () => {
    it('sets the setup URL (where GitHub sends people after installing) and re-runs it on update', () => {
        const manifest = buildAppManifest({ name: 'n', url: 'http://u', redirectUrl: 'http://u/cb', setupUrl: 'http://u/installed' });
        expect(manifest.setup_url).toBe('http://u/installed');
        expect(manifest.setup_on_update).toBe(true);
        expect(buildAppManifest({ name: 'n', url: 'http://u', redirectUrl: 'http://u/cb' })).not.toHaveProperty('setup_url');
    });
    it('adds the optional Projects permission only when requested', () => {
        expect(buildAppManifest({ name: 'n', url: 'http://u', redirectUrl: 'http://u/cb', withProjects: true }).default_permissions).toMatchObject({ organization_projects: 'read' });
        expect(buildAppManifest({ name: 'n', url: 'http://u', redirectUrl: 'http://u/cb' }).default_permissions).not.toHaveProperty('organization_projects');
    });
});

describe('parseAppRef', () => {
    it.each([
        ['atlas', 'atlas'],
        ['  Atlas ', 'atlas'],
        ['@atlas', 'atlas'],
        ['https://github.com/apps/atlas', 'atlas'],
        ['github.com/apps/atlas/installations/new', 'atlas'],
        ['https://github.com/settings/apps/atlas', 'atlas'],
        ['https://github.com/settings/apps/atlas/advanced', 'atlas'],
        ['https://github.com/organizations/acme/settings/apps/atlas', 'atlas'],
        ['https://ghe.example.com/apps/my-bot', 'my-bot'],
    ])('%j -> %j', (ref, slug) => expect(parseAppRef(ref)).toBe(slug));

    it.each(['', '   ', 'two words', '-lead', 'a'.repeat(40), 'https://github.com/acme/repo', 'https://github.com/settings/profile', 'https://github.com/apps/', '../etc/passwd'])('%j is not an App reference', (ref) => {
        expect(parseAppRef(ref)).toBeNull();
    });
});

describe('appSettingsUrl', () => {
    it('personal and organization settings pages', () => {
        expect(appSettingsUrl('https://github.com/', 'atlas', { login: 'alice', type: 'User' })).toBe('https://github.com/settings/apps/atlas');
        expect(appSettingsUrl('https://github.com', 'atlas', null)).toBe('https://github.com/settings/apps/atlas');
        expect(appSettingsUrl('https://github.com', 'atlas', { login: 'acme', type: 'Organization' })).toBe('https://github.com/organizations/acme/settings/apps/atlas');
    });
});
