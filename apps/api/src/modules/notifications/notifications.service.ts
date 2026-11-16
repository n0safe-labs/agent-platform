import { BadRequestException, Injectable } from '@nestjs/common';
import { and, desc, eq, gte, inArray, lt } from 'drizzle-orm';
import type { ChannelState, DigestContent, InboxItem, NotificationEntry, NotificationPreferences, ProjectDigest } from '@agent-platform/api-contracts/modules/notifications';
import { DatabaseService } from '@/core/database/database.service';
import { agentCapabilityRequests, agentJobs, agentSchedules } from '@/config/drizzle/schema';
import { projectOf } from '@/modules/extensions/access';
import { SettingsService } from '@/modules/settings/settings.service';
import { NotificationDelivery, cleanDeliveryError, deliverWebhook, webhookPayload } from './notifications.delivery';
import { digestContent, type DigestSource } from './notifications.digest';
import { mergeInbox } from './notifications.inbox';
import { digestDue, digestWindowHours, inQuietHours, validTimezone } from './notifications.preferences';
import { MAX_INBOX_ITEMS, NotificationStore, type StoredInbox } from './notifications.store';

const MAX_ROWS = 300;
const COLLECT_WINDOW_HOURS = 24 * 7;
const COLLECT_CACHE_MS = 60_000;
const WEBHOOK_SETTING = 'notifications.webhookEnabled';
const DIGEST_KINDS = ['approval', 'failure', 'review', 'schedule'] as const;

const webhookUrlOf = (): string | null => {
    const value = process.env.AGENT_TEAM_NOTIFICATIONS_WEBHOOK?.trim();
    if (!value) return null;
    try {
        const url = new URL(value);
        return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null;
    } catch {
        return null;
    }
};

const bucketOf = (kind: NotificationEntry['kind']): 'approvals' | 'failures' | 'reviews' | 'schedules' | null =>
    kind === 'approval' ? 'approvals' : kind === 'failure' ? 'failures' : kind === 'review' ? 'reviews' : kind === 'schedule' ? 'schedules' : null;

/**
 * Notifications: team digests (kept from the first version), per-user preferences and inboxes in documents, external
 * delivery with retries, and daily/weekly digests. In-app items are collected lazily for the signed-in person, so nothing
 * has to run in the background to keep the feed current; only the digest schedule has a timer.
 */
@Injectable()
export class NotificationsService {
    /** Login -> last lazy collection, so a page that polls does not re-scan five tables every 30 seconds. */
    private readonly collected = new Map<string, number>();

    constructor(
        private readonly databaseService: DatabaseService,
        private readonly store: NotificationStore,
        private readonly delivery: NotificationDelivery,
        private readonly settings: SettingsService,
    ) {}

    private get db() {
        return this.databaseService.db;
    }

    // ------------------------------------------------------------------ sources

