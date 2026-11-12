import { Injectable, Logger } from '@nestjs/common';
import type { PlatformNotice } from '@agent-platform/plugin-sdk';
import { sanitizeError } from '@/core/agent-runtime/utils/redaction';
import { PluginRegistry } from './plugin-registry.service';

const NOTIFY_TIMEOUT_MS = 5_000;

/** Fans a platform notice out to every enabled notifier plugin, in the background. Never throws, never blocks the caller. */
@Injectable()
export class NoticeService {
    private readonly logger = new Logger(NoticeService.name);

    constructor(private readonly registry: PluginRegistry) {}

    publish(notice: PlatformNotice): void {
        void this.deliver(notice);
    }

    async deliver(notice: PlatformNotice): Promise<void> {
        let targets;
        try {
            targets = await this.registry.enabledNotifiers();
        } catch (error) {
            this.logger.warn(`Could not list notifiers: ${sanitizeError(error)}`);
            return;
        }
        await Promise.all(
            targets.map(async ({ plugin, ctx }) => {
                let timer: ReturnType<typeof setTimeout> | undefined;
                try {
                    await Promise.race([
                        plugin.notify(ctx, notice),
                        new Promise<never>((_, reject) => {
                            timer = setTimeout(() => reject(new Error('timed out')), NOTIFY_TIMEOUT_MS);
                        }),
                    ]);
                } catch (error) {
                    this.logger.warn(`Notifier "${plugin.manifest.id}" failed for ${notice.type}: ${sanitizeError(error)}`);
                } finally {
                    if (timer) clearTimeout(timer);
                }
            }),
        );
    }
}
