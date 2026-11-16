import { Module } from '@nestjs/common';
import { SettingsModule } from '@/modules/settings/settings.module';
import { PlatformExportController } from './platform-export.controller';
import { PlatformExportRepository } from './platform-export.repository';
import { PlatformExportService } from './platform-export.service';

/**
 * Configuration export/import (FEATURE): a versioned, redacted snapshot of everything that drives the platform, and a
 * preview-then-apply import for the sections that can be written safely. Registration lives in app.module (owned
 * elsewhere).
 */
@Module({
    imports: [SettingsModule],
    controllers: [PlatformExportController],
    providers: [PlatformExportRepository, PlatformExportService],
})
export class PlatformExportModule {}
