/**
 * What a model costs, so a job can show an estimate next to its tokens. The operator sets prices per million tokens
 * (`AGENT_MODEL_PRICES`); nothing here knows any vendor's real prices, and a model without a price simply shows none.
 *
 *     {"gpt-4o": {"in": 2.5, "out": 10}, "claude-*": {"in": 3, "out": 15}, "*": {"in": 0, "out": 0}}
 */
export interface ModelPrice {
    /** An exact model id, a prefix pattern ending in `*`, or `*`. */
    model: string;
    inputPerMillion: number;
    outputPerMillion: number;
}

export function parseModelPrices(raw: string | null | undefined): { prices: ModelPrice[]; problems: string[] } {
    const problems: string[] = [];
    const prices: ModelPrice[] = [];
    if (!raw || !raw.trim()) return { prices, problems };
    let value: unknown;
    try {
        value = JSON.parse(raw);
    } catch {
        return { prices, problems: ['AGENT_MODEL_PRICES is not valid JSON'] };
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { prices, problems: ['AGENT_MODEL_PRICES must be a JSON object of model to { in, out }'] };
    for (const [model, entry] of Object.entries(value as Record<string, unknown>)) {
        const record = entry as Record<string, unknown> | null;
        const input = Number(record?.in ?? record?.input);
        const output = Number(record?.out ?? record?.output);
        if (!model.trim() || !Number.isFinite(input) || !Number.isFinite(output) || input < 0 || output < 0) {
            problems.push(`price for "${model}" needs non-negative numbers in and out (per million tokens)`);
            continue;
        }
        prices.push({ model: model.trim(), inputPerMillion: input, outputPerMillion: output });
    }
    return { prices, problems };
}

/** The most specific price for a model: exact, then the longest `prefix*`, then `*`. */
export function priceFor(prices: readonly ModelPrice[], model: string | null | undefined): ModelPrice | null {
    const id = (model ?? '').toLowerCase();
    if (!id) return prices.find((price) => price.model === '*') ?? null;
    const exact = prices.find((price) => price.model.toLowerCase() === id);
    if (exact) return exact;
    const prefixes = prices.filter((price) => price.model.endsWith('*') && price.model !== '*' && id.startsWith(price.model.slice(0, -1).toLowerCase())).sort((a, b) => b.model.length - a.model.length);
    return prefixes[0] ?? prices.find((price) => price.model === '*') ?? null;
}

export function estimateCost(usage: { promptTokens: number; completionTokens: number }, price: ModelPrice): number {
    return (usage.promptTokens * price.inputPerMillion + usage.completionTokens * price.outputPerMillion) / 1_000_000;
}

/** "USD 0.042": enough digits for a cheap job, two for an expensive one. */
export function formatCost(amount: number, currency: string): string {
    if (amount === 0) return `${currency} 0`;
    if (amount < 0.001) return `< ${currency} 0.001`;
    return `${currency} ${amount < 1 ? amount.toFixed(3) : amount.toFixed(2)}`;
}
