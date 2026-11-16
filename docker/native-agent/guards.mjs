// Platform guards: what the model may not do (shell commands), what it may not learn (secrets in tool output), what it
// gets to run with (a scrubbed environment, bounded time and output), and when the loop nudges it.
import { spawn } from 'node:child_process';

const WINDOW = 8;
const REPEAT_LIMIT = 3;

const stable = (value) => {
    if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
    if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
    return JSON.stringify(value);
};

/** name + arguments, key order and whitespace ignored. */
export function callSignature(name, rawArguments) {
    let args = rawArguments;
    try {
        if (typeof rawArguments === 'string') args = rawArguments.trim() ? JSON.parse(rawArguments) : {};
    } catch { /* keep the raw text */ }
    return `${name}:${stable(args ?? {})}`;
}

const errorKey = (output) => String(output ?? '').replace(/\d+/g, '#').replace(/\s+/g, ' ').trim().slice(0, 200);

/**
 * Remembers the last calls. `record` returns a nudge (one line) when the same call was made 3 times among the last 8
 * calls, or the same error came back 3 times in a row; null otherwise. After a nudge the evidence is forgotten, so the
 * model gets one chance to change before it is told again. `reset` forgets the repeats after the work changed (a file edit
 * makes re-running the same command legitimate).
 */
export class StuckDetector {
    constructor() {
        this.calls = [];
        this.errors = [];
    }

    reset() {
        this.calls = [];
        this.errors = [];
    }

    record(name, rawArguments, ok, output) {
        const signature = callSignature(name, rawArguments);
        this.calls.push(signature);
        if (this.calls.length > WINDOW) this.calls.shift();
        if (ok) this.errors = [];
        else {
            this.errors.push(errorKey(output));
            if (this.errors.length > REPEAT_LIMIT) this.errors.shift();
        }
        if (this.calls.filter((entry) => entry === signature).length >= REPEAT_LIMIT) {
            this.reset();
            return { kind: 'repeated_call', text: `You have made the same ${name} call ${REPEAT_LIMIT} times with the same arguments; it will not give a different result. Change your approach: use a different tool, different arguments, or step back and re-read the task.` };
        }
        if (this.errors.length === REPEAT_LIMIT && this.errors.every((entry) => entry === this.errors[0])) {
            this.reset();
            return { kind: 'repeated_error', text: `The same error came back ${REPEAT_LIMIT} times in a row (${errorKey(output).slice(0, 120)}); stop repeating it and try a different approach, or say plainly what blocks you.` };
        }
        return null;
    }
}

/**
 * What to tell the model about its step budget at the start of `step` (1-based) of `maxSteps`, or null.
 *   - every 10 steps: how many remain; at 80% of the budget: wrap up; the last two steps: force a final answer
 *     (the very last also gets no tools, which the loop does by itself).
 */
export function budgetNote(step, maxSteps) {
    if (maxSteps < 4) return null;
    const remaining = maxSteps - step + 1;
    if (step === maxSteps - 1) return { kind: 'final_steps', text: `Only ${remaining} steps are left, counting this one. Stop exploring now and write your final answer: what changed, how you verified it, what is not done. Call a tool only if one last command is essential.` };
    if (step >= maxSteps) return null;
    const eighty = Math.ceil(maxSteps * 0.8);
    if (step === eighty && eighty < maxSteps - 1) return { kind: 'budget_wrap_up', text: `You have used ${step - 1} of ${maxSteps} steps (${remaining} remain). Start wrapping up: finish what is essential, verify it, and prepare a final summary of what changed, how it was verified and what is left.` };
    if (step > 1 && step % 10 === 0 && step < eighty) return { kind: 'budget_remaining', text: `Step ${step} of ${maxSteps}: ${remaining} steps remain. Keep going, but plan to wrap up with a summary before they run out.` };
    return null;
}

