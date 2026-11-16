import assert from 'node:assert/strict';
import test from 'node:test';
import { approvalFor, matchesToolPattern, phaseModelFor, readHarnessConfig, readHarnessEnvironments, readPhaseModels } from './harness-policy.mjs';
import { renderHookReport, runHook, runHooks } from './harness-hooks.mjs';
import { alreadyRepaired, remainingProblem, repairMessage, validateOutput } from './output-guard.mjs';

test('tool approval patterns and precedence', () => {
    assert.equal(matchesToolPattern('write_*', 'write_file'), true);
    assert.equal(matchesToolPattern('write_*', 'read_file'), false);
    const rules = [
        { tool: 'write_*', mode: 'after' },
        { tool: 'write_file', mode: 'before' },
    ];
    assert.equal(approvalFor(rules, 'write_file'), 'before');
    assert.equal(approvalFor(rules, 'write_other'), 'after');
    assert.equal(approvalFor(rules, 'read_file'), 'none');
});

test('phase models parse and clamp temperature', () => {
    const models = readPhaseModels(JSON.stringify({ implement: { model: 'strong', temperature: 9 } }));
    assert.deepEqual(models, { implement: { model: 'strong', temperature: 2 } });
    assert.deepEqual(phaseModelFor(models, 'implement'), { model: 'strong', temperature: 2 });
    assert.equal(phaseModelFor(models, 'plan'), null);
});

test('hooks are opt-in and selection is by event and glob', () => {
    const raw = JSON.stringify([{ id: 'lint', event: 'after_tool', tools: ['write_*'], command: 'true' }]);
    assert.deepEqual(readHarnessConfig({ AGENT_HARNESS_HOOKS: raw }).hooks, []);
    const config = readHarnessConfig({ AGENT_HARNESS_HOOKS: raw, AGENT_HARNESS_HOOKS_ENABLED: '1' });
    assert.equal(config.hooks.length, 1);
    assert.equal(config.hooks[0].timeoutMs, 30000);
});

test('harness environment dependencies refuse clearly', () => {
    const missing = readHarnessEnvironments({ AGENT_HARNESS_ENVIRONMENTS_REQUIRED: JSON.stringify([{ name: 'db', kind: 'postgres' }]) });
    assert.equal(missing.ok, false);
    assert.match(missing.refusal, /db/);
    const attached = readHarnessEnvironments({
        AGENT_HARNESS_ENVIRONMENTS_REQUIRED: JSON.stringify([{ name: 'db', kind: 'postgres' }]),
        AGENT_HARNESS_ENVIRONMENTS: JSON.stringify([{ name: 'db', kind: 'postgres', url: 'postgres://db' }]),
    });
    assert.equal(attached.ok, true);
});

test('a hook really runs in the sandbox with a bounded timeout', async () => {
    const result = await runHook({ command: 'node --version', timeoutMs: 5000 });
    assert.equal(result.ok, true);
    assert.match(result.output, /^v\d+/);
});

test('a hook failure is reported, and a timeout is bounded', async () => {
    const results = await runHooks([{ id: 'fmt', event: 'after_tool', tools: [], command: 'formatter', timeoutMs: 100 }], 'after_tool', 'write_file', {
        run: async () => ({ code: 1, stdout: 'bad format', stderr: '' }),
    });
    assert.equal(results[0].ok, false);
    assert.match(renderHookReport(results), /bad format/);

    const timedOut = await runHook({ command: 'slow', timeoutMs: 100 }, { run: async () => { throw Object.assign(new Error('killed'), { killed: true }); } });
    assert.equal(timedOut.ok, false);
    assert.equal(timedOut.timedOut, true);
});

test('output contract validates JSON and patches', () => {
    const contract = { format: 'json', fields: ['patch'], schema: JSON.stringify({ required: ['ok'], properties: { ok: { type: 'boolean' } } }) };
    assert.equal(validateOutput('{"patch":"x","ok":true}', contract).ok, true);
    assert.deepEqual(validateOutput('{"patch":"x","ok":"no"}', contract).problems, ['$.ok must be boolean, got string']);
    assert.equal(validateOutput('not json', contract).ok, false);
    assert.equal(validateOutput('diff --git a/x b/x', { format: 'patch', fields: [], schema: '' }).ok, true);
});

test('one repair turn is detected and the remaining problem is reported', () => {
    const message = repairMessage(['missing field "patch"']);
    assert.equal(alreadyRepaired([{ role: 'user', content: message }]), true);
    assert.equal(alreadyRepaired([{ role: 'user', content: 'hello' }]), false);
    assert.match(remainingProblem(['missing field "patch"']), /missing field/);
});
