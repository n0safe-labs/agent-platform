import { describe, expect, it } from 'vitest';
import { parseRuntimeFeatures, runtimeFeatureCards, runtimeFeatureEvent, summarizeRuntimeFeatures } from './runtime-safeguards';

const card = (payload: unknown) => ({ type: 'agent.present', payload: { card: { key: 'runtime-features', title: 'Runtime safeguards', body: `Runtime safeguards applied to this run:\n\n\`\`\`agent-runtime-features\n${JSON.stringify(payload)}\n\`\`\`` } } });

const payload = {
    repairs: [{ tool: 'read_file', step: 2, repairs: [{ field: 'start_line', kind: 'type', from: '"3"', to: '3' }, { field: 'path', kind: 'extra-quotes' }] }],
    summaries: [{ tool: 'run_command', chars: 42_000, lines: 900, errors: 2, rawPath: '.agent-artifacts/tool-outputs/x.txt', step: 3 }],
    downgrades: [{ phase: 'plan', from: 'strong', to: 'cheap', reason: 'budget pressure 91%', step: 4 }],
    failures: [{ ids: ['lock'], reasons: ['same path'], step: 5 }],
    testFix: { triggered: true, remaining: 1, commands: ['npm test'], step: 6 },
};

describe('parseRuntimeFeatures', () => {
    it('validates the fenced card payload and flattens argument repairs', () => {
        const parsed = parseRuntimeFeatures(card(payload).payload.card.body);
        expect(parsed?.repairs).toHaveLength(2);
        expect(parsed?.repairs[0]).toMatchObject({ tool: 'read_file', field: 'start_line', kind: 'type', step: 2 });
        expect(parsed?.summaries[0]).toMatchObject({ tool: 'run_command', chars: 42_000, errors: 2 });
        expect(parsed?.testFix).toEqual({ triggered: true, remaining: 1, commands: ['npm test'] });
    });

    it('ignores malformed, empty and foreign cards', () => {
        expect(parseRuntimeFeatures('no fence here')).toBeNull();
        expect(parseRuntimeFeatures('```agent-runtime-features\n{not json\n```')).toBeNull();
        expect(parseRuntimeFeatures('```agent-runtime-features\n{}\n```')).toBeNull();
        expect(runtimeFeatureCards([{ type: 'agent.present', payload: { card: { key: 'context-budget', body: 'x' } } }])).toEqual([]);
    });

    it('bounds every list it keeps', () => {
        const huge = {
            repairs: Array.from({ length: 60 }, (_, index) => ({ tool: `t${index}`, repairs: [{ field: 'f', kind: 'type' }] })),
            summaries: Array.from({ length: 40 }, () => ({ tool: 'run_command', chars: 1 })),
            downgrades: Array.from({ length: 20 }, (_, index) => ({ phase: 'plan', from: 'a', to: `cheap${index}`, reason: 'x' })),
            failures: Array.from({ length: 30 }, () => ({ ids: ['x'] })),
        };
        const fenced = parseRuntimeFeatures(`\`\`\`agent-runtime-features\n${JSON.stringify(huge)}\n\`\`\``);
        expect(fenced?.repairs).toHaveLength(20);
        expect(fenced?.summaries).toHaveLength(10);
        expect(fenced?.downgrades).toHaveLength(5);
        expect(fenced?.failures).toHaveLength(10);
    });

    it('reads the card out of payload.card and payload alike', () => {
        const fromPayload = { type: 'agent.present', payload: { key: 'runtime-features', body: card(payload).payload.card.body } };
        expect(runtimeFeatureCards([card(payload), fromPayload])).toHaveLength(2);
    });
});

describe('summarizeRuntimeFeatures', () => {
    it('summarises the latest card and every distinct downgrade across the run', () => {
        const earlier = { ...payload, downgrades: [{ phase: 'plan', from: 'strong', to: 'cheap', reason: 'budget' }] };
        const later = { ...payload, downgrades: [{ phase: 'plan', from: 'strong', to: 'cheap', reason: 'budget' }, { phase: 'explore', from: 'm', to: 'cheap-2', reason: 'budget' }] };
        const summary = summarizeRuntimeFeatures([card(earlier), card(later)]);
        expect(summary).toMatchObject({ any: true, repairs: 2, summaries: 1, downgrades: 2, failureWarnings: 1 });
        expect(summary.downgradedTo).toEqual(['cheap', 'cheap-2']);
        expect(summary.testFix).toMatchObject({ remaining: 1 });
    });

    it('is inert for a job with no safeguards', () => {
        const summary = summarizeRuntimeFeatures([{ type: 'agent.message', payload: { body: 'hello' } }]);
        expect(summary).toEqual({ any: false, repairs: 0, summaries: 0, downgrades: 0, failureWarnings: 0, downgradedTo: [], testFix: null });
        expect(runtimeFeatureEvent([])).toBeNull();
        expect(runtimeFeatureEvent([card(payload)])?.type).toBe('agent.runtime_features');
    });
});
