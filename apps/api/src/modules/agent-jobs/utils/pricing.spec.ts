import { describe, expect, it } from 'vitest';
import { estimateCost, formatCost, parseModelPrices, priceFor } from '@agent-platform/api-contracts';

describe('parseModelPrices', () => {
    it('reads in/out or input/output per million, and reports what it cannot use', () => {
        const { prices, problems } = parseModelPrices('{"gpt-4o":{"in":2.5,"out":10},"claude-*":{"input":3,"output":15},"bad":{"in":-1,"out":2},"worse":"x"}');
        expect(prices).toEqual([
            { model: 'gpt-4o', inputPerMillion: 2.5, outputPerMillion: 10 },
            { model: 'claude-*', inputPerMillion: 3, outputPerMillion: 15 },
        ]);
        expect(problems).toHaveLength(2);
    });

    it('treats empty as no prices and bad JSON as a problem, never a throw', () => {
        expect(parseModelPrices('')).toEqual({ prices: [], problems: [] });
        expect(parseModelPrices(undefined).prices).toEqual([]);
        expect(parseModelPrices('{nope').problems).toHaveLength(1);
        expect(parseModelPrices('[1]').problems).toHaveLength(1);
    });
});

describe('priceFor', () => {
    const prices = [
        { model: '*', inputPerMillion: 1, outputPerMillion: 1 },
        { model: 'claude-*', inputPerMillion: 3, outputPerMillion: 15 },
        { model: 'claude-opus-*', inputPerMillion: 15, outputPerMillion: 75 },
        { model: 'GPT-4o', inputPerMillion: 2.5, outputPerMillion: 10 },
    ];

    it('prefers an exact model, then the longest prefix, then the catch-all', () => {
        expect(priceFor(prices, 'gpt-4o')?.inputPerMillion).toBe(2.5);
        expect(priceFor(prices, 'claude-opus-5')?.inputPerMillion).toBe(15);
        expect(priceFor(prices, 'claude-haiku-5')?.inputPerMillion).toBe(3);
        expect(priceFor(prices, 'something-else')?.inputPerMillion).toBe(1);
        expect(priceFor(prices, null)?.model).toBe('*');
    });

    it('is null when nothing matches and there is no catch-all', () => {
        expect(priceFor([{ model: 'a', inputPerMillion: 1, outputPerMillion: 1 }], 'b')).toBeNull();
        expect(priceFor([], 'a')).toBeNull();
    });
});

describe('estimateCost and formatCost', () => {
    it('prices input and output tokens separately', () => {
        expect(estimateCost({ promptTokens: 1_000_000, completionTokens: 500_000 }, { model: 'm', inputPerMillion: 3, outputPerMillion: 15 })).toBeCloseTo(10.5);
        expect(estimateCost({ promptTokens: 0, completionTokens: 0 }, { model: 'm', inputPerMillion: 3, outputPerMillion: 15 })).toBe(0);
    });

    it('formats cheap and expensive jobs', () => {
        expect(formatCost(0, 'USD')).toBe('USD 0');
        expect(formatCost(0.0004, 'USD')).toBe('< USD 0.001');
        expect(formatCost(0.0421, 'USD')).toBe('USD 0.042');
        expect(formatCost(12.346, 'EUR')).toBe('EUR 12.35');
    });
});