// ---- shell command policy -------------------------------------------------------------------------------------------
// [category, name, pattern]. The first match decides; a category is what the refusal names. A rule may be allowed by
// name or by an operator regex, never silently.
export const SHELL_RULES = [
    ['destructive', 'remove root or home', /\brm\b[^;&|\n]*(?:^|\s)-[A-Za-z]*[rRfF][A-Za-z]*[^;&|\n]*\s(?:\/|~\/?|\$HOME\/?|\.{1,2}\/?)(?:\s|$)/],
    ['destructive', 'remove everything', /\brm\b[^;&|\n]*-[A-Za-z]*[rRfF][A-Za-z]*[^;&|\n]*\s\*/],
    ['destructive', 'format a filesystem', /\bmkfs(?:\.[A-Za-z0-9]+)?\b/],
    ['destructive', 'write a block device', /\bdd\b[^;&|\n]*\bof=\/dev\/(?:sd|nvme|hd|vd|xvd)/],
    ['destructive', 'overwrite a device', />\s*\/dev\/(?:sd|nvme|hd|vd|xvd)/],
    ['destructive', 'power off the host', /\b(?:shutdown|reboot|halt|poweroff)\b/],
    ['destructive', 'world-writable root', /\bchmod\b[^;&|\n]*(?:-R\s+)?777\s+\/(?:\s|$)/],
    ['destructive', 'pipe a download into a shell', /\b(?:curl|wget)\b[^;&|\n]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh)\b/],
    ['destructive', 'escalate privileges', /(?:^|[;&|\s])sudo\s/],
    ['destructive', 'change git history or remotes', /\bgit\b[^;&|\n]*\b(?:push|reset\s+--hard|clean\s+-[A-Za-z]*[fFdD]|commit)\b/],
    ['destructive', 'remove docker state', /\bdocker\b[^;&|\n]*\b(?:rm|rmi|system\s+prune|volume\s+rm)\b/],
    ['destructive', 'fork bomb', /:\(\)\s*\{[^}]*:[^}]*\|[^}]*&[^}]*\};:/],
    ['destructive', 'publish a package', /\b(?:npm|pnpm|yarn|bun)\s+publish\b/],
    ['credential access', 'read ssh keys', /\b(?:cat|less|more|head|tail|strings|xxd|od|base64|cp|scp|tar|zip|gzip|openssl)\b[^;&|\n]*\.ssh\//],
    ['credential access', 'read cloud or registry credentials', /(?:\.aws\/credentials|\.config\/gcloud\/(?:credentials|application_default_credentials)\.json|\.azure\/|\.kube\/config\b|\.docker\/config\.json|\.netrc\b|\.git-credentials\b|\.pgpass\b|\.npmrc\b)/],
    ['credential access', 'read a process environment or memory', /\/proc\/(?:self|\d+)\/(?:environ|mem)\b/],
    ['credential access', 'read an agent or keychain token', /\b(?:(?:gh|glab|hub)\s+auth\s+token|security\s+find-(?:generic|internet)-password|secret-tool\s+(?:lookup|search)|keyctl\s+(?:read|print))\b/],
    ['credential access', 'reach the cloud metadata service', /(?:169\.254\.169\.254|169\.254\.170\.\d+|100\.100\.100\.200|\bfd00:ec2::[0-9a-f]*|metadata\.google\.internal)/],
    ['host escape', 'enter another namespace', /\b(?:nsenter|unshare|chroot|pivot_root|capsh|setns)\b/],
    ['host escape', 'mount a filesystem', /\b(?:mount|umount)\b/],
    ['host escape', 'reach the container runtime socket', /(?:\/var\/run|\/run)\/(?:docker|containerd|podman)[^\s;&|]*\.sock/],
    ['host escape', 'run a privileged container', /\bdocker\b[^;&|\n]*(?:--privileged\b|--pid[= ]host\b|--net(?:work)?[= ]host\b|--ipc[= ]host\b|--uts[= ]host\b|(?:-v|--volume)\s*\/?:)/],
    ['host escape', 'read the host process root', /\/proc\/(?:1|\d+)\/root\b/],
    ['host escape', 'touch kernel memory or modules', /\/dev\/(?:mem|kmsg|port)\b|\/sys\/(?:kernel|firmware)\b|\b(?:insmod|modprobe|kexec)\b/],
];

