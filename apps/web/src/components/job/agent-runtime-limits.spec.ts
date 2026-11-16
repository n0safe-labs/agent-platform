import { describe, expect, it } from 'vitest';
import { runtimeLimitsOf } from './agent-runtime-limits';
import { needsHelpOf } from './agent-needs-help';

const card = (key: string, tag: string, payload: unknown) => ({ kind: 'present' as const, key: `${key}-1`, at: '2026-01-01T00:00:00.000Z', card: { key, title: key, body: `x\n\n\`\`\`${tag}\n${JSON.stringify(payload)}\n\`\`\`` } });
const session = (items: unknown[]) => ({ items } as never);

describe('runtimeLimitsOf', () => {
    it('reads every guard card from the session', () => {
        const limits = runtimeLimitsOf(
            session([
                card('tool-budgets', 'agent-tool-budgets', { warnAt: 0.8, refused: 2, tools: [{ tool: 'run_command', calls: 6, ms: 12_000, callLimit: 6, callsPct: 1 }] }),
                card('retrieval', 'agent-retrieval', { tokens: 300, budgetTokens: 600, dropped: 1, citations: [{ citation: 'src/a.ts:1-20', score: 4.2 }] }),
                card('edit-snapshots', 'agent-edit-snapshots', { files: [{ path: 'a.txt', bytes: 10, existed: true }], totalBytes: 10 }),
                card('command-output-diff', 'agent-output-diffs', { diffs: [{ command: 'npm test', summary: '+1 line, -1 line', errors: 1 }] }),
                card('model-fallback', 'agent-model-fallback', { switches: [{ from: 'primary', to: 'backup' }] }),
            ]),
        );
        expect(limits?.budgets).toMatchObject({ warnAt: 0.8, refused: 2 });
        expect(limits?.retrieval?.citations[0]?.citation).toBe('src/a.ts:1-20');
        expect(limits?.snapshots?.files).toHaveLength(1);
        expect(limits?.outputDiffs?.diffs[0]?.errors).toBe(1);
        expect(limits?.fallback?.switches[0]?.to).toBe('backup');
    });

    it('returns null when nothing was recorded and ignores other cards', () => {
        expect(runtimeLimitsOf(session([]))).toBeNull();
        expect(runtimeLimitsOf(session([card('context-budget', 'agent-budget', { total: 10 })]))).toBeNull();
        expect(runtimeLimitsOf(session([{ kind: 'present', key: 'x', at: '', card: { key: 'tool-budgets', title: 'x', body: '```agent-tool-budgets\n{oops\n```' } }]))).toBeNull();
    });
});

describe('needsHelpOf', () => {
    it('reads the escalation card and skips broken ones', () => {
        expect(needsHelpOf(session([card('needs-help', 'agent-needs-help', { question: 'Which branch?', assume: 'main', step: 3 })]))).toEqual({ question: 'Which branch?', assume: 'main', step: 3 });
        expect(needsHelpOf(session([card('needs-help', 'agent-needs-help', { question: '' })]))).toBeNull();
        expect(needsHelpOf(session([]))).toBeNull();
    });
});
