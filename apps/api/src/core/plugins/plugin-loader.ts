import { existsSync, readdirSync, statSync } from 'fs';
import { join, resolve } from 'path';
import { pathToFileURL } from 'url';
import { definePlatform, defineHarness, defineKnowledge, defineExtension, isAgentProvider, isExtension, isHarness, isKnowledge, isNotifier, isPlatform, parseManifest, type AnyPlugin } from '@agent-platform/plugin-sdk';

export interface LoadedPlugin {
    plugin: AnyPlugin;
    /** The entry file. */
    source: string;
    /** The plugin's folder. */
    folder: string;
}

export interface LoadResult {
    loaded: LoadedPlugin[];
    errors: Array<{ source: string; error: string }>;
}

const ENTRY_FILES = ['index.mjs', 'index.js'];

/** Loads one plugin folder. Throws with a precise reason when it is not a valid plugin. */
export async function loadPluginFolder(folder: string): Promise<LoadedPlugin> {
    const entry = ENTRY_FILES.map((file) => join(folder, file)).find((file) => existsSync(file));
    if (!entry) throw new Error(`No ${ENTRY_FILES.join(' or ')} found`);
    const imported = (await import(pathToFileURL(entry).href)) as { default?: unknown };
    let plugin = imported.default;
    if (typeof plugin === 'function') plugin = await (plugin as () => unknown)();
    if (!plugin || typeof plugin !== 'object' || !('manifest' in plugin)) throw new Error('The module does not default-export a plugin');
    const candidate = plugin as AnyPlugin;
    parseManifest(candidate.manifest);
    if (!isPlatform(candidate) && !isAgentProvider(candidate) && !isNotifier(candidate) && !isHarness(candidate) && !isKnowledge(candidate) && !isExtension(candidate)) throw new Error('Unknown plugin kind');
    // A platform's facets must match what its manifest promises; say so at load time, not when a job hits it.
    if (isPlatform(candidate)) definePlatform(candidate);
    if (isHarness(candidate)) defineHarness(candidate);
    if (isKnowledge(candidate)) defineKnowledge(candidate);
    if (isExtension(candidate)) defineExtension(candidate);
    return { plugin: candidate, source: entry, folder };
}

/**
 * Loads third-party plugins from a directory: `<dir>/<name>/index.mjs` default-exporting a plugin (or a
 * function returning one). Plugins run IN the controller process with its privileges, so only install code
 * you trust. A broken plugin is reported, never fatal.
 */
export async function loadExternalPlugins(dir: string): Promise<LoadResult> {
    const result: LoadResult = { loaded: [], errors: [] };
    const root = resolve(dir);
    if (!existsSync(root)) {
        result.errors.push({ source: root, error: 'Plugins directory does not exist' });
        return result;
    }
    for (const name of readdirSync(root).sort()) {
        if (name.startsWith('.')) continue; // staging folders of an interrupted install
        const folder = join(root, name);
        if (!statSync(folder).isDirectory()) continue;
        try {
            result.loaded.push(await loadPluginFolder(folder));
        } catch (error) {
            result.errors.push({ source: folder, error: error instanceof Error ? error.message : String(error) });
        }
    }
    return result;
}