const REFUSAL = {
    destructive: (name) => `this command matches the destructive pattern "${name}": it could destroy the workspace, the container or the host`,
    'credential access': (name) => `this command matches the credential-access rule "${name}": it would read secrets or credentials that are not yours`,
    'host escape': (name) => `this command matches the host-escape rule "${name}": it would reach outside the container`,
};

const allowsRule = (entry, name, command) => {
    if (entry.toLowerCase() === name.toLowerCase()) return true;
    try {
        return new RegExp(entry, 'i').test(command);
    } catch {
        return false;
    }
};

/**
 * First shell rule `command` matches, if any. `allow` holds operator-approved rule names or regexes; `allowAll` is the
 * global override. Returns {allowed: true} or {allowed: false, category, rule, reason}.
 */
export function checkShellCommand(command, { allow = [], allowAll = false } = {}) {
    const text = typeof command === 'string' ? command : '';
    if (!text.trim()) return { allowed: true };
    for (const [category, name, pattern] of SHELL_RULES) {
        if (!pattern.test(text)) continue;
        if (allowAll || allow.some((entry) => allowsRule(entry, name, text))) return { allowed: true, category, rule: name };
        return { allowed: false, category, rule: name, reason: REFUSAL[category](name) };
    }
    return { allowed: true };
}

