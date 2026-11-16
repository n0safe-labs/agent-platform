// Model fallback chain: when a provider keeps failing (its own retries are already exhausted by `complete`), the run may
// continue on a configured fallback provider/model instead of throwing the work away. The chain is bounded, records the
// switch once, and refuses to switch on the wrap-up step or during publication: a result is never half-published by a
// model nobody reviewed.
const MAX_FALLBACKS = 3;

const int = (value, min, max, fallback) => {
    const parsed = Number.parseInt(value ?? '', 10);
    return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
};

const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const httpUrl = (value) => (typeof value === 'string' && /^https?:\/\/[^\s]+$/i.test(value.trim()) ? value.trim().replace(/\/+$/, '') : '');

/**
 * `AGENT_MODEL_FALLBACKS` is JSON: `[{"model":"...","baseUrl":"https://...","apiKey":"..."}]`, or a plain model id /
 * comma list. Entries without a model are dropped; the first `AGENT_MODEL_SWITCHES` (default 1) are usable.
 */
export function readModelFallback(env = process.env) {
    const raw = String(env.AGENT_MODEL_FALLBACKS ?? '').trim();
    if (!raw) return { enabled: false, fallbacks: [], maxSwitches: 1 };
    let parsed = null;
    if (raw.startsWith('[') || raw.startsWith('{')) {
        try {
            parsed = JSON.parse(raw);
        } catch {
            parsed = null;
        }
    } else {
        parsed = raw.split(',').map((entry) => entry.trim()).filter(Boolean);
    }
    const list = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
    const seen = new Set();
    const fallbacks = [];
    for (const entry of list) {
        const value = typeof entry === 'string' ? { model: entry } : entry && typeof entry === 'object' ? entry : null;
        const model = text(value?.model, 200);
        if (!model) continue;
        const baseUrl = httpUrl(value?.baseUrl);
        const key = `${baseUrl}|${model}`;
        if (seen.has(key)) continue;
        seen.add(key);
        fallbacks.push({ model, ...(baseUrl ? { baseUrl } : {}), ...(text(value?.apiKey, 400) ? { apiKey: text(value.apiKey, 400) } : {}) });
        if (fallbacks.length >= MAX_FALLBACKS) break;
    }
    return { enabled: fallbacks.length > 0, fallbacks, maxSwitches: int(env.AGENT_MODEL_SWITCHES, 1, MAX_FALLBACKS, 1) };
}

/**
 * The per-run chain. `decide` is called once after a failed provider call; it returns the switch to make (already
 * recorded) or null. Publication and the wrap-up step are explicitly excluded.
 */
export class ModelFallbackChain {
    constructor({ fallbacks = [], maxSwitches = 1, clock = Date.now } = {}) {
        this.fallbacks = Array.isArray(fallbacks) ? fallbacks : [];
        this.maxSwitches = Math.max(0, Math.min(MAX_FALLBACKS, Number(maxSwitches) || 0));
        this.clock = clock;
        this.switches = [];
    }

    enabled() {
        return this.fallbacks.length > 0 && this.switches.length < this.maxSwitches;
    }

    decide({ model = '', baseUrl = '', step = null, lastStep = false, publication = false, error = null } = {}) {
        if (publication) return null;
        if (lastStep) return null;
        if (this.switches.length >= this.maxSwitches) return null;
        const target = this.fallbacks.find((entry) => entry.model !== model || (entry.baseUrl && entry.baseUrl !== baseUrl));
        if (!target) return null;
        const record = {
            from: model,
            to: target.model,
            ...(target.baseUrl && target.baseUrl !== baseUrl ? { baseUrl: target.baseUrl } : {}),
            reason: `provider failure: ${text(error?.message ?? error, 200) || 'the provider call failed'}`,
            ...(step ? { step } : {}),
            at: this.clock(),
        };
        this.switches.push(record);
        return { provider: target, record };
    }

    any() {
        return this.switches.length > 0;
    }

    snapshot() {
        return { switches: [...this.switches], maxSwitches: this.maxSwitches };
    }

    card() {
        if (!this.switches.length) return null;
        const latest = this.switches.at(-1);
        return {
            key: 'model-fallback',
            title: 'Model fallback',
            tone: 'warning',
            body: `The provider failed and the run continued on \`${latest.to}\`${latest.baseUrl ? ` (${latest.baseUrl})` : ''}. ${latest.reason}. No further switch happens in this run.\n\n\`\`\`agent-model-fallback\n${JSON.stringify(this.snapshot())}\n\`\`\``,
            facts: [
                { label: 'From', value: latest.from || '—' },
                { label: 'To', value: latest.to },
                { label: 'Switches', value: `${this.switches.length}/${this.maxSwitches}` },
            ],
        };
    }
}