    /** Everything a person may want to hear about, newest first. Bounded per source; mentions carry their actor. */
    private async events(since: Date, project?: string): Promise<DigestSource[]> {
        const now = new Date();
        const [failures, reviews, mentions, approvals, schedules] = await Promise.all([
            this.db
                .select()
                .from(agentJobs)
                .where(and(inArray(agentJobs.state, ['FAILED', 'TIMED_OUT']), gte(agentJobs.finishedAt, since)))
                .orderBy(desc(agentJobs.finishedAt))
                .limit(MAX_ROWS),
            this.db
                .select()
                .from(agentJobs)
                .where(and(eq(agentJobs.role, 'code_reviewer'), eq(agentJobs.state, 'SUCCEEDED'), gte(agentJobs.finishedAt, since)))
                .orderBy(desc(agentJobs.finishedAt))
                .limit(MAX_ROWS),
            this.db
                .select()
                .from(agentJobs)
                .where(and(eq(agentJobs.trigger, 'mention'), gte(agentJobs.createdAt, since)))
                .orderBy(desc(agentJobs.createdAt))
                .limit(MAX_ROWS),
            this.db
                .select()
                .from(agentCapabilityRequests)
                .where(and(eq(agentCapabilityRequests.status, 'pending'), gte(agentCapabilityRequests.createdAt, since)))
                .orderBy(desc(agentCapabilityRequests.createdAt))
                .limit(MAX_ROWS),
            this.db
                .select()
                .from(agentSchedules)
                .where(and(eq(agentSchedules.enabled, true), lt(agentSchedules.nextRunAt, now)))
                .orderBy(agentSchedules.nextRunAt)
                .limit(MAX_ROWS),
        ]);

        const nameOf = (row: (typeof failures)[number]) => row.issueTitle ?? `${row.repositoryFullName}#${row.issueNumber}`;
        const rows: DigestSource[] = [
            ...failures.map((row) => ({
                project: projectOf(row),
                entry: {
                    id: `failure:${row.id}`,
                    kind: 'failure' as const,
                    title: `Job failed: ${nameOf(row)}`,
                    detail: [row.repositoryFullName, row.failureKind, row.failureMessage].filter(Boolean).join(' · ').slice(0, 500),
                    at: (row.finishedAt ?? row.updatedAt).toISOString(),
                    link: `/jobs/${row.id}`,
                    jobId: row.id,
                    actor: row.triggerActor,
                },
            })),
            ...reviews.map((row) => ({
                project: projectOf(row),
                entry: {
                    id: `review:${row.id}`,
                    kind: 'review' as const,
                    title: `Review finished: ${nameOf(row)}`,
                    detail: [row.repositoryFullName, row.pullRequestUrl ?? row.issueUrl, row.agentModel].filter(Boolean).join(' · ').slice(0, 500),
                    at: (row.finishedAt ?? row.updatedAt).toISOString(),
                    link: `/jobs/${row.id}`,
                    jobId: row.id,
                    actor: row.triggerActor,
                },
            })),
            ...mentions.map((row) => ({
                project: projectOf(row),
                entry: {
                    id: `mention:${row.id}`,
                    kind: 'mention' as const,
                    title: `Mentioned the agent: ${nameOf(row)}`,
                    detail: [row.repositoryFullName, row.triggerRequest].filter(Boolean).join(' · ').slice(0, 500),
                    at: row.createdAt.toISOString(),
                    link: `/jobs/${row.id}`,
                    jobId: row.id,
                    actor: row.triggerActor,
                },
            })),
            ...approvals.map((row) => ({
                project: row.scope,
                entry: {
                    id: `approval:${row.id}`,
                    kind: 'approval' as const,
                    title: `Waiting for approval: ${row.kind}`,
                    detail: row.reason.slice(0, 500) || row.scope,
                    at: row.createdAt.toISOString(),
                    link: `/jobs/${row.jobId}`,
                    jobId: row.jobId,
                    actor: row.decidedBy,
                },
            })),
            ...schedules.map((row) => ({
                project: row.scope || row.repository || 'everywhere',
                entry: {
                    id: `schedule:${row.id}`,
                    kind: 'schedule' as const,
                    title: `Schedule overdue: ${row.name}`,
                    detail: [row.scope, row.repository].filter(Boolean).join(' · ').slice(0, 500),
                    at: (row.nextRunAt ?? now).toISOString(),
                    link: '/schedules',
                    jobId: null,
                    actor: null,
                },
            })),
        ];
        return rows
            .filter((row) => !project || row.project === project)
            .sort((left, right) => Date.parse(right.entry.at) - Date.parse(left.entry.at))
            .slice(0, MAX_ROWS);
    }

    // ------------------------------------------------------------------ team digests (existing behaviour)

    async digests(input: { sinceHours: number; project?: string }): Promise<{
        digests: ProjectDigest[];
        generatedAt: string;
        totals: { approvals: number; failures: number; reviews: number; schedules: number; projects: number };
    }> {
        const since = new Date(Date.now() - input.sinceHours * 3_600_000);
        const grouped = new Map<string, ProjectDigest>();
        for (const { entry, project } of await this.events(since, input.project)) {
            const bucket = bucketOf(entry.kind);
            if (!bucket) continue;
            const digest = grouped.get(project) ?? { project, approvals: [], failures: [], reviews: [], schedules: [], counts: { approvals: 0, failures: 0, reviews: 0, schedules: 0 } };
            digest[bucket].push(entry);
            digest.counts[bucket] += 1;
            grouped.set(project, digest);
        }
        const digests = [...grouped.values()].sort(
            (left, right) =>
                right.counts.approvals + right.counts.failures + right.counts.reviews + right.counts.schedules - (left.counts.approvals + left.counts.failures + left.counts.reviews + left.counts.schedules) ||
                left.project.localeCompare(right.project),
        );
        return {
            digests,
            generatedAt: new Date().toISOString(),
            totals: {
                approvals: digests.reduce((sum, digest) => sum + digest.counts.approvals, 0),
                failures: digests.reduce((sum, digest) => sum + digest.counts.failures, 0),
                reviews: digests.reduce((sum, digest) => sum + digest.counts.reviews, 0),
                schedules: digests.reduce((sum, digest) => sum + digest.counts.schedules, 0),
                projects: digests.length,
            },
        };
    }

    webhookConfigured(): boolean {
        return webhookUrlOf() !== null;
    }

    private async webhookEnabled(): Promise<boolean> {
        return await this.settings.getValue<boolean>(WEBHOOK_SETTING).catch(() => true);
    }

