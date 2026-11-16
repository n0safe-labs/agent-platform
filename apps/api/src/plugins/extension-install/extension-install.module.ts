import { Module } from '@nestjs/common';
import { PluginsModule } from '@/core/plugins/plugins.module';
import { ExtensionInstallController } from './extension-install.controller';
import { ExtensionInstallService } from './extension-install.service';

/** Extension install from a descriptor URL (preview, then install after confirmation). */
@Module({ imports: [PluginsModule], controllers: [ExtensionInstallController], providers: [ExtensionInstallService] })
export class ExtensionInstallModule {}
