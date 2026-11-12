import { describe, expect, it, vi } from 'vitest';

vi.stubEnv('DATABASE_URL', 'postgresql://x');
const { EnvService } = await import('./env.module');

describe('EnvService.get', () => {
    it('returns empty-string defaults as strings so callers can safely split them', () => {
        vi.stubEnv('AGENT_WORKER_ENV_ALLOWLIST', '');
        const env = new EnvService();
        expect(env.get('AGENT_WORKER_ENV_ALLOWLIST')).toBe('');
        expect(env.get('AGENT_WORKER_ENV_ALLOWLIST').split(',')).toEqual(['']);
    });

    it('still applies an explicit fallback for empty or unset values', () => {
        vi.stubEnv('AGENT_WORKER_ENV_ALLOWLIST', '');
        const env = new EnvService();
        expect(env.get('AGENT_WORKER_ENV_ALLOWLIST', 'fallback')).toBe('fallback');
        expect(env.get('AGENT_WORKER_NETWORK', 'net')).toBe('net');
    });

    it('defaults the provider to the id the real host registers', () => {
        vi.stubEnv('AGENT_PROVIDER', '');
        vi.unstubAllEnvs();
        vi.stubEnv('DATABASE_URL', 'postgresql://x');
        expect(new EnvService().get('AGENT_PROVIDER')).toBe('copilotcli');
    });
});
