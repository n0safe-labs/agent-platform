import { describe, expect, it, vi } from 'vitest';
import { JiraClient } from './jira.client';
import {
    jiraTicketAssets,
    syncMirroredTicketAssets,
    type TicketAssets,
    type TicketSyncRegistry,
} from './ticket-assets';

interface AssetState {
    attachments: Array<{ id: string; name: string; url: string; contentType: string | null; size: number | null }>;
    links: Array<{ title: string; url: string }>;
}

/** A ticket platform whose writes change what the next list() sees, like the real ones. */
function fakeSide(initial: Partial<AssetState> = {}) {
    const state: AssetState = { attachments: initial.attachments ?? [], links: initial.links ?? [] };
    const facet: TicketAssets = {
        list: async () => ({ attachments: [...state.attachments], links: [...state.links] }),
        download: async (attachment) => ({ bytes: new Uint8Array([1, 2, 3]), contentType: attachment.contentType ?? 'application/octet-stream', name: attachment.name }),
        upload: async (_scope, _number, file) => {
            const url = `https://files.test/${file.name}`;
            state.attachments.push({ id: url, name: file.name, url, contentType: file.contentType, size: file.bytes.length });
            return { url };
        },
        link: async (_scope, _number, link) => {
            state.links.push(link);
            return { url: link.url };
        },
    };
    return { state, facet };
}

const record = {
    platform: 'jira',
    scope: 'PROJ',
    number: 12,
    ref: 'PROJ-12',
    targetPlatform: 'gitlab',
    targetScope: 'grp/app',
    targetNumber: 3,
    targetRef: 'grp/app#3',
};

function setup() {
    const jira = fakeSide({ attachments: [{ id: 'a1', name: 'spec.pdf', url: 'https://jira.test/spec.pdf', contentType: 'application/pdf', size: 12 }], links: [{ title: 'Spec', url: 'https://docs.test/spec' }] });
    const gitlab = fakeSide({ attachments: [{ id: 'b1', name: 'shot.png', url: 'https://gl.test/uploads/shot.png', contentType: 'image/png', size: 30 }], links: [{ title: 'Design', url: 'https://figma.test/file' }] });
    const stores = new Map<string, unknown>([['ticket-mirror:PROJ:12', record]]);
    const registry: TicketSyncRegistry = {
        context: async () => ({
            store: { get: async <T>(key: string) => (stores.get(key) as T | undefined) ?? null },
            logger: { warn: () => undefined },
        }),
        get: (id) => ({ plugin: id === 'jira' ? { ticketAssets: jira.facet } : id === 'gitlab' ? { ticketAssets: gitlab.facet } : {} }),
    };
    return { registry, jira, gitlab };
}

