import { Controller, UnauthorizedException } from '@nestjs/common';
import { Implement, implement } from '@orpc/nest';
import { notificationsContract } from '@agent-platform/api-contracts/modules/notifications';
import { AllowViewerWrite, RequireRole } from '@/core/auth/decorators';
import { currentPrincipal } from '@/core/auth/principal';
import { NotificationsService } from './notifications.service';

/** Team digests are read-only for any member; sending them to the webhook is an operator action. Everything else is personal. */
@Controller()
export class NotificationsController {
    constructor(private readonly notifications: NotificationsService) {}

    /** Preferences and inboxes are per signed-in person, never taken from the request body or a header. */
    private login(): string {
        const principal = currentPrincipal();
        if (!principal) throw new UnauthorizedException('Authentication required');
        return principal.login;
    }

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

    @Implement(notificationsContract.preferences)
    preferences() {
        return implement(notificationsContract.preferences).handler(async () => await this.notifications.preferences(this.login()));
    }

    @AllowViewerWrite()
    @Implement(notificationsContract.savePreferences)
    savePreferences() {
        return implement(notificationsContract.savePreferences).handler(async ({ input }) => await this.notifications.savePreferences(this.login(), input));
    }

    @Implement(notificationsContract.inbox)
    inbox() {
        return implement(notificationsContract.inbox).handler(async ({ input }) => await this.notifications.inbox(this.login(), input));
    }

    @Implement(notificationsContract.badge)
    badge() {
        return implement(notificationsContract.badge).handler(async () => await this.notifications.badge(this.login()));
    }

    @AllowViewerWrite()
    @Implement(notificationsContract.markRead)
    markRead() {
        return implement(notificationsContract.markRead).handler(async ({ input }) => await this.notifications.markRead(this.login(), input.ids));
    }

    @AllowViewerWrite()
    @Implement(notificationsContract.markAllRead)
    markAllRead() {
        return implement(notificationsContract.markAllRead).handler(async () => await this.notifications.markAllRead(this.login()));
    }

    @Implement(notificationsContract.channels)
    channels() {
        return implement(notificationsContract.channels).handler(async () => await this.notifications.channels());
    }

    @Implement(notificationsContract.digestPreview)
    digestPreview() {
        return implement(notificationsContract.digestPreview).handler(async () => await this.notifications.digestPreview(this.login()));
    }

    @AllowViewerWrite()
    @Implement(notificationsContract.sendDigest)
    sendDigest() {
        return implement(notificationsContract.sendDigest).handler(async ({ input }) => await this.notifications.sendDigest(this.login(), input));
    }
}
