import { Module } from '@nestjs/common';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';

/**
 * Team notifications (FEATURE): per-project approval and failure digests for the activity page, plus an optional
 * operator-configured webhook. Registration lives in app.module (owned elsewhere).
 */
@Module({
    controllers: [NotificationsController],
    providers: [NotificationsService],
    exports: [NotificationsService],
})
export class NotificationsModule {}
