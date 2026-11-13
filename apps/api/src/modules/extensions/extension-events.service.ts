import { Injectable, Logger } from '@nestjs/common';
import type { ExtensionEvent } from '@agent-platform/plugin-sdk';
import { sanitizeError } from '@/core/agent-runtime/utils/redaction';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { ExtensionsRepository } from './extensions.repository';
import { ExtensionsService } from './extensions.service';
import { withTimeout } from './util';

export const EVENT_TIMEOUT_MS = 5_000;

/** Tells extensions with the `events` permission what happens. Delivery is in the background and never affects the caller. */
@Injectable()
export class ExtensionEventsService {
    private readonly logger = new Logger(ExtensionEventsService.name);

    constructor(
        private readonly extensions: ExtensionsService,
        private readonly registry: PluginRegistry,
        private readonly repo: ExtensionsRepository,
    ) {}

    /** Fire and forget: returns at once. */
    emit(event: ExtensionEvent): void {
        void this.deliver(event);
    }

    async deliver(event: ExtensionEvent): Promise<void> {
        const targets = this.extensions.extensions().filter((plugin) => plugin.onEvent);
        await Promise.all(
            targets.map(async (plugin) => {
                const id = plugin.manifest.id;
                const started = Date.now();
                try {
                    if (!(await this.registry.isEnabled(id))) return;
                    const access = await this.extensions.access(id);
                    if (!(await this.extensions.effective(plugin, access)).includes('events')) return;
                    const ctx = await this.extensions.context(plugin, access);
                    await withTimeout(() => plugin.onEvent!(ctx, event), EVENT_TIMEOUT_MS, `onEvent(${event.type})`);
                } catch (error) {
                    const message = sanitizeError(error);
                    this.logger.warn(`Extension "${id}" failed on ${event.type}: ${message}`);
                    try {
                        await this.repo.recordCall({ pluginId: id, tool: `event:${event.type}`, jobId: 'jobId' in event ? event.jobId : null, ok: false, ms: Date.now() - started, error: message.slice(0, 500) });
                    } catch {
                        // Counting is best effort.
                    }
                }
            }),
        );
    }
}