describe('mirrored ticket attachments and links', () => {
    it('previews both directions without writing anything', async () => {
        const { registry, jira, gitlab } = setup();
        const report = await syncMirroredTicketAssets(registry, { platform: 'jira', scope: 'PROJ', number: 12, dryRun: true });
        expect(report).toMatchObject({ ok: true, mirrored: true, supported: true });
        expect(report.copied.map((entry) => entry.name).sort()).toEqual(['shot.png', 'spec.pdf']);
        expect(report.linked.map((entry) => entry.url).sort()).toEqual(['https://docs.test/spec', 'https://figma.test/file']);
        expect(jira.state.attachments).toHaveLength(1);
        expect(gitlab.state.attachments).toHaveLength(1);
    });

    it('copies both ways, then finds nothing left to do on the next run', async () => {
        const { registry, jira, gitlab } = setup();
        const first = await syncMirroredTicketAssets(registry, { platform: 'jira', scope: 'PROJ', number: 12 });
        expect(first.copied).toHaveLength(2);
        expect(first.linked).toHaveLength(2);
        expect(jira.state.attachments.map((attachment) => attachment.name).sort()).toEqual(['shot.png', 'spec.pdf']);
        expect(gitlab.state.attachments.map((attachment) => attachment.name).sort()).toEqual(['shot.png', 'spec.pdf']);
        expect(jira.state.links.map((link) => link.url).sort()).toEqual(['https://docs.test/spec', 'https://figma.test/file']);
        expect(gitlab.state.links.map((link) => link.url).sort()).toEqual(['https://docs.test/spec', 'https://figma.test/file']);

        const second = await syncMirroredTicketAssets(registry, { platform: 'jira', scope: 'PROJ', number: 12 });
        expect(second.copied).toEqual([]);
        expect(second.linked).toEqual([]);
        expect(second.notes.join(' ')).toContain('already carry');
    });

    it('works from the mirror side too, and says when there is no mirror or no asset support', async () => {
        const { registry } = setup();
        const fromMirror = await syncMirroredTicketAssets(
            {
                ...registry,
                context: async () => ({
                    store: { get: async <T>(key: string) => (key === 'ticket-mirror:grp/app:3' ? (record as unknown as T) : null) },
                    logger: { warn: () => undefined },
                }),
            },
            { platform: 'gitlab', scope: 'grp/app', number: 3, dryRun: true },
        );
        expect(fromMirror.mirrored).toBe(true);
        expect(fromMirror.copied).toHaveLength(2);

        const noMirror = await syncMirroredTicketAssets(registry, { platform: 'jira', scope: 'PROJ', number: 99 });
        expect(noMirror).toMatchObject({ mirrored: false, copied: [], linked: [] });
        expect(noMirror.notes[0]).toContain('create the mirror');

        const unsupported = await syncMirroredTicketAssets(
            { ...registry, get: (id) => ({ plugin: id === 'jira' ? { ticketAssets: fakeSide().facet } : {} }) },
            { platform: 'jira', scope: 'PROJ', number: 12 },
        );
        expect(unsupported).toMatchObject({ mirrored: true, supported: false });
    });
});

describe('Jira attachment and link facet', () => {
    it('lists attachments and remote links as the sync understands them', async () => {
        const calls: string[] = [];
        const fetchImpl = vi.fn(async (input: string) => {
            const url = new URL(String(input));
            calls.push(url.pathname + url.search);
            if (url.pathname.endsWith('/remotelink')) return new Response(JSON.stringify([{ id: 1, object: { url: 'https://docs.test/spec', title: 'Spec' } }]), { headers: { 'content-type': 'application/json' } });
            return new Response(JSON.stringify({ fields: { attachment: [{ id: '9', filename: 'spec.pdf', mimeType: 'application/pdf', size: 12, content: 'https://acme.atlassian.net/secure/attachment/9/spec.pdf' }] } }), { headers: { 'content-type': 'application/json' } });
        }) as unknown as typeof fetch;
        const assets = jiraTicketAssets(async () => new JiraClient({ siteUrl: 'https://acme.atlassian.net', email: 'bot@acme.com', apiToken: 'tok', webhookSecret: 'x' }, fetchImpl));
        expect(await assets.list('PROJ', 12)).toEqual({
            attachments: [{ id: '9', name: 'spec.pdf', url: 'https://acme.atlassian.net/secure/attachment/9/spec.pdf', contentType: 'application/pdf', size: 12 }],
            links: [{ title: 'Spec', url: 'https://docs.test/spec' }],
        });
        expect(calls).toContain('/rest/api/3/issue/PROJ-12?fields=attachment');
    });

    it('adds a remote link instead of re-uploading a link', async () => {
        const posted: unknown[] = [];
        const fetchImpl = vi.fn(async (_input: string, init: RequestInit = {}) => {
            posted.push(init.body ? JSON.parse(String(init.body)) : null);
            return new Response(JSON.stringify({ id: 1 }), { headers: { 'content-type': 'application/json' } });
        }) as unknown as typeof fetch;
        const assets = jiraTicketAssets(async () => new JiraClient({ siteUrl: 'https://acme.atlassian.net', email: 'bot@acme.com', apiToken: 'tok', webhookSecret: 'x' }, fetchImpl));
        await assets.link('PROJ', 12, { title: 'Spec', url: 'https://docs.test/spec' });
        expect(posted[0]).toEqual({ object: { url: 'https://docs.test/spec', title: 'Spec' } });
    });
});
