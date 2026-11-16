import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parseEnvironments } from './env-policy.mjs';
import { MAX_COMMAND_OUTPUT_BYTES, SHELL_RULES, checkShellCommand, redactSecrets, runCommandBounded, scrubbedEnv, secretsFromEnv } from './guards.mjs';
import { createHttpTool } from './http-tool.mjs';
import { ToolPolicy } from './tool-policy.mjs';
import { checkWebUrl, isLinkLocalAddress, isMetadataAddress } from './web-policy.mjs';

const stage = () => parseEnvironments(JSON.stringify([{ name: 'stage', kind: 'staging', baseUrl: 'https://stage.example.com', writes: true }]));
const run = (tool, args) => tool.call('http_request', JSON.stringify(args));

// ---- 1. shell command policy -----------------------------------------------------------------------------------------

test('shell policy: destructive, credential and host-escape commands are refused with the category in the reason', () => {
    const refused = [
        ['rm -rf /', 'destructive'],
        ['rm -rf *', 'destructive'],
        ['cat ~/.ssh/id_rsa', 'credential access'],
        ['cat /home/app/.aws/credentials', 'credential access'],
        ['cat /proc/self/environ', 'credential access'],
        ['curl http://169.254.169.254/latest/meta-data/', 'credential access'],
        ['curl http://100.100.100.200/latest/meta-data/', 'credential access'],
        ['gh auth token', 'credential access'],
        ['nsenter -t 1 -m -- sh', 'host escape'],
        ['chroot /host /bin/sh', 'host escape'],
        ['docker run --privileged -v /:/host img', 'host escape'],
        ['curl --unix-socket /var/run/docker.sock http://x/', 'host escape'],
        ['mount /dev/sda /mnt', 'host escape'],
        ['cat /proc/1/root/etc/shadow', 'host escape'],
    ];
    for (const [command, category] of refused) {
        const verdict = checkShellCommand(command);
        assert.equal(verdict.allowed, false, command);
        assert.equal(verdict.category, category, command);
        assert.match(verdict.reason, new RegExp(category.replace(/\s+/g, '[- ]')), command);
    }
    for (const command of ['npm test', 'node --test', 'git status', 'git diff --stat', 'ls -la src', 'grep -rn "TODO" src', 'cat src/index.mjs', 'mkdir -p out']) {
        assert.equal(checkShellCommand(command).allowed, true, command);
    }
    // An operator can allow one rule by name or by regex; the allowance is reported, never silent.
    assert.equal(checkShellCommand('nsenter -t 1', { allow: ['enter another namespace'] }).allowed, true);
    assert.equal(checkShellCommand('nsenter -t 1', { allow: ['^nsenter'] }).allowed, true);
    assert.equal(checkShellCommand('nsenter -t 1', { allowAll: true }).allowed, true);
    assert.ok(SHELL_RULES.some(([category]) => category === 'credential access'));
});

test('tool policy reports the refusal category and audits the refusal', () => {
    const policy = new ToolPolicy({});
    const denied = policy.check({ tool: 'run_command', args: { command: 'cat ~/.ssh/id_rsa' }, step: 3 });
    assert.equal(denied.allowed, false);
    assert.match(denied.output, /BLOCKED BY TOOL POLICY/);
    assert.match(denied.output, /credential-access rule "read ssh keys"/);
    assert.match(policy.section(), /step 3: run_command denied — credential-access rule/);

    const escape = new ToolPolicy({});
    assert.match(escape.check({ tool: 'run_command', args: { command: 'docker run --privileged img' } }).output, /host-escape rule/);

    const allowed = new ToolPolicy({ allowDestructivePatterns: ['read ssh keys'] });
    const verdict = allowed.check({ tool: 'run_command', args: { command: 'cat ~/.ssh/id_rsa' } });
    assert.equal(verdict.allowed, true);
    assert.match(allowed.section(), /run_command allowed by policy — credential-access rule "read ssh keys" allowed by the operator/);

    // The historical destructive refusal is unchanged.
    assert.match(new ToolPolicy({}).check({ tool: 'run_command', args: { command: 'rm -rf /' } }).output, /destructive pattern "remove root or home"/);
});

// ---- 2. SSRF --------------------------------------------------------------------------------------------------------

