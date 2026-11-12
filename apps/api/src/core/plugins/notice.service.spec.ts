import { describe, expect, it, vi } from 'vitest';
import type { PlatformNotice } from '@agent-platform/plugin-sdk';
import { NoticeService } from './notice.service';

const notice: PlatformNotice = { type: 'job.failed', at: 'now', title: 't', repository: 'a/b', number: 1 };
const target = (notify: () => Promise<void>) => ({ plugin: { manifest: { id: 'n' }, notify }, ctx: { logger: {} } });

describe('NoticeService', () => {
    it('delivers to every notifier and isolates failures', async () => {
        const good = vi.fn().mockResolvedValue(undefined);
        const bad = vi.fn().mockRejectedValue(new Error('down'));
        const service = new NoticeService({ enabledNotifiers: async () => [target(bad), target(good)] } as never);
        await expect(service.deliver(notice)).resolves.toBeUndefined();
        expect(bad).toHaveBeenCalled();
        expect(good).toHaveBeenCalledWith(expect.anything(), notice);
    });

    it('never throws when the registry fails, and publish does not wait', async () => {
        const service = new NoticeService({ enabledNotifiers: async () => { throw new Error('boom'); } } as never);
        await expect(service.deliver(notice)).resolves.toBeUndefined();
        expect(service.publish(notice)).toBeUndefined();
    });

    it('cuts off a notifier that hangs', async () => {
        vi.useFakeTimers();
        try {
            const hang = vi.fn(() => new Promise<void>(() => undefined));
            const service = new NoticeService({ enabledNotifiers: async () => [target(hang)] } as never);
            const done = service.deliver(notice);
            await vi.advanceTimersByTimeAsync(6_000);
            await expect(done).resolves.toBeUndefined();
        } finally {
            vi.useRealTimers();
        }
    });
});
