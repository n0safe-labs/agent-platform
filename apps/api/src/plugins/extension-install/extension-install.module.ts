import { Module } from '@nestjs/common';
import { ExtensionInstallController } from './extension-install.controller';
import { ExtensionInstallService } from './extension-install.service';

/** Extension install from a descriptor URL (preview, then install after confirmation). */
@Module({ controllers: [ExtensionInstallController], providers: [ExtensionInstallService] })
export class ExtensionInstallModule {}