    private async webhookState(): Promise<ChannelState> {
        const url = webhookUrlOf();
        if (!url) return { available: false, reason: 'No AGENT_TEAM_NOTIFICATIONS_WEBHOOK is configured' };
        if (!(await this.webhookEnabled())) return { available: false, reason: 'Webhook delivery is switched off in Settings' };
        return { available: true, reason: null };
    }

    /** Post each project's digest to the configured webhook, with retries. An unconfigured deployment sends nothing and says so. */
    async notify(input: { sinceHours: number; project?: string }): Promise<{ sent: number; errors: string[] }> {
        const state = await this.webhookState();
        const url = webhookUrlOf();
        if (!state.available || !url) return { sent: 0, errors: [state.reason ?? 'No AGENT_TEAM_NOTIFICATIONS_WEBHOOK is configured'] };
        const { digests, generatedAt } = await this.digests(input);
        let sent = 0;
        const errors: string[] = [];
        for (const digest of digests) {
            try {
                await deliverWebhook({ url, text: summaryOf(digest), json: { event: 'notification.digest.team', generatedAt, digest } });
                sent += 1;
            } catch (error) {
                errors.push(`${digest.project}: ${cleanDeliveryError(error)}`);
            }
        }
        return { sent, errors };
    }

    // ------------------------------------------------------------------ preferences

    async preferences(login: string): Promise<{ preferences: NotificationPreferences; email: ChannelState; webhook: ChannelState }> {
        return { preferences: await this.store.preferences(login), email: await this.delivery.emailState(), webhook: await this.webhookState() };
    }

    async savePreferences(login: string, input: NotificationPreferences): Promise<{ preferences: NotificationPreferences }> {
        if (!validTimezone(input.quietHours.timezone)) throw new BadRequestException(`Unknown time zone “${input.quietHours.timezone}”`);
        return { preferences: await this.store.savePreferences(login, input) };
    }

    async channels(): Promise<{ inApp: ChannelState; email: ChannelState; webhook: ChannelState }> {
        return { inApp: { available: true, reason: null }, email: await this.delivery.emailState(), webhook: await this.webhookState() };
    }

    // ------------------------------------------------------------------ inbox

    /**
     * Merge what is new into this person's stored inbox. Resolved approvals and schedules are marked read instead of
     * keeping a badge that nothing can clear.
     */
    private async collect(login: string, preferences: NotificationPreferences): Promise<StoredInbox> {
        const inbox = await this.store.inbox(login);
        const last = this.collected.get(login) ?? 0;
        if (Date.now() - last < COLLECT_CACHE_MS) return inbox;
        this.collected.set(login, Date.now());
        if (!preferences.channels.inApp) return inbox;

        const events = await this.events(new Date(Date.now() - COLLECT_WINDOW_HOURS * 3_600_000));
        const merged = mergeInbox({ items: inbox.items, events, preferences, login, now: new Date() });
        if (!merged.added && !merged.resolved) return inbox;
        await this.store.saveInbox(login, { ...inbox, items: merged.items });
        return { ...inbox, items: merged.items };
    }

    private async withInbox(login: string, mutate: (items: InboxItem[]) => number): Promise<{ unread: number; updated: number }> {
        const inbox = await this.collect(login, await this.store.preferences(login));
        const updated = mutate(inbox.items);
        if (updated) await this.store.saveInbox(login, inbox);
        return { unread: inbox.items.filter((item) => !item.readAt).length, updated };
    }

    async inbox(login: string, input: { limit: number; kind?: NotificationEntry['kind']; unreadOnly: boolean }) {
        const inbox = await this.collect(login, await this.store.preferences(login));
        const items = inbox.items
            .filter((item) => (!input.kind || item.kind === input.kind) && (!input.unreadOnly || !item.readAt))
            .slice(0, input.limit);
        return { items, unread: inbox.items.filter((item) => !item.readAt).length, total: inbox.items.length, collectedAt: new Date().toISOString() };
    }

    async badge(login: string): Promise<{ unread: number }> {
        return { unread: (await this.collect(login, await this.store.preferences(login))).items.filter((item) => !item.readAt).length };
    }

    async markRead(login: string, ids: readonly string[]) {
        const wanted = new Set(ids);
        const at = new Date().toISOString();
        return await this.withInbox(login, (items) => {
            let updated = 0;
            for (const item of items) {
                if (!wanted.has(item.id) || item.readAt) continue;
                item.readAt = at;
                updated += 1;
            }
            return updated;
        });
    }

    async markAllRead(login: string) {
        const at = new Date().toISOString();
        return await this.withInbox(login, (items) => {
            let updated = 0;
            for (const item of items) {
                if (item.readAt) continue;
                item.readAt = at;
                updated += 1;
            }
            return updated;
        });
    }

    // ------------------------------------------------------------------ digests

