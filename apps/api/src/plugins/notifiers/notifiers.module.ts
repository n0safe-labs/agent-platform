import { Injectable, Module, type OnModuleInit } from '@nestjs/common';
import { isPlatform, type FieldOption } from '@agent-platform/plugin-sdk';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { projectSource, webhookNotifier } from './webhook';

/** Registers the built-in notifiers. Each is an ordinary plugin: nothing here is special-cased by the platform. */
@Injectable()
export class BuiltinNotifiers implements OnModuleInit {
    constructor(private readonly registry: PluginRegistry) {}

    onModuleInit(): void {
        this.registry.register(webhookNotifier, 'builtin');
        projectSource.list = () => this.projects();
    }

    /** The projects and repositories every enabled platform can see, for the "Only these projects" picker. */
    private async projects(): Promise<FieldOption[]> {
        const found = new Map<string, FieldOption>();
        for (const { plugin } of this.registry.platforms()) {
            if (!isPlatform(plugin) || !plugin.workSource || !(await this.registry.isEnabled(plugin.manifest.id))) continue;
            try {
                for (const scope of await plugin.workSource.listScopes(await this.registry.context(plugin.manifest.id))) {
                    if (!found.has(scope.id)) found.set(scope.id, { value: scope.id, label: scope.id, group: plugin.manifest.name, ...(scope.label && scope.label !== scope.id ? { hint: scope.label } : {}) });
                }
            } catch {
                // A platform that is down simply lists nothing.
            }
        }
        return [...found.values()].sort((a, b) => a.value.localeCompare(b.value));
    }
}

@Module({ providers: [BuiltinNotifiers] })
export class NotifiersPluginModule {}
