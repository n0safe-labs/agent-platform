import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { fieldDefault, validateConfig, type ConfigField, type ConfigIssue, type ConfigValue, type PluginManifest, type PluginStore } from '@agent-platform/plugin-sdk';
import { decryptSecret, encryptSecret } from '@/core/crypto/encryption';
import { PLUGIN_CONFIG_STORAGE, type PluginConfigStorage } from './plugin-config.repository';

export interface ResolvedPluginConfig {
    enabled: boolean;
    /** Non-secret values with defaults applied (env fallbacks for `env`-declared url fields). */
    values: Record<string, ConfigValue | undefined>;
    secret(key: string): string | undefined;
}

export interface PluginConfigView {
    enabled: boolean;
    values: Record<string, ConfigValue | undefined>;
    /** Secrets are write-only: the dashboard only learns whether one is set, and where it comes from. */
    secrets: Record<string, { set: boolean; source: 'dashboard' | 'env' | null }>;
}

const secretFields = (manifest: PluginManifest) => manifest.config.filter((field): field is Extract<ConfigField, { type: 'secret' }> => field.type === 'secret');

/**
 * What a plugin with no stored choice does. Platforms start OFF: connecting a bot (or the operator's switch) turns one
 * on, so a deployment only runs the platforms it uses. `PLATFORMS_ENABLED` (comma separated ids) names platforms that
 * start on, for scripted and Docker setups. Providers, notifiers and harnesses start on.
 */
export function enabledByDefault(manifest: PluginManifest): boolean {
    if (manifest.kind !== 'platform') return true;
    // Legacy dev switch: the local git host stands in for GitHub.
    if (manifest.id === 'local' && process.env.AGENT_REPOSITORY_GATEWAY === 'local') return true;
    return (process.env.PLATFORMS_ENABLED ?? '').split(',').some((id) => id.trim() === manifest.id);
}

/** Reads and writes plugin settings. Secrets are encrypted at rest and never returned. */
@Injectable()
export class PluginConfigService {
    constructor(@Inject(PLUGIN_CONFIG_STORAGE) private readonly storage: PluginConfigStorage) {}

    async resolve(manifest: PluginManifest): Promise<ResolvedPluginConfig> {
        const row = await this.storage.find(manifest.id);
        const values: Record<string, ConfigValue | undefined> = {};
        for (const field of manifest.config) {
            if (field.type === 'secret') continue;
            const stored = row?.values?.[field.key];
            let value: ConfigValue | undefined = stored ?? fieldDefault(field);
            if (stored === undefined && 'env' in field && field.env && process.env[field.env]) value = process.env[field.env];
            values[field.key] = value;
        }
        const secretsEnc = row?.secretsEnc ?? {};
        const fields = secretFields(manifest);
        return {
            enabled: row?.enabled ?? enabledByDefault(manifest),
            values,
            secret: (key) => {
                const field = fields.find((entry) => entry.key === key);
                if (!field) return undefined;
                const encrypted = secretsEnc[key];
                if (encrypted) {
                    try {
                        return decryptSecret(encrypted);
                    } catch {
                        return undefined; // unreadable (key rotated): treat as unset rather than crash
                    }
                }
                return field.env ? process.env[field.env] || undefined : undefined;
            },
        };
    }

    async view(manifest: PluginManifest): Promise<PluginConfigView> {
        const resolved = await this.resolve(manifest);
        const row = await this.storage.find(manifest.id);
        const secrets: PluginConfigView['secrets'] = {};
        for (const field of secretFields(manifest)) {
            const fromDashboard = Boolean(row?.secretsEnc?.[field.key]);
            const fromEnv = Boolean(field.env && process.env[field.env]);
            secrets[field.key] = { set: fromDashboard || fromEnv, source: fromDashboard ? 'dashboard' : fromEnv ? 'env' : null };
        }
        return { enabled: resolved.enabled, values: resolved.values, secrets };
    }

    /** The problems with these values, without saving anything: the dashboard asks as the operator edits. */
    async check(manifest: PluginManifest, input: Record<string, unknown>): Promise<ConfigIssue[]> {
        const row = await this.storage.find(manifest.id);
        const secretsSet = secretFields(manifest)
            .filter((field) => Boolean(row?.secretsEnc?.[field.key]) || Boolean(field.env && process.env[field.env]))
            .map((field) => field.key);
        const result = validateConfig(manifest.config, input, { secretsSet });
        return result.ok ? [] : result.issues;
    }

    /** Validate and persist. Omitted/empty secrets keep their current value. */
    async save(manifest: PluginManifest, input: Record<string, unknown>, actor: string): Promise<PluginConfigView> {
        const row = await this.storage.find(manifest.id);
        const secretsSet = secretFields(manifest)
            .filter((field) => Boolean(row?.secretsEnc?.[field.key]) || Boolean(field.env && process.env[field.env]))
            .map((field) => field.key);
        const result = validateConfig(manifest.config, input, { secretsSet });
        if (!result.ok) {
            throw new BadRequestException(result.issues.map((issue) => `${issue.key}: ${issue.message}`).join('; '));
        }
        const fields = new Map(manifest.config.map((field) => [field.key, field]));
        const values: Record<string, ConfigValue> = { ...(row?.values ?? {}) };
        const secretsEnc: Record<string, string> = { ...(row?.secretsEnc ?? {}) };
        for (const [key, value] of Object.entries(result.values)) {
            if (value === undefined) continue;
            if (fields.get(key)?.type === 'secret') secretsEnc[key] = encryptSecret(String(value));
            else values[key] = value;
        }
        // An explicit null clears a setting back to its default (an empty value would otherwise leave the old one in place).
        for (const [key, value] of Object.entries(input)) {
            if (value === null && fields.has(key) && fields.get(key)?.type !== 'secret') delete values[key];
        }
        await this.storage.upsert(manifest.id, { values, secretsEnc, updatedBy: actor });
        return await this.view(manifest);
    }

    async clearSecret(manifest: PluginManifest, key: string, actor: string): Promise<PluginConfigView> {
        if (!secretFields(manifest).some((field) => field.key === key)) throw new BadRequestException('Unknown secret');
        const row = await this.storage.find(manifest.id);
        const secretsEnc = { ...(row?.secretsEnc ?? {}) };
        delete secretsEnc[key];
        await this.storage.upsert(manifest.id, { secretsEnc, updatedBy: actor });
        return await this.view(manifest);
    }

    async setEnabled(manifest: PluginManifest, enabled: boolean, actor: string): Promise<void> {
        await this.storage.upsert(manifest.id, { enabled, updatedBy: actor });
    }

    /** Private JSON key-value store for one plugin. */
    storeFor(pluginId: string): PluginStore {
        const storage = this.storage;
        return {
            async get<T>(key: string): Promise<T | null> {
                const raw = await storage.kvGet(pluginId, key);
                if (raw && typeof raw === 'object' && 'enc' in (raw as Record<string, unknown>)) {
                    try {
                        return JSON.parse(decryptSecret(String((raw as { enc: string }).enc))) as T;
                    } catch {
                        return null;
                    }
                }
                return (raw as T) ?? null;
            },
            async set(key, value, options) {
                await storage.kvSet(pluginId, key, options?.encrypt ? { enc: encryptSecret(JSON.stringify(value)) } : value);
            },
            async delete(key) {
                await storage.kvDelete(pluginId, key);
            },
        };
    }
}
