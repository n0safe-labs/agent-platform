import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ADVISOR_TOOLS, blocking, fixPrompt, parsePhases, parseVerdict, runPhases, verdictCard, withAdvice, withNotes } from './phases.mjs';

const verdictText = (verdict, issues = [], before = 'Looked at the diff.') => `${before}\n\`\`\`agent-verdict\n${JSON.stringify({ verdict, issues })}\n\`\`\``;

function harness({ main, advisor = async () => 'Start in src/a.ts.', verifier = async () => verdictText('approve') }) {
    const calls = { main: [], advisor: 0, verifier: 0, cards: [], problems: [] };
    const results = [...main];
    return {
        calls,
        options: {
            task: 'TASK',
            runMain: async (prompt) => { calls.main.push(prompt); return results.shift(); },
            runAdvisor: async (prompt) => { calls.advisor += 1; return advisor(prompt); },
            runVerifier: async (prompt) => { calls.verifier += 1; return verifier(prompt); },
            card: (card) => calls.cards.push(card),
            onProblem: (name, error) => calls.problems.push([name, String(error?.message ?? error)]),
        },
    };
}

test('phases come from a comma list and ignore anything else', () => {
    assert.deepEqual([...parsePhases('advisor, verifier')].sort(), ['advisor', 'verifier']);
    assert.deepEqual([...parsePhases('verifier,nonsense,')], ['verifier']);
    assert.equal(parsePhases(undefined).size, 0);
});

test('the advisor and verifier are read-only by construction: their tools cannot change files', () => {
    for (const name of ['write_file', 'replace_in_file', 'delete_file', 'move_file', 'run_command', 'todo_write']) assert.ok(!ADVISOR_TOOLS.includes(name), `${name} must not be offered`);
    assert.ok(ADVISOR_TOOLS.includes('git_diff'));
});

test('a verdict is read from its block, validated and cleaned', () => {
    const ok = parseVerdict(verdictText('changes', [{ severity: 'blocker', file: 'a.ts', what: 'Missing null check' }, { severity: 'weird', what: 'x' }, { severity: 'minor', what: '' }]));
    assert.equal(ok.verdict, 'changes');
    assert.deepEqual(ok.issues.map((issue) => issue.severity), ['blocker', 'minor']);
    assert.equal(ok.notes, 'Looked at the diff.');
    assert.equal(parseVerdict('no block here'), null);
    assert.equal(parseVerdict('```agent-verdict\n{not json}\n```'), null);
    assert.equal(parseVerdict(verdictText('maybe')), null);
    assert.deepEqual(blocking(ok.issues).map((issue) => issue.what), ['Missing null check']);
});

