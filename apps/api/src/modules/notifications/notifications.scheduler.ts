import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { sanitizeError } from '@/core/agent-runtime/utils/redaction';
import { NotificationsService } from './notifications.service';

const TICK_MS = 60_000;

/**
 * Sends due digests once a minute. The schedule itself is per person (documents), so there is one timer rather than one cron
 * per user; `sendScheduledDigest` decides who is due and records the attempt.
 */
@Injectable()
export class DigestSchedulerService implements OnModuleInit, OnModuleDestroy {
    private readonly logger = new Logger(DigestSchedulerService.name);
    private timer?: ReturnType<typeof setInterval>;
    private ticking = false;

    /** Overridable clock (tests). */
    now: () => Date = () => new Date();

    constructor(private readonly notifications: NotificationsService) {}

    onModuleInit(): void {
        this.timer = setInterval(() => void this.tick(), TICK_MS);
        this.timer.unref?.();
    }

    onModuleDestroy(): void {
        if (this.timer) clearInterval(this.timer);
    }

    async tick(): Promise<void> {
        if (this.ticking) return;
        this.ticking = true;
        try {
            const now = this.now();
            for (const login of await this.notifications.digestRecipients()) {
                try {
                    await this.notifications.sendScheduledDigest(login, now);
                } catch (error) {
                    this.logger.warn(`Digest for ${login} failed: ${sanitizeError(error)}`);
                }
            }
        } catch (error) {
            this.logger.warn(`Could not read digest recipients: ${sanitizeError(error)}`);
        } finally {
            this.ticking = false;
        }
    }
}
