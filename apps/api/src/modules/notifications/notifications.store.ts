import { Injectable, NotFoundException } from '@nestjs/common';
import type { InboxItem, NotificationPreferences } from '@agent-platform/api-contracts/modules/notifications';
import { DocumentsService } from '@/modules/documents/documents.service';
import { normalizePreferences } from './notifications.preferences';

/** Preferences and inboxes live in `agent_documents`: no migration, and every change is a version like every other definition. */
export const PREFERENCES_KIND = 'notification-preferences';
export const INBOX_KIND = 'notification-inbox';
export const MAX_INBOX_ITEMS = 200;

export const userScope = (login: string): string => `user:${login}`;

export interface StoredInbox {
    items: InboxItem[];
    lastDigestAt: string | null;
}

const KEY = 'state';

const isItem = (value: unknown): value is InboxItem => {
    if (!value || typeof value !== 'object') return false;
    const item = value as Partial<InboxItem>;
    return typeof item.id === 'string' && typeof item.kind === 'string' && typeof item.title === 'string' && typeof item.at === 'string' && typeof item.link === 'string';
};

/** Documents are JSON written by any version of the API: read them defensively. */
const readInbox = (data: Record<string, unknown>): StoredInbox => ({
    items: Array.isArray(data.items) ? data.items.filter(isItem).slice(0, MAX_INBOX_ITEMS) : [],
    lastDigestAt: typeof data.lastDigestAt === 'string' ? data.lastDigestAt : null,
});

@Injectable()
export class NotificationStore {
    constructor(private readonly documents: DocumentsService) {}

    private async read(kind: string, login: string): Promise<Record<string, unknown> | null> {
        try {
            return (await this.documents.get(kind, userScope(login), KEY)).data;
        } catch (error) {
            if (error instanceof NotFoundException) return null;
            throw error;
        }
    }

    /**
     * Every save is a new document version, so two taps at the same moment can collide on the version index. One retry is
     * enough for that; any other failure is reported as-is.
     */
    private async write(kind: string, login: string, data: Record<string, unknown>): Promise<void> {
        try {
            await this.documents.put(kind, userScope(login), KEY, data);
        } catch {
            await this.documents.put(kind, userScope(login), KEY, data);
        }
    }

    async preferences(login: string): Promise<NotificationPreferences> {
        return normalizePreferences(await this.read(PREFERENCES_KIND, login));
    }

    async savePreferences(login: string, preferences: NotificationPreferences): Promise<NotificationPreferences> {
        await this.write(PREFERENCES_KIND, login, preferences as unknown as Record<string, unknown>);
        return normalizePreferences(preferences);
    }

    async inbox(login: string): Promise<StoredInbox> {
        return readInbox((await this.read(INBOX_KIND, login)) ?? {});
    }

    async saveInbox(login: string, inbox: StoredInbox): Promise<void> {
        await this.write(INBOX_KIND, login, { items: inbox.items.slice(0, MAX_INBOX_ITEMS), lastDigestAt: inbox.lastDigestAt });
    }

    /** People who saved preferences; the digest scheduler walks this list. */
    async usersWithPreferences(): Promise<string[]> {
        const prefix = 'user:';
        return (await this.documents.list(PREFERENCES_KIND))
            .map((document) => document.scope)
            .filter((scope) => scope.startsWith(prefix) && scope.length > prefix.length)
            .map((scope) => scope.slice(prefix.length));
    }
}
