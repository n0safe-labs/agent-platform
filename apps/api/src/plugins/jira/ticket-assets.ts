import type { JiraClient } from './jira.client';

/** A file or an external link on a ticket, in the shape the mirror sync moves between platforms. */
export interface TicketAttachment {
    id: string;
    name: string;
    url: string;
    contentType: string | null;
    size: number | null;
}

export interface TicketLink {
    title: string;
    url: string;
}

/**
 * What a ticket platform must expose to take part in the mirror sync. Structural on purpose: the sync asks the plugin
 * registry for it and never imports another plugin.
 */
export interface TicketAssets {
    list(scope: string, number: number): Promise<{ attachments: TicketAttachment[]; links: TicketLink[] }>;
    download(attachment: TicketAttachment): Promise<{ bytes: Uint8Array; contentType: string; name: string }>;
    upload(scope: string, number: number, file: { name: string; contentType: string; bytes: Uint8Array }): Promise<{ url: string } | null>;
    link(scope: string, number: number, link: TicketLink): Promise<{ url: string } | null>;
}

/** The record the mirror flow stores on both tickets (same key shape used by the code-host controller). */
export interface TicketMirrorRecord {
    platform: string;
    scope: string;
    number: number;
    ref: string;
    targetPlatform: string;
    targetScope: string;
    targetNumber: number;
    targetRef: string;
}

export interface TicketAssetSyncInput {
    platform: string;
    scope: string;
    number: number;
    /** Preview only: report what would move, without writing anything. */
    dryRun?: boolean;
}

export interface TicketAssetSyncReport {
    ok: boolean;
    mirrored: boolean;
    supported: boolean;
    copied: Array<{ name: string; from: string; to: string | null }>;
    linked: Array<{ title: string; url: string; to: string }>;
    skipped: string[];
    notes: string[];
}

/** The two registry calls the sync needs; keeps this file free of Nest and of the plugin registry's concrete type. */
export interface TicketSyncRegistry {
    context(id: string): Promise<{ store: { get<T>(key: string): Promise<T | null> }; logger: { warn(message: string): void } }>;
    get(id: string): { plugin: unknown } | undefined;
}

const MAX_ATTACHMENTS = 10;
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const mirrorKey = (scope: string, number: number) => `ticket-mirror:${scope}:${number}`;
const sideRef = (side: { platform: string; scope: string; number: number }) => `${side.platform}:${side.scope}#${side.number}`;

const facetOf = (registry: TicketSyncRegistry, platform: string): TicketAssets | null => {
    const plugin = registry.get(platform)?.plugin as { ticketAssets?: TicketAssets } | undefined;
    return plugin?.ticketAssets ?? null;
};

const normaliseUrl = (url: string): string => {
    try {
        const parsed = new URL(url);
        return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '').toLowerCase();
    } catch {
        return url.toLowerCase();
    }
};

const attachmentKey = (attachment: { name: string }): string => attachment.name.trim().toLowerCase();