// ---- secret redaction ------------------------------------------------------------------------------------------------
// An exact environment secret is removed wherever it appears; the token shapes below catch what an environment value or
// a header does not reveal. Input is bounded so a huge tool output cannot make the regexes quadratic.
const SECRET_NAME = /(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH|PRIVATE)/i;
const TOKEN_PATTERNS = [
    [/\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{8,}\b/g, '[redacted]'],
    [/\b(?:ghp|gho|ghs|ghu|ghr|github_pat)_[A-Za-z0-9_]{8,}\b/g, '[redacted]'],
    [/\bxox[baprs]-[A-Za-z0-9-]{8,}\b/g, '[redacted]'],
    [/\bAKIA[0-9A-Z]{16}\b/g, '[redacted]'],
    [/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\b/g, '[redacted]'],
    [/\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, 'Bearer [redacted]'],
    [/((?:password|passwd|secret|token|api[_-]?key|client[_-]?secret|authorization)\s*[=:]\s*)["']?[^\s"',}]{6,}/gi, '$1[redacted]'],
    [/((?:set-)?cookie\s*:\s*)[^\n]+/gi, '$1[redacted]'],
    [/(\/\/)[^/\s:@]+:[^/\s@]+@/g, '$1[redacted]@'],
];
export const MAX_REDACT_CHARS = 100_000;

/** Values of secret-named environment variables: [{name, value}], longest first, bounded. Short values are ignored. */
export function secretsFromEnv(env = process.env, { minLength = 8, limit = 50 } = {}) {
    const out = [];
    for (const [name, value] of Object.entries(env ?? {})) {
        if (typeof value !== 'string' || value.length < minLength || !SECRET_NAME.test(name)) continue;
        out.push({ name, value });
    }
    return out.sort((a, b) => b.value.length - a.value.length).slice(0, limit);
}

/** `text` with exact secrets (given or found in `env`) and common token shapes replaced by [redacted]. Bounded. */
export function redactSecrets(text, { secrets = [], env = null, limit = MAX_REDACT_CHARS } = {}) {
    let out = String(text ?? '');
    if (out.length > limit) out = out.slice(0, limit);
    const values = [...new Set([...secrets, ...(env ? secretsFromEnv(env).map((entry) => entry.value) : [])]
        .filter((value) => typeof value === 'string' && value.length >= 8))]
        .sort((a, b) => b.length - a.length)
        .slice(0, 100);
    for (const value of values) out = out.split(value).join('[redacted]');
    for (const [pattern, replacement] of TOKEN_PATTERNS) out = out.replace(pattern, replacement);
    return out;
}

// ---- bounded command execution ---------------------------------------------------------------------------------------
// The child runs in its own process group so a timeout kills the whole tree, not just the shell. Output is capped in
// bytes and the truncation is reported (silently cutting output would make the model reason on a half file).
export const COMMAND_ENV_ALLOWLIST = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TERM', 'TZ', 'TMPDIR', 'NODE_ENV', 'CI'];
export const MAX_COMMAND_OUTPUT_BYTES = 64 * 1024;
export const MAX_COMMAND_BUFFER_BYTES = 4 * 1024 * 1024;
export const MAX_COMMAND_TIMEOUT_MS = 600_000;

/** Only allowlisted variables reach a tool process. AGENT_* never does, even when the operator grants a name. */
export function scrubbedEnv(source = process.env, { granted = source?.AGENT_GRANTED_SECRETS } = {}) {
    const env = {};
    for (const key of COMMAND_ENV_ALLOWLIST) if (source?.[key]) env[key] = source[key];
    for (const name of String(granted ?? '').split(',')) {
        const key = name.trim();
        if (/^[A-Z][A-Z0-9_]{1,63}$/.test(key) && !key.startsWith('AGENT_') && source?.[key]) env[key] = source[key];
    }
    env.CI = env.CI ?? '1';
    env.GIT_TERMINAL_PROMPT = '0';
    return env;
}

/**
 * Runs `command` through bash with a wall-clock timeout, a byte cap on stdout+stderr together and a process-group kill.
 * Resolves (never rejects) with {code, signal, timedOut, truncated, bytes, stdout, stderr, output}. `output` is stdout
 * followed by "\n[stderr]\n" + stderr, then a truncation notice when the cap was hit.
 */
export function runCommandBounded(command, {
    cwd = process.cwd(),
    env = scrubbedEnv(),
    timeoutMs = 120_000,
    maxOutputBytes = MAX_COMMAND_OUTPUT_BYTES,
} = {}) {
    return new Promise((resolve) => {
        const limit = Math.max(1, Math.min(MAX_COMMAND_BUFFER_BYTES, Number(maxOutputBytes) || MAX_COMMAND_OUTPUT_BYTES));
        const timeout = Math.max(1, Math.min(MAX_COMMAND_TIMEOUT_MS, Number(timeoutMs) || 120_000));
        let child;
        try {
            child = spawn('/bin/bash', ['-c', String(command ?? '')], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
        } catch (error) {
            return resolve({ code: 1, signal: null, timedOut: false, truncated: false, bytes: 0, stdout: '', stderr: '', output: `failed to start: ${error?.message ?? 'error'}` });
        }
        const buffers = { stdout: [], stderr: [] };
        let size = 0;
        let truncated = false;
        let timedOut = false;
        const keep = (name) => (chunk) => {
            if (size >= limit) { truncated = true; return; }
            const room = limit - size;
            buffers[name].push(chunk.subarray(0, room));
            size += Math.min(chunk.length, room);
            if (chunk.length > room) truncated = true;
        };
        child.stdout.on('data', keep('stdout'));
        child.stderr.on('data', keep('stderr'));
        const killTree = () => {
            try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* already gone */ } }
        };
        const timer = setTimeout(() => { timedOut = true; killTree(); }, timeout);
        timer.unref?.();
        const finish = (code, signal) => {
            clearTimeout(timer);
            const stdout = Buffer.concat(buffers.stdout).toString('utf8');
            const stderr = Buffer.concat(buffers.stderr).toString('utf8');
            const text = stderr ? `${stdout}\n[stderr]\n${stderr}` : stdout;
            resolve({
                code: code ?? (timedOut ? 124 : 1),
                signal: signal ?? null,
                timedOut,
                truncated,
                bytes: size,
                stdout,
                stderr,
                output: truncated ? `${text}\n... [truncated at ${limit} bytes]` : text,
            });
        };
        child.on('error', (error) => {
            clearTimeout(timer);
            resolve({ code: 1, signal: null, timedOut, truncated, bytes: size, stdout: '', stderr: '', output: `failed to start: ${error?.message ?? 'error'}` });
        });
        child.on('close', finish);
    });
}