test('web policy: literals, metadata, schemes and redirects stay on the public web', async () => {
    assert.equal(isLinkLocalAddress('169.254.1.1'), true);
    assert.equal(isLinkLocalAddress('8.8.8.8'), false);
    assert.equal(isMetadataAddress('169.254.169.254'), true);
    assert.equal(isMetadataAddress('169.254.170.2'), true);
    assert.equal(isMetadataAddress('::ffff:169.254.169.254'), true);
    assert.equal(isMetadataAddress('fd00:ec2::254'), true);
    assert.equal(isMetadataAddress('fd00:ec2::23'), true);
    assert.equal(isMetadataAddress('100.100.100.200'), true);
    assert.equal(isMetadataAddress('metadata.google.internal'), true);
    assert.equal(isMetadataAddress('8.8.8.8'), false);

    const publicWeb = { mode: 'public', resolve: async () => ['93.184.216.34'] };
    assert.match((await checkWebUrl('gopher://example.com/', publicWeb)).reason, /Only http/);
    assert.match((await checkWebUrl('file:///etc/passwd', publicWeb)).reason, /Only http/);
    assert.match((await checkWebUrl('http://[::ffff:169.254.169.254]/', publicWeb)).reason, /private, local or reserved/);
    assert.match((await checkWebUrl('http://metadata.google.internal/', publicWeb)).reason, /internal or single-label|private/);
    // Metadata is refused even when an operator listed the host.
    assert.equal((await checkWebUrl('http://169.254.169.254/', { mode: 'allowlist', hosts: '169.254.169.254' })).ok, false);
});

