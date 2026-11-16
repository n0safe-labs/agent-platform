import { describe, expect, it } from 'vitest';
import { LIMIT_KEYS, runtimeLimitEnv, summarizeRuntimeLimits } from './runtime-limits';

const card = (key: string, tag: string, payload: unknown) => ({ type: 'agent.present', payload: { card: { key, title: key, body: `x\n\n\`\`\`${tag}\n${JSON.stringify(payload)}\n\`\`\`` } } });

describe('runtimeLimitEnv', () => {
    it('forwards only the guard variables the deployment set, trimmed', () => {
        const env = runtimeLimitEnv({ AGENT_RETRIEVAL_TOKENS: ' 900 ', AGENT_EDIT_SNAPSHOTS: '', AGENT_MODEL_FALLBACKS: '["cheap"]' });
        expect(env).toEqual({ AGENT_RETRIEVAL_TOKENS: '900', AGENT_MODEL_FALLBACKS: '["cheap"]' });
        expect(runtimeLimitEnv({})).toEqual({});
    });
});

describe('summarizeRuntimeLimits', () => {
    it('reduces every guard card to counts', () => {
        const events = [
            card(LIMIT_KEYS.budgets, 'agent-tool-budgets', { tools: [{ tool: 'read_file' }, { tool: 'run_command' }], refused: 1 }),
            card(LIMIT_KEYS.retrieval, 'agent-retrieval', { citations: [{ citation: 'src/a.ts:1-20' }, { citation: 'src/b.ts:5-9' }], tokens: 420, dropped: 2 }),
            card(LIMIT_KEYS.snapshots, 'agent-edit-snapshots', { files: [{ path: 'a.txt' }], totalBytes: 2048 }),
            card(LIMIT_KEYS.outputDiffs, 'agent-output-diffs', { diffs: [{ command: 'npm test', errors: 2 }, { command: 'bun run lint', errors: 0 }] }),
            card(LIMIT_KEYS.fallback, 'agent-model-fallback', { switches: [{ from: 'primary', to: 'backup' }] }),
        ];
        expect(summarizeRuntimeLimits(events)).toEqual({
            any: true,
            budgets: { tools: 2, refused: 1 },
            retrieval: { citations: ['src/a.ts:1-20', 'src/b.ts:5-9'], tokens: 420, dropped: 2 },
            snapshots: { files: 1, totalBytes: 2048 },
            outputDiffs: { commands: 2, errors: 2 },
            fallback: { from: 'primary', to: 'backup' },
        });
    });

    it('keeps the newest card and ignores malformed ones', () => {
        const events = [
            card(LIMIT_KEYS.budgets, 'agent-tool-budgets', { tools: [], refused: 0 }),
            card(LIMIT_KEYS.budgets, 'agent-tool-budgets', { tools: [{ tool: 'read_file' }], refused: 3 }),
            { type: 'agent.present', payload: { card: { key: LIMIT_KEYS.retrieval, body: '```agent-retrieval\n{not json\n```' } } },
        ];
        const summary = summarizeRuntimeLimits(events);
        expect(summary.budgets).toEqual({ tools: 1, refused: 3 });
        expect(summary.retrieval).toBeNull();
        expect(summary.any).toBe(true);
    });

    it('reports nothing for a run without guard cards', () => {
        expect(summarizeRuntimeLimits([{ type: 'agent.prompt', payload: {} }])).toEqual({
            any: false,
            budgets: null,
            retrieval: null,
            snapshots: null,
            outputDiffs: null,
            fallback: null,
        });
    });
});
