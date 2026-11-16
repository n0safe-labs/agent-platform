import { Module } from '@nestjs/common';
import { RetentionController } from './retention.controller';
import { RetentionRepository } from './retention.repository';
import { RetentionService } from './retention.service';

/**
 * Retention (FEATURE): per-kind policies stored with the platform settings (no migration), exact usage counts, and a
 * bounded, dry-run-by-default cleanup. Registration lives in app.module (owned elsewhere).
 */
@Module({
    controllers: [RetentionController],
    providers: [RetentionRepository, RetentionService],
    exports: [RetentionService],
})
export class RetentionModule {}
