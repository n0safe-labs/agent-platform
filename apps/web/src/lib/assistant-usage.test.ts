import { describe, expect, it } from 'vitest';
import type { ModelPrice } from '@agent-platform/api-contracts';
import { CALL_OVERHEAD_TOKENS, agentTotalsSource, agentUsageShares, agentUsageSource, assistantUsageSource, budgetPressure, conversationUsage, conversationUsageSummary, estimateTokens, usageCost } from './assistant-usage';

const price: ModelPrice = { model: 'test-model', inputPerMillion: 2, outputPerMillion: 10 };
const agent = (id: string, inputTokens: number, outputTokens: number) => ({ id, title: id, usage: { inputTokens, outputTokens, calls: 1 } });

describe('usage math', () => {
    it('counts one model call per assistant message and estimates tokens from the text', () => {
        expect(estimateTokens('')).toBe(0);
        expect(estimateTokens('  ')).toBe(0);
        expect(estimateTokens('abcd')).toBe(1);
        expect(estimateTokens('abcde')).toBe(2);
        const usage = conversationUsage([
            { role: 'user', content: 'x'.repeat(400) },
            { role: 'assistant', content: 'y'.repeat(40), toolCalls: [{ id: '1', name: 'find_projects', arguments: '{}' }] },
            { role: 'tool', content: 'z'.repeat(80) },
            { role: 'assistant', content: 'w'.repeat(20) },
        ]);
        expect(usage.calls).toBe(2);
        expect(usage.outputTokens).toBeGreaterThanOrEqual(15);
        expect(usage.inputTokens).toBeGreaterThanOrEqual(2 * CALL_OVERHEAD_TOKENS + 100);
        expect(usage.totalTokens).toBe(usage.inputTokens + usage.outputTokens);
    });

    it('prices tokens with the operator price, and says unknown rather than zero without one', () => {
        const usage = { inputTokens: 1_000_000, outputTokens: 500_000 };
        expect(usageCost(usage, price)).toBe(7);
        expect(usageCost(usage, null)).toBeNull();
    });

    it('gives each sub-agent a share of the reported tokens, largest first', () => {
        const shares = agentUsageShares([agent('small', 100, 100), agent('large', 600, 200)], price);
        expect(shares.map((share) => share.id)).toEqual(['large', 'small']);
        expect(shares[0]).toMatchObject({ tokens: 800, percent: 80, costUsd: 0.0032, source: 'measured' });
        expect(shares[1]).toMatchObject({ tokens: 200, percent: 20, source: 'measured' });
        expect(shares.reduce((sum, share) => sum + (share.percent ?? 0), 0)).toBe(100);
    });

    it('never turns a sub-agent that reported nothing into a zero measurement', () => {
        const shares = agentUsageShares([agent('small', 100, 100), { id: 'quiet', title: 'quiet', usage: null }], price);
        expect(shares.find((share) => share.id === 'quiet')).toMatchObject({ tokens: 0, percent: null, costUsd: null, source: 'unreported' });
        expect(shares.find((share) => share.id === 'small')).toMatchObject({ percent: 100, source: 'measured' });
        expect(shares[0]?.id).toBe('small');
    });

    it('treats a reported zero as measured, not as unreported', () => {
        const shares = agentUsageShares([agent('idle', 0, 0)], price);
        expect(shares[0]).toMatchObject({ tokens: 0, percent: 0, source: 'measured' });
    });

    it('selects the source from what the host actually reported', () => {
        expect(assistantUsageSource({ calls: 0 })).toBe('unreported');
        expect(assistantUsageSource({ calls: 2 })).toBe('estimated');
        expect(agentUsageSource(null)).toBe('unreported');
        expect(agentUsageSource(undefined)).toBe('unreported');
        expect(agentUsageSource({ inputTokens: 0, outputTokens: 0 })).toBe('measured');
        expect(agentTotalsSource([])).toBe('unreported');
        expect(agentTotalsSource([{ source: 'measured' }, { source: 'measured' }])).toBe('measured');
        expect(agentTotalsSource([{ source: 'measured' }, { source: 'unreported' }])).toBe('unreported');
    });

    it('adds the assistant and the sub-agents, and refuses a partial total when a price is missing', () => {
        const summary = conversationUsageSummary([{ role: 'assistant', content: 'hello' }], [agent('worker', 1000, 0)], price);
        expect(summary.agentTokens).toBe(1000);
        expect(summary.totalTokens).toBe(summary.assistant.totalTokens + 1000);
        expect(summary.totalCostUsd).toBeGreaterThan(0);
        expect(summary.assistantSource).toBe('estimated');
        expect(summary.agentTokensSource).toBe('measured');
        expect(conversationUsageSummary([{ role: 'assistant', content: 'hello' }], [{ id: 'quiet', title: 'quiet', usage: null }], price).agentTokensSource).toBe('unreported');
        expect(conversationUsageSummary([{ role: 'assistant', content: 'hello' }], [agent('worker', 1000, 0)], null).totalCostUsd).toBeNull();
    });

    it('warns at 80% and is over at 100%, with no fake percentage without a cap', () => {
        expect(budgetPressure(0.5, 2)).toEqual({ percent: 25, state: 'ok' });
        expect(budgetPressure(1.6, 2)).toEqual({ percent: 80, state: 'warn' });
        expect(budgetPressure(2.4, 2)).toEqual({ percent: 120, state: 'over' });
        expect(budgetPressure(1, null)).toEqual({ percent: null, state: 'ok' });
        expect(budgetPressure(1, 0)).toEqual({ percent: null, state: 'ok' });
    });
});
