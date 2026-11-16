import { describe, expect, it } from 'vitest';
import { runtimeFeaturesOf } from './agent-runtime-features';

const card = (payload: unknown, key = 'runtime-features') => ({ kind: 'present' as const, card: { key, title: 'Runtime safeguards', body: `x\n\n\`\`\`agent-runtime-features\n${JSON.stringify(payload)}\n\`\`\`` } });

const session = (items: unknown[]) => ({ items } as never);

const payload = {
    repairs: [{ tool: 'read_file', step: 2, repairs: [{ field: 'start_line', kind: 'type', from: '"3"', to: '3' }] }],
    summaries: [{ tool: 'run_command', chars: 42_000, lines: 900, errors: 2, rawPath: '.agent-artifacts/tool-outputs/x.txt' }],
    downgrades: [{ phase: 'plan', from: 'strong', to: 'cheap', reason: 'budget pressure 91%' }],
    failures: [{ ids: ['lock'], reasons: ['same path'] }],
    testFix: { triggered: true, remaining: 1, commands: ['npm test'] },
};

describe('runtimeFeaturesOf', () => {
    it('reads the newest runtime-safeguard payload', () => {
        const features = runtimeFeaturesOf(session([card({ repairs: [], summaries: [], downgrades: [], failures: [], testFix: { triggered: false, remaining: 0 } }), card(payload)]));
        expect(features?.repairs).toHaveLength(1);
        expect(features?.summaries[0]?.chars).toBe(42_000);
        expect(features?.downgrades[0]?.to).toBe('cheap');
        expect(features?.failures[0]?.ids).toEqual(['lock']);
        expect(features?.testFix).toEqual({ triggered: true, remaining: 1, commands: ['npm test'] });
    });

    it('ignores other cards, malformed payloads and the empty payload', () => {
        expect(runtimeFeaturesOf(session([card(payload, 'context-budget')]))).toBeNull();
        expect(runtimeFeaturesOf(session([{ kind: 'present', card: { key: 'runtime-features', body: '```agent-runtime-features\n{not json\n```' } }]))).toBeNull();
        expect(runtimeFeaturesOf(session([card({ repairs: [], summaries: [], downgrades: [], failures: [] })]))).toBeNull();
        expect(runtimeFeaturesOf(session([]))).toBeNull();
    });

    it('keeps the previous valid payload when a later card is broken', () => {
        const features = runtimeFeaturesOf(session([card(payload), { kind: 'present', card: { key: 'runtime-features', body: 'broken' } }]));
        expect(features?.downgrades[0]?.to).toBe('cheap');
    });

    it('tolerates a card with missing or mistyped lists', () => {
        const features = runtimeFeaturesOf(session([card({ repairs: 'nope', summaries: null, downgrades: {}, failures: [], testFix: { triggered: true, remaining: 0 } })]));
        expect(features).toMatchObject({ repairs: [], summaries: [], downgrades: [], failures: [] });
    });
});
