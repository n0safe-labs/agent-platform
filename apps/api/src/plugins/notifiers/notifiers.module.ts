import { Injectable, Module, type OnModuleInit } from '@nestjs/common';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { webhookNotifier } from './webhook';

/** Registers the built-in notifiers. Each is an ordinary plugin: nothing here is special-cased by the platform. */
@Injectable()
export class BuiltinNotifiers implements OnModuleInit {
    constructor(private readonly registry: PluginRegistry) {}

    onModuleInit(): void {
        this.registry.register(webhookNotifier, 'builtin');
    }
}

@Module({ providers: [BuiltinNotifiers] })
export class NotifiersPluginModule {}
