import { describe, expect, it } from 'vitest';
import { ModelFailover } from './model-failover';

const TARGETS = [
    { provider: 'anthropic', model: 'claude' },
    { provider: 'openai', model: 'gpt' },
    { provider: 'local', model: 'llama' },
];

function setup(options: { cooldownMs?: number; targets?: typeof TARGETS } = {}) {
    let now = 1_000;
    const failover = new ModelFailover({ clock: () => now, targets: options.targets ?? TARGETS, cooldownMs: 1_000, ...options });
    return { failover, advance: (ms: number) => (now += ms) };
}

describe('ModelFailover', () => {
    it('selects providers in declared order', () => {
        const { failover } = setup();
        expect(failover.choose()).toEqual({
            status: 'selected',
            target: { provider: 'anthropic', model: 'claude' },
            key: 'anthropic:claude',
        });
    });

    it('skips explicitly excluded providers', () => {
        const { failover } = setup();
        expect(failover.choose(['anthropic:claude'])).toMatchObject({
            status: 'selected',
            key: 'openai:gpt',
        });
    });

    it('cools down on retryable failures and moves to the next provider', () => {
        const { failover, advance } = setup();
        const target = TARGETS[0];
        expect(failover.recordFailure(target, 'rate-limit')).toEqual({ retryable: true, cooldownUntil: 2_000 });
        expect(failover.choose()).toMatchObject({ status: 'selected', key: 'openai:gpt' });

        advance(999);
        expect(failover.choose()).toMatchObject({ status: 'selected', key: 'openai:gpt' });
        advance(1);
        expect(failover.choose()).toMatchObject({ status: 'selected', key: 'anthropic:claude' });
    });

    it('does not cool down on non-retryable failures', () => {
        const { failover } = setup();
        expect(failover.recordFailure(TARGETS[0], 'auth')).toEqual({ retryable: false });
        expect(failover.isRetryable('auth')).toBe(false);
        expect(failover.isRetryable('timeout')).toBe(true);
        expect(failover.choose()).toMatchObject({ status: 'selected', key: 'anthropic:claude' });
        expect(failover.cooldownFor(TARGETS[0])).toBe(0);
    });

    it('reports exhaustion with the shortest remaining cooldown', () => {
        const { failover, advance } = setup();
        failover.recordFailure(TARGETS[0], 'server');
        advance(200);
        failover.recordFailure(TARGETS[1], 'server');
        failover.recordFailure(TARGETS[2], 'overloaded');

        const chosen = failover.choose();
        expect(chosen).toEqual({ status: 'exhausted', retryAfterMs: 800 });
        expect(failover.summary()).toEqual({ total: 3, available: 0, cooling: 3, minRetryAfterMs: 800 });
    });

    it('reports zero wait when every provider is skipped', () => {
        const { failover } = setup();
        expect(failover.choose(TARGETS.map((target) => `${target.provider}:${target.model}`))).toEqual({
            status: 'exhausted',
            retryAfterMs: 0,
        });
    });

    it('clears cooldown on success and tracks per model', () => {
        const { failover } = setup();
        failover.recordFailure(TARGETS[0], 'timeout');
        failover.recordFailure(TARGETS[1], 'rate-limit');

        // Same provider, different model is a different health key.
        const sibling = { provider: 'openai', model: 'gpt-mini' };
        failover.recordSuccess(sibling);
        expect(failover.choose()).toMatchObject({ key: 'local:llama' });

        failover.recordSuccess(TARGETS[0]);
        failover.recordSuccess(TARGETS[1]);
        expect(failover.summary()).toMatchObject({ available: 3, cooling: 0 });
        expect(failover.choose()).toMatchObject({ key: 'anthropic:claude' });
    });

    it('honors a custom retryable class list and validates targets', () => {
        const failover = new ModelFailover({ targets: TARGETS, retryable: ['timeout'] });
        expect(failover.isRetryable('overloaded')).toBe(false);
        expect(failover.recordFailure(TARGETS[0], 'overloaded')).toEqual({ retryable: false });

        expect(() => new ModelFailover({ targets: [] })).toThrow(/targets/);
        expect(() => new ModelFailover({ targets: TARGETS, cooldownMs: 0 })).toThrow(/cooldownMs/);
    });
});