/** Jira attachments and web links `object` entries, behind the sync's structural facet. */
export function jiraTicketAssets(client: () => Promise<JiraClient>): TicketAssets {
    return {
        list: async (scope, number) => {
            const api = await client();
            const key = `${scope}-${number}`;
            const [attachments, links] = await Promise.all([api.attachments(key), api.remoteLinks(key)]);
            return {
                attachments: attachments.map((file) => ({ id: file.id, name: file.filename, url: file.content, contentType: file.mimeType ?? null, size: file.size ?? null })),
                links: links
                    .map((link) => ({ title: link.object?.title ?? link.object?.url ?? '', url: link.object?.url ?? '' }))
                    .filter((link) => /^https?:\/\//.test(link.url)),
            };
        },
        download: async (attachment) => {
            const api = await client();
            const file = await api.download(attachment.url);
            return { ...file, name: attachment.name };
        },
        upload: async (scope, number, file) => {
            const api = await client();
            const created = await api.uploadAttachment(`${scope}-${number}`, file);
            return created?.content ? { url: created.content } : null;
        },
        link: async (scope, number, link) => {
            const api = await client();
            await api.addRemoteLink(`${scope}-${number}`, link);
            return { url: link.url };
        },
    };
}

/**
 * Copy the attachments (bounded) and external links of a mirrored ticket pair, both ways. Idempotent: every item already
 * present on the other side, by file name or by URL, is left alone.
 */
export async function syncMirroredTicketAssets(registry: TicketSyncRegistry, input: TicketAssetSyncInput): Promise<TicketAssetSyncReport> {
    const report: TicketAssetSyncReport = { ok: true, mirrored: false, supported: false, copied: [], linked: [], skipped: [], notes: [] };
    const ctx = await registry.context(input.platform);
    const record = await ctx.store.get<TicketMirrorRecord>(mirrorKey(input.scope, input.number));
    if (!record) {
        report.notes.push(`No mirrored ticket is recorded for ${input.scope}#${input.number}: create the mirror first.`);
        return report;
    }
    report.mirrored = true;
    const onThisSide = record.platform === input.platform && record.scope === input.scope && record.number === input.number;
    const self = onThisSide
        ? { platform: record.platform, scope: record.scope, number: record.number }
        : { platform: record.targetPlatform, scope: record.targetScope, number: record.targetNumber };
    const other = onThisSide
        ? { platform: record.targetPlatform, scope: record.targetScope, number: record.targetNumber }
        : { platform: record.platform, scope: record.scope, number: record.number };
    const selfAssets = facetOf(registry, self.platform);
    const otherAssets = facetOf(registry, other.platform);
    if (!selfAssets || !otherAssets) {
        report.supported = false;
        report.notes.push(
            `${[self.platform, other.platform].filter((platform) => !facetOf(registry, platform)).join(', ')} cannot list attachments and links: nothing to sync.`,
        );
        return report;
    }
    report.supported = true;

    const sides = [
        { from: self, fromAssets: selfAssets, to: other, toAssets: otherAssets },
        { from: other, fromAssets: otherAssets, to: self, toAssets: selfAssets },
    ];
    for (const side of sides) {
        const [source, target] = await Promise.all([side.fromAssets.list(side.from.scope, side.from.number), side.toAssets.list(side.to.scope, side.to.number)]);
        const targetLinks = new Set(target.links.map((link) => normaliseUrl(link.url)));
        const targetAttachments = new Set(target.attachments.map(attachmentKey));

        for (const link of source.links) {
            if (targetLinks.has(normaliseUrl(link.url))) continue;
            if (input.dryRun) {
                report.linked.push({ ...link, to: sideRef(side.to) });
                continue;
            }
            const created = await side.toAssets.link(side.to.scope, side.to.number, link);
            targetLinks.add(normaliseUrl(link.url));
            report.linked.push({ ...link, to: sideRef(side.to) });
            if (!created) report.skipped.push(`Link ${link.url} was accepted without an address`);
        }

        let copiedHere = 0;
        for (const attachment of source.attachments) {
            if (targetAttachments.has(attachmentKey(attachment))) continue;
            if (copiedHere >= MAX_ATTACHMENTS) {
                report.skipped.push(`More than ${MAX_ATTACHMENTS} attachments: the rest stay on ${sideRef(side.from)}`);
                break;
            }
            if ((attachment.size ?? 0) > MAX_ATTACHMENT_BYTES) {
                report.skipped.push(`${attachment.name} is larger than 10 MB and stays on ${sideRef(side.from)}`);
                continue;
            }
            if (input.dryRun) {
                report.copied.push({ name: attachment.name, from: sideRef(side.from), to: sideRef(side.to) });
                copiedHere += 1;
                continue;
            }
            try {
                const file = await side.fromAssets.download(attachment);
                const created = await side.toAssets.upload(side.to.scope, side.to.number, { ...file, name: attachment.name });
                targetAttachments.add(attachmentKey(attachment));
                report.copied.push({ name: attachment.name, from: sideRef(side.from), to: sideRef(side.to) });
                if (!created) report.skipped.push(`${attachment.name} was uploaded without a link to it`);
                copiedHere += 1;
            } catch (error) {
                ctx.logger.warn(`Could not copy ${attachment.name} from ${sideRef(side.from)}: ${error instanceof Error ? error.message : String(error)}`);
                report.skipped.push(`${attachment.name}: ${error instanceof Error ? error.message : 'copy failed'}`);
            }
        }
    }
    if (!report.copied.length && !report.linked.length) report.notes.push('Both tickets already carry the same attachments and links.');
    return report;
}