    private async buildDigest(login: string, preferences: NotificationPreferences): Promise<DigestContent> {
        const windowHours = digestWindowHours(preferences.digest.frequency);
        const since = new Date(Date.now() - windowHours * 3_600_000);
        const sources = (await this.events(since)).filter(({ entry }) => (DIGEST_KINDS as readonly string[]).includes(entry.kind));
        return digestContent({ user: login, frequency: preferences.digest.frequency, windowHours, sources, generatedAt: new Date() });
    }

    async digestPreview(login: string): Promise<{ content: DigestContent }> {
        return { content: await this.buildDigest(login, await this.store.preferences(login)) };
    }

    private async rememberDigest(login: string, at: string): Promise<void> {
        const inbox = await this.store.inbox(login);
        if (inbox.lastDigestAt === at) return;
        await this.store.saveInbox(login, { ...inbox, lastDigestAt: at });
    }

    private async appendDigest(login: string, content: DigestContent): Promise<void> {
        const inbox = await this.store.inbox(login);
        const item: InboxItem = {
            id: `digest:${content.generatedAt.slice(0, 13)}`,
            kind: 'digest',
            title: content.title,
            detail: content.text.split('\n').slice(2).join(' ').slice(0, 500) || 'Digest',
            at: content.generatedAt,
            link: '/activity',
            jobId: null,
            actor: null,
            project: 'everywhere',
            readAt: null,
        };
        const items = [item, ...inbox.items.filter((entry) => entry.id !== item.id)].sort((left, right) => Date.parse(right.at) - Date.parse(left.at)).slice(0, MAX_INBOX_ITEMS);
        await this.store.saveInbox(login, { ...inbox, items });
    }

    /** Deliver now. Quiet hours defer external channels (in-app is passive and never deferred). `force` ignores them. */
    async sendDigest(login: string, input: { force?: boolean }) {
        const preferences = await this.store.preferences(login);
        const content = await this.buildDigest(login, preferences);
        if (inQuietHours(preferences.quietHours, new Date()) && !input.force) {
            return {
                content,
                delivered: [] as string[],
                skipped: [{ channel: 'quiet-hours', reason: `Quiet hours until ${preferences.quietHours.end} (${preferences.quietHours.timezone})` }],
                deferred: true,
            };
        }
        const delivered: string[] = [];
        const skipped: Array<{ channel: string; reason: string }> = [];
        if (preferences.channels.inApp) {
            await this.appendDigest(login, content);
            delivered.push('in-app');
        }
        if (preferences.channels.webhook) {
            const state = await this.webhookState();
            const url = webhookUrlOf();
            if (!state.available || !url) skipped.push({ channel: 'webhook', reason: state.reason ?? 'Webhook is not configured' });
            else {
                try {
                    const payload = webhookPayload(content, login);
                    await deliverWebhook({ url, text: payload.text, json: payload.json });
                    delivered.push('webhook');
                } catch (error) {
                    skipped.push({ channel: 'webhook', reason: cleanDeliveryError(error) });
                }
            }
        }
        if (preferences.channels.email) {
            try {
                await this.delivery.sendEmail(login, content);
                delivered.push('email');
            } catch (error) {
                skipped.push({ channel: 'email', reason: cleanDeliveryError(error) });
            }
        }
        if (delivered.length) await this.rememberDigest(login, content.generatedAt);
        return { content, delivered, skipped, deferred: false };
    }

    /** Everyone the scheduler should consider (people who saved preferences). */
    async digestRecipients(): Promise<string[]> {
        return await this.store.usersWithPreferences();
    }

    /** Called by the timer: sends only when the schedule says so, and records the attempt so a failed channel is not retried every minute. */
    async sendScheduledDigest(login: string, now: Date = new Date()): Promise<boolean> {
        const preferences = await this.store.preferences(login);
        const inbox = await this.store.inbox(login);
        const last = inbox.lastDigestAt ? new Date(inbox.lastDigestAt) : null;
        if (!digestDue(preferences, last, now)) return false;
        const result = await this.sendDigest(login, {});
        if (result.deferred) return false;
        await this.rememberDigest(login, result.content.generatedAt);
        return result.delivered.length > 0;
    }
}

export function summaryOf(digest: ProjectDigest): string {
    const parts = [`${digest.project}:`];
    if (digest.counts.approvals) parts.push(`${digest.counts.approvals} waiting for approval`);
    if (digest.counts.failures) parts.push(`${digest.counts.failures} failed`);
    if (digest.counts.reviews) parts.push(`${digest.counts.reviews} review${digest.counts.reviews === 1 ? '' : 's'} finished`);
    if (digest.counts.schedules) parts.push(`${digest.counts.schedules} overdue schedule${digest.counts.schedules === 1 ? '' : 's'}`);
    return parts.join(' ');
}