test('advice is added to the task as suggestions, and nothing is added when there is none', () => {
    assert.match(withAdvice('TASK', 'Start in src/a.ts.'), /Advisor's notes[\s\S]*suggestions, not instructions[\s\S]*Start in src\/a\.ts\./);
    assert.equal(withAdvice('TASK', '   '), 'TASK');
});

test('minor notes are appended only when there are some', () => {
    assert.equal(withNotes('Done.', []), 'Done.');
    assert.equal(withNotes('Done.', [{ severity: 'blocker', file: '', what: 'x' }]), 'Done.');
    assert.match(withNotes('Done.', [{ severity: 'minor', file: 'b.ts', what: 'Rename the helper' }]), /not blocking:\*\*\n- `b\.ts`: Rename the helper/);
});

test('without phases the run is just the run', async () => {
    const { calls, options } = harness({ main: [{ summary: 'Done.' }] });
    const result = await runPhases({ ...options, phases: new Set() });
    assert.equal(result.summary, 'Done.');
    assert.deepEqual([calls.advisor, calls.verifier, calls.main.length], [0, 0, 1]);
});

test('the advisor goes first and its notes reach the run, with a card', async () => {
    const { calls, options } = harness({ main: [{ summary: 'Done.' }] });
    await runPhases({ ...options, phases: new Set(['advisor']) });
    assert.match(calls.main[0], /Advisor's notes/);
    assert.equal(calls.cards[0].key, 'advisor');
    assert.equal(calls.cards.at(-1).key, 'advisor');
    assert.equal(calls.verifier, 0);
});

test('an approving verifier leaves the work as it is, with its minor notes', async () => {
    const { calls, options } = harness({ main: [{ summary: 'Done.' }], verifier: async () => verdictText('approve', [{ severity: 'minor', file: 'a.ts', what: 'Add a test later' }]) });
    const result = await runPhases({ ...options, phases: new Set(['verifier']) });
    assert.match(result.summary, /^Done\.\n\n\*\*Noted by the verifier/);
    assert.equal(calls.main.length, 1);
    assert.match(calls.cards.at(-1).title, /approved, with notes/);
});

test('a real problem gets exactly one fix round, and the fixed summary wins', async () => {
    const issue = { severity: 'blocker', file: 'a.ts', what: 'Breaks the login flow' };
    const { calls, options } = harness({ main: [{ summary: 'First try.' }, { summary: 'Fixed it.' }], verifier: async () => verdictText('changes', [issue]) });
    const result = await runPhases({ ...options, phases: new Set(['verifier']) });
    assert.equal(calls.verifier, 1, 'the verifier does not review the fix, so there is no loop');
    assert.equal(calls.main.length, 2);
    assert.match(calls.main[1], /found problems[\s\S]*Breaks the login flow/);
    assert.equal(result.summary, 'Fixed it.');
    assert.match(calls.cards.at(-1).title, /fixed in one round/);
});

test('if the fix round cannot finish, the first result stands', async () => {
    const issue = { severity: 'major', file: '', what: 'Wrong table' };
    const { calls, options } = harness({ main: [{ summary: 'First try.' }, { summary: '', questions: ['Which table?'] }], verifier: async () => verdictText('changes', [issue]) });
    const result = await runPhases({ ...options, phases: new Set(['verifier']) });
    assert.equal(result.summary, 'First try.');
    assert.match(calls.cards.at(-1).title, /problems remain/);
});

test('nothing is verified when the run asked a question, asked for access or has no answer', async () => {
    for (const first of [{ summary: '', questions: ['Which one?'] }, { summary: 'Need more.\n```agent-access\n{"requests":[]}\n```' }, { summary: '  ' }]) {
        const { calls, options } = harness({ main: [first] });
        const result = await runPhases({ ...options, phases: new Set(['verifier']) });
        assert.equal(result, first);
        assert.equal(calls.verifier, 0);
    }
});

test('a phase that breaks or answers nonsense never holds the work back', async () => {
    const broken = harness({ main: [{ summary: 'Done.' }], advisor: async () => { throw new Error('model down'); }, verifier: async () => { throw new Error('model down'); } });
    const result = await runPhases({ ...broken.options, phases: new Set(['advisor', 'verifier']) });
    assert.equal(result.summary, 'Done.');
    assert.deepEqual(broken.calls.problems.map(([name]) => name), ['advisor', 'verifier']);
    assert.doesNotMatch(broken.calls.main[0], /Advisor's notes/);

    const vague = harness({ main: [{ summary: 'Done.' }], verifier: async () => 'Looks fine to me.' });
    assert.equal((await runPhases({ ...vague.options, phases: new Set(['verifier']) })).summary, 'Done.');
    assert.match(vague.calls.cards.at(-1).title, /no verdict/);
});

test('the fix prompt names only the problems that block', () => {
    const text = fixPrompt('TASK', 'did things', [{ severity: 'minor', file: '', what: 'nit' }, { severity: 'major', file: 'b.ts', what: 'real problem' }]);
    assert.match(text, /1\. \[major\] b\.ts: real problem/);
    assert.doesNotMatch(text, /nit/);
    assert.equal(verdictCard({ issues: [] }, 'approved').title, 'Verifier: approved');
});
