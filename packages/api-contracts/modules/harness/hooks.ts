import { matchesToolPattern } from './approval';
import type { HarnessHook, HarnessSpec } from './spec';

/** Hooks that apply to one tool event, in declaration order. */
export function selectHarnessHooks(spec: HarnessSpec, event: HarnessHook['event'], tool: string): HarnessHook[] {
    return spec.hooks.filter(
        (hook) => hook.enabled && hook.event === event && (hook.tools.length === 0 || hook.tools.some((pattern) => matchesToolPattern(pattern, tool))),
    );
}

/** One JSON object the worker hands to the native loop; empty when the harness declares no hook. */
export function harnessHooksEnv(spec: HarnessSpec): string {
    const hooks = spec.hooks.filter((hook) => hook.enabled);
    return hooks.length > 0 ? JSON.stringify(hooks) : '';
}