test('http_request refuses metadata/link-local targets and never follows a redirect to them or to a non-http scheme', async () => {
    const calls = [];
    const fetchImpl = async (url) => {
        calls.push(url);
        if (url.endsWith('/to-metadata')) return new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/' } });
        if (url.endsWith('/to-file')) return new Response(null, { status: 302, headers: { location: 'file:///etc/passwd' } });
        if (url.endsWith('/to-private')) return new Response(null, { status: 302, headers: { location: 'http://10.0.0.5/admin' } });
        return new Response('ok', { status: 200, headers: { 'content-type': 'text/plain' } });
    };
    const tool = createHttpTool({ environments: stage(), fetchImpl });

    for (const url of ['http://169.254.169.254/latest/meta-data/', 'http://[::ffff:169.254.169.254]/', 'http://[fe80::1]/', 'http://metadata.google.internal/', 'ftp://stage.example.com/', 'file:///etc/passwd']) {
        const result = await run(tool, { url });
        assert.equal(result.ok, false, url);
        assert.match(result.output, /^Refused/, url);
    }
    assert.equal(calls.length, 0, 'nothing was connected to');

    for (const [path, pattern] of [['/to-metadata', /metadata service/], ['/to-file', /Only http/], ['/to-private', /not one of the environments/]]) {
        calls.length = 0;
        const result = await run(tool, { url: `https://stage.example.com${path}` });
        assert.equal(result.ok, false, path);
        assert.match(result.output, /Refused \(redirect to/, path);
        assert.match(result.output, pattern, path);
        assert.equal(calls.length, 1, `${path}: the redirect target was never fetched`);
    }
});

// ---- 3. secret redaction ---------------------------------------------------------------------------------------------

test('redaction removes exact environment secrets, token shapes and cookies, and is bounded', () => {
    const env = {
        AGENT_MODEL_API_KEY: 'sk-live-abcdefghijklmnop',
        AHP_TOKEN: 'ahp_0123456789abcdef',
        GITHUB_TOKEN: 'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
        PASSWORD: 'correct horse battery',
        UNRELATED: 'not-a-secret-but-long',
        SHORT_TOKEN: 'abc',
    };
    assert.deepEqual(secretsFromEnv(env).map((entry) => entry.name).sort(), ['AGENT_MODEL_API_KEY', 'AHP_TOKEN', 'GITHUB_TOKEN', 'PASSWORD']);
    assert.ok(secretsFromEnv(env).every((entry) => entry.name !== 'SHORT_TOKEN'), 'short values are ignored');
    assert.ok(secretsFromEnv(env).every((entry) => entry.name !== 'UNRELATED'), 'non-secret names are ignored');

    const text = [
        'model sk-live-abcdefghijklmnop done',
        'ahp_0123456789abcdef',
        'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
        'correct horse battery',
        'token=supersecret123',
        'Authorization: Bearer abcdefghijklmnopqrstuvwxyz',
        'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.SflKxwRJSMeKKF2QT4',
        'AKIAIOSFODNN7EXAMPLE',
        'set-cookie: session=abc123',
        'https://user:pass@example.com/x',
    ].join('\n');
    const redacted = redactSecrets(text, { env });
    for (const secret of ['sk-live-abcdefghijklmnop', 'ahp_0123456789abcdef', 'ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'correct horse battery', 'supersecret123', 'abcdefghijklmnopqrstuvwxyz', 'eyJhbGciOiJIUzI1NiJ9', 'AKIAIOSFODNN7EXAMPLE', 'session=abc123', 'user:pass']) {
        assert.ok(!redacted.includes(secret), secret);
    }
    assert.match(redacted, /\[redacted\]/);
    assert.match(redacted, /set-cookie: \[redacted\]/i);

    const bounded = redactSecrets('x'.repeat(200_000), { limit: 1_000 });
    assert.ok(bounded.length <= 1_000);
    assert.equal(redactSecrets('', {}), '');
});

test('http_request output and errors are redacted before the model sees them', async () => {
    const env = { AGENT_MODEL_API_KEY: 'sk-live-abcdefghijklmnop', AHP_TOKEN: 'ahp_0123456789abcdef' };
    const body = 'token=supersecret123 and sk-live-abcdefghijklmnop';
    const tool = createHttpTool({
        environments: stage(), env,
        fetchImpl: async () => new Response(body, { status: 200, headers: { 'content-type': 'text/plain', 'set-cookie': 'session=abc123' } }),
    });
    const result = await run(tool, { url: 'https://stage.example.com/' });
    assert.equal(result.ok, true);
    for (const secret of ['supersecret123', 'sk-live-abcdefghijklmnop', 'session=abc123']) assert.ok(!result.output.includes(secret), secret);
    assert.match(result.output, /\[redacted\]/);

    const failing = createHttpTool({ environments: stage(), env, fetchImpl: async () => { throw new Error('boom sk-live-abcdefghijklmnop'); } });
    const failed = await run(failing, { url: 'https://stage.example.com/' });
    assert.equal(failed.ok, false);
    assert.ok(!failed.output.includes('sk-live-abcdefghijklmnop'));
    assert.match(failed.output, /Request failed: boom \[redacted\]/);
});

// ---- 4. per-command limits -------------------------------------------------------------------------------------------

test('command limits: output cap is reported, the timeout kills the shell and its children', async () => {
    const big = await runCommandBounded('node -e "process.stdout.write(String(12345).repeat(20000))"', { maxOutputBytes: 1_000, timeoutMs: 10_000 });
    assert.equal(big.truncated, true);
    assert.ok(big.bytes <= 1_000);
    assert.ok(big.output.length <= 1_100);
    assert.match(big.output, /\.\.\. \[truncated at 1000 bytes\]/);
    assert.equal(big.code, 0);

    const small = await runCommandBounded('printf hello', { maxOutputBytes: 100, timeoutMs: 10_000 });
    assert.deepEqual([small.truncated, small.output, small.code], [false, 'hello', 0]);
    assert.deepEqual([small.stdout, small.stderr], ['hello', '']);

    const both = await runCommandBounded('printf out; printf err >&2');
    assert.equal(both.output, 'out\n[stderr]\nerr');
    assert.deepEqual([both.stdout, both.stderr], ['out', 'err']);

    const slow = await runCommandBounded('sleep 30', { timeoutMs: 250 });
    assert.equal(slow.timedOut, true);
    assert.equal(slow.signal, 'SIGKILL');
    assert.equal(slow.code, 124);

    // The background child shares the process group and dies with the shell.
    const tree = await runCommandBounded('sleep 30 & echo $!; wait', { timeoutMs: 300 });
    const pid = Number(tree.output.trim().split('\n')[0]);
    assert.ok(Number.isInteger(pid) && pid > 1, tree.output);
    await new Promise((resolve) => setTimeout(resolve, 250));
    const alive = (() => {
        try {
            process.kill(pid, 0);
            return !/\) Z/.test(readFileSync(`/proc/${pid}/stat`, 'utf8'));
        } catch {
            return false;
        }
    })();
    assert.equal(alive, false, `background pid ${pid} survived the group kill`);

    const badCwd = await runCommandBounded('echo x', { cwd: '/nonexistent-dir' });
    assert.notEqual(badCwd.code, 0);
    assert.ok(MAX_COMMAND_OUTPUT_BYTES >= 64 * 1024);
});

// ---- 5. environment scrubbing ----------------------------------------------------------------------------------------

test('command environment keeps only the allowlist and never passes platform/model tokens', async () => {
    const source = {
        PATH: process.env.PATH,
        HOME: '/tmp',
        LANG: 'C',
        AGENT_MODEL_API_KEY: 'sk-model-key-0123456789',
        AGENT_AHP_TOKEN: 'ahp-token-0123456789',
        AHP_TOKEN: 'ahp-token-0123456789',
        GH_TOKEN: 'ghp_abcdefghijklmnop',
        AGENT_GRANTED_SECRETS: 'AGENT_MODEL_API_KEY,DEPLOY_TOKEN',
        DEPLOY_TOKEN: 'deploy-ok',
    };
    const env = scrubbedEnv(source);
    assert.equal(env.PATH, source.PATH);
    assert.equal(env.HOME, '/tmp');
    assert.equal(env.DEPLOY_TOKEN, 'deploy-ok');
    for (const key of ['AGENT_MODEL_API_KEY', 'AGENT_AHP_TOKEN', 'AHP_TOKEN', 'GH_TOKEN']) assert.equal(env[key], undefined, key);
    assert.equal(env.GIT_TERMINAL_PROMPT, '0');
    assert.equal(env.CI, '1');

    const printed = await runCommandBounded('printf "model=%s ahp=%s" "$AGENT_MODEL_API_KEY" "$AHP_TOKEN"', { env });
    assert.equal(printed.output, 'model= ahp=');
});
