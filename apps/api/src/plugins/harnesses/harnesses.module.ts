import { Injectable, Module, type OnModuleInit } from '@nestjs/common';
import { PluginRegistry } from '@/core/plugins/plugin-registry.service';
import { defaultHarness } from './default-harness';
import { claudeCodeStyleHarness, openCodeStyleHarness, vscodeStyleHarness } from './style-harnesses';

/** Registers the built-in harness. External harnesses are ordinary plugins loaded from the plugins folder. */
@Injectable()
export class BuiltinHarnesses implements OnModuleInit {
    constructor(private readonly registry: PluginRegistry) {}

    onModuleInit(): void {
        // The default is registered first: it stays the active harness until a project picks another.
        this.registry.register(defaultHarness, 'builtin');
        for (const harness of [claudeCodeStyleHarness, openCodeStyleHarness, vscodeStyleHarness]) this.registry.register(harness, 'builtin');
    }
}

@Module({ providers: [BuiltinHarnesses] })
export class HarnessesPluginModule {}
