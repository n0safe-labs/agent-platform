import { Module } from '@nestjs/common';
import { DocumentsModule } from '@/modules/documents/documents.module';
import { SettingsModule } from '@/modules/settings/settings.module';
import { NotificationDelivery } from './notifications.delivery';
import { NotificationsController } from './notifications.controller';
import { DigestSchedulerService } from './notifications.scheduler';
import { NotificationsService } from './notifications.service';
import { NotificationStore } from './notifications.store';

/**
 * Team digests (approvals, failures, reviews, overdue schedules) plus per-person preferences and inboxes. Preferences and
 * inboxes are documents, so this feature needs no migration. Registration lives in app.module (owned elsewhere).
 */
@Module({
    imports: [DocumentsModule, SettingsModule],
    controllers: [NotificationsController],
    providers: [NotificationsService, NotificationStore, NotificationDelivery, DigestSchedulerService],
    exports: [NotificationsService],
})
export class NotificationsModule {}
