import { describe, expect, it } from 'vitest';
import { normalizeDryRun, normalizeSelfCritique, runtimeFeatureEnv } from './runtime-features';
import { planEffort } from '../utils/task-effort';

describe('runtime feature modes', () => {
    it('defaults both passes to off and never turns confirm dry-run on implicitly', () => {
        expect(normalizeSelfCritique(undefined)).toBe('off');
        expect(normalizeSelfCritique('nonsense')).toBe('off');
        expect(normalizeDryRun(undefined)).toBe('off');
        expect(normalizeDryRun('nonsense')).toBe('off');
        expect(normalizeDryRun(true)).toBe('preview');
        expect(normalizeDryRun(false)).toBe('off');
    });

    it('accepts the explicit modes only', () => {
        expect(normalizeSelfCritique('auto')).toBe('auto');
        expect(normalizeSelfCritique(' ALWAYS ')).toBe('always');
        expect(normalizeSelfCritique(true)).toBe('auto');
        expect(normalizeDryRun('preview')).toBe('preview');
        expect(normalizeDryRun('CONFIRM')).toBe('confirm');
    });
});

describe('runtimeFeatureEnv', () => {
    it('passes off by default and carries the effort plan when there is one', () => {
        expect(runtimeFeatureEnv({})).toEqual({ AGENT_SELF_CRITIQUE: 'off', AGENT_DRY_RUN: 'off' });
        const effort = planEffort('auto', { title: 'Fix typo', body: 'readme' }, { maxSteps: 60 });
        const env = runtimeFeatureEnv({ selfCritique: 'auto', dryRun: 'preview', effort });
        expect(env).toMatchObject({ AGENT_SELF_CRITIQUE: 'auto', AGENT_DRY_RUN: 'preview' });
        expect(JSON.parse(env.AGENT_EFFORT_PLAN)).toMatchObject({ tier: 'quick', temperature: 0.2, stepBudget: 20 });
    });

    it('never allows an implicit confirm even when a setting is a boolean', () => {
        expect(runtimeFeatureEnv({ selfCritique: true, dryRun: true }).AGENT_DRY_RUN).toBe('preview');
        expect(runtimeFeatureEnv({ dryRun: 'confirm' }).AGENT_DRY_RUN).toBe('confirm');
    });
});
