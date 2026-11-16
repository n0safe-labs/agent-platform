import { Controller } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { notificationsContract } from '@agent-platform/api-contracts/modules/notifications';
import { RequireRole } from '@/core/auth/decorators';
import { NotificationsService } from './notifications.service';

/** Digests are read-only for any member; sending them to the webhook is an operator action. */
@Controller()
export class NotificationsController {
    constructor(private readonly notifications: NotificationsService) {}

    @Implement(notificationsContract.digests)
    digests() {
        return implement(notificationsContract.digests).handler(async ({ input }) => ({
            ...(await this.notifications.digests(input)),
            webhook: { configured: this.notifications.webhookConfigured() },
        }));
    }

    @RequireRole('admin')
    @Implement(notificationsContract.notify)
    notify() {
        return implement(notificationsContract.notify).handler(async ({ input }) => await this.notifications.notify(input));
    }
}
