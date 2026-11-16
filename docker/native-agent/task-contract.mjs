// Task contracts and assumptions: the platform can pin a task to a goal, constraints, non-goals and acceptance checks,
// and the agent records the assumptions it had to make so a reviewer can check them. Pure helpers; the loop owns the
// prompt injection, the tool dispatch and the final-summary sections.
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';

const MAX_GOAL = 4_000;
const MAX_ITEM = 600;
const MAX_ITEMS = 20;
const MAX_ASSUMPTIONS = 20;

const text = (value) => (typeof value === 'string' ? value.trim() : '');
const items = (value) => (Array.isArray(value) ? value : typeof value === 'string' ? [value] : [])
    .map((entry) => text(typeof entry === 'string' ? entry : entry?.text ?? entry?.label ?? entry?.value))
    .filter(Boolean)
    .slice(0, MAX_ITEMS)
    .map((entry) => entry.slice(0, MAX_ITEM));

/** A command check needs a shell line; the other structured checks are file inspections. Strings stay manual. */
function normalizeCheck(entry) {
    if (typeof entry === 'string') return { type: 'manual', text: entry.trim().slice(0, MAX_ITEM) };
    if (!entry || typeof entry !== 'object') return null;
    const label = text(entry.text ?? entry.label ?? entry.description).slice(0, MAX_ITEM);
    if (entry.type === 'command') {
        const command = text(entry.command);
        if (!command) return null;
        const expectExit = Number.isInteger(entry.expect_exit) ? entry.expect_exit : Number.parseInt(entry.expect_exit, 10);
        return { type: 'command', command: command.slice(0, 1_000), ...(Number.isFinite(expectExit) ? { expectExit } : {}), ...(text(entry.expect_output) ? { expectOutput: text(entry.expect_output).slice(0, 300) } : {}) };
    }
    if (entry.type === 'file_exists') {
        const file = text(entry.path);
        return file ? { type: 'file_exists', path: file.slice(0, 300) } : null;
    }
    if (entry.type === 'file_contains') {
        const file = text(entry.path);
        const needle = text(entry.text ?? entry.contains);
        return file && needle ? { type: 'file_contains', path: file.slice(0, 300), text: needle.slice(0, MAX_ITEM) } : null;
    }
    return label ? { type: 'manual', text: label } : null;
}

/**
 * The contract as the loop holds it, or `{error}` when it is empty or unusable. At least a goal and one acceptance
 * check are required: an empty contract is refused, never treated as "anything goes".
 */
export function normalizeTaskContract(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { error: 'the task contract must be an object with a goal and acceptance checks' };
    const goal = text(value.goal ?? value.objective).slice(0, MAX_GOAL);
    if (!goal) return { error: 'the task contract needs a non-empty goal' };
    const rawChecks = value.acceptanceChecks ?? value.acceptance_checks ?? value.checks;
    const checks = (Array.isArray(rawChecks) ? rawChecks : rawChecks === undefined || rawChecks === null ? [] : [rawChecks]).map(normalizeCheck).filter(Boolean).slice(0, MAX_ITEMS);
    if (!checks.length) return { error: 'the task contract needs at least one acceptance check' };
    return {
        contract: {
            goal,
            constraints: items(value.constraints ?? value.constraint),
            nonGoals: items(value.nonGoals ?? value.non_goals),
            acceptanceChecks: checks,
        },
    };
}

const CONTRACT_BLOCK = /```agent-contract\s*\n([\s\S]*?)```/i;

/** A contract written into the task prompt as one fenced block, or null. */
export function extractTaskContract(prompt) {
    const match = CONTRACT_BLOCK.exec(String(prompt ?? ''));
    if (!match) return null;
    try {
        return { value: JSON.parse(match[1]) };
    } catch (error) {
        return { error: `the agent-contract block is not valid JSON (${String(error?.message ?? error).slice(0, 120)})` };
    }
}

/**
 * The contract this run must obey: the explicit option wins; otherwise a fenced agent-contract in the task prompt.
 * `null` means no contract was supplied. A supplied but empty/invalid contract throws, so the caller rejects the run.
 */
export function resolveTaskContract({ prompt, contract } = {}) {
    let candidate = contract;
    if (candidate === undefined || candidate === null) {
        const extracted = extractTaskContract(prompt);
        if (!extracted) return null;
        if (extracted.error) throw new Error(`Invalid task contract: ${extracted.error}`);
        candidate = extracted.value;
    }
    const normalized = normalizeTaskContract(candidate);
    if (normalized.error) throw new Error(`Invalid task contract: ${normalized.error}`);
    return normalized.contract;
}

/** AGENT_TASK_CONTRACT (JSON) -> the contract, null when unset. Throws on an empty or invalid contract. */
export function readTaskContract(env = process.env) {
    const raw = text(env.AGENT_TASK_CONTRACT);
    if (!raw) return null;
    let parsed;
    try {
        parsed = JSON.parse(raw);
    } catch (error) {
        throw new Error(`AGENT_TASK_CONTRACT is not valid JSON: ${String(error?.message ?? error).slice(0, 200)}`);
    }
    const normalized = normalizeTaskContract(parsed);
    if (normalized.error) throw new Error(`AGENT_TASK_CONTRACT is invalid: ${normalized.error}`);
    return normalized.contract;
}

const checkLabel = (check) => check.type === 'manual' ? check.text : check.type === 'command' ? `\`${check.command}\` exits ${check.expectExit ?? 0}${check.expectOutput ? ` and prints /${check.expectOutput}/` : ''}` : check.type === 'file_exists' ? `\`${check.path}\` exists` : `\`${check.path}\` contains ${JSON.stringify(check.text)}`;

/** The section appended to the user prompt, so the contract is in front of the model from the first step. */
export function renderTaskContract(contract) {
    if (!contract) return '';
    const list = (entries) => (entries.length ? entries.map((entry) => `- ${entry}`).join('\n') : '- none stated');
    return [
        '## Task contract (platform-provided; do not widen it)',
        `**Goal:** ${contract.goal}`,
        '',
        '**Constraints:**',
        list(contract.constraints),
        '',
        '**Non-goals (do not do these):**',
        list(contract.nonGoals),
        '',
        '**Acceptance checks (the work is not done until these hold):**',
        contract.acceptanceChecks.map((check) => `- ${check.type === 'manual' ? check.text : checkLabel(check)}`).join('\n'),
    ].join('\n');
}

function safeEnv(source = process.env) {
    const out = {};
    for (const key of ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TERM', 'TZ', 'NODE_ENV', 'CI']) if (source[key]) out[key] = source[key];
    out.CI = out.CI ?? '1';
    out.GIT_TERMINAL_PROMPT = '0';
    return out;
}

function runShell(command, { root, env, timeoutMs = 120_000 }) {
    return new Promise((resolve) => {
        const child = execFile('/bin/bash', ['-lc', command], { cwd: root, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, env }, (error, stdout, stderr) => {
            resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, timedOut: Boolean(error?.killed), output: `${stdout}${stderr ? `\n[stderr]\n${stderr}` : ''}`.slice(0, 20_000) });
        });
        child.stdin?.end();
    });
}

/**
 * Runs the structured checks against the checkout. Manual checks cannot be settled by a machine: they are reported and
 * keep the contract from claiming success. `run` is injectable for tests.
 */
export async function evaluateContract(contract, { root = process.cwd(), env = safeEnv(), run = (command) => runShell(command, { root, env }) } = {}) {
    const results = [];
    let structured = 0;
    let satisfied = true;
    for (const check of contract.acceptanceChecks) {
        if (check.type === 'manual') {
            results.push({ check, status: 'manual' });
            satisfied = false;
            continue;
        }
        structured += 1;
        let ok = false;
        let detail = '';
        try {
            if (check.type === 'command') {
                const result = await run(check.command);
                ok = result.code === (check.expectExit ?? 0);
                if (ok && check.expectOutput) ok = new RegExp(check.expectOutput).test(result.output);
                detail = `exit ${result.code}${result.timedOut ? ' (timed out)' : ''}`;
            } else {
                const target = path.resolve(root, check.path);
                if (!(target === path.resolve(root) || target.startsWith(`${path.resolve(root)}${path.sep}`))) throw new Error('path is outside the workspace');
                if (check.type === 'file_exists') {
                    await fs.access(target);
                    ok = true;
                    detail = 'exists';
                } else {
                    const stat = await fs.stat(target);
                    if (!stat.isFile() || stat.size > 1_000_000) throw new Error('not a readable text file');
                    const body = await fs.readFile(target, 'utf8');
                    ok = body.includes(check.text);
                    detail = ok ? 'found' : 'not found';
                }
            }
        } catch (error) {
            detail = String(error?.message ?? error).slice(0, 200);
        }
        results.push({ check, status: ok ? 'passed' : 'failed', detail });
        if (!ok) satisfied = false;
    }
    return { satisfied: structured > 0 && satisfied, results };
}

/**
 * The success contract handed to StopController: one bounded evaluation per batch. The latest status is kept so the
 * final summary can show which checks the platform actually verified.
 */
export function createContractStop(contract, options = {}) {
    let last = null;
    const evaluate = async () => {
        last = await evaluateContract(contract, options);
        return last.satisfied ? { satisfied: true, detail: 'the task contract acceptance checks passed' } : false;
    };
    evaluate.status = () => last;
    evaluate.section = () => {
        if (!last) return '';
        const lines = last.results.map((entry) => `- ${entry.status === 'passed' ? 'PASS' : entry.status === 'manual' ? 'MANUAL' : 'FAIL'} ${checkLabel(entry.check)}${entry.detail ? ` (${entry.detail})` : ''}`);
        return `\n\n---\n**Contract checks** (evaluated by the platform, not the model):\n${lines.join('\n')}`;
    };
    return evaluate;
}

/**
 * The pre-final corrective note: the unmet acceptance checks, stated plainly, with one bounded turn to fix them.
 * `status` is what createContractStop().status() returned.
 */
export function renderContractRepair(status) {
    const unmet = (status?.results ?? []).filter((entry) => entry.status !== 'passed');
    if (!unmet.length) return '';
    const lines = unmet.slice(0, MAX_ITEMS).map((entry) => `- ${entry.status === 'manual' ? 'MANUAL (only a person can settle it; say so)' : 'FAIL'} ${checkLabel(entry.check)}${entry.detail ? ` (${entry.detail})` : ''}`);
    return [
        '[platform note] The task contract is not satisfied yet. You have one corrective turn before the final answer:',
        ...lines,
        'Fix what a tool can fix, re-run the relevant command, then answer. Say plainly which checks still need a person.',
    ].join('\n');
}

/** The one-line statement of what remains, for a final answer that still leaves checks unmet. */
export function renderContractRemaining(status) {
    const unmet = (status?.results ?? []).filter((entry) => entry.status !== 'passed');
    if (!unmet.length) return '';
    return `> Unmet acceptance checks remain: ${unmet.slice(0, MAX_ITEMS).map((entry) => `${entry.status === 'manual' ? 'MANUAL' : 'FAIL'} ${checkLabel(entry.check)}`).join('; ')}.`;
}

const assumptionText = (value) => text(value).replace(/\s+/g, ' ').slice(0, MAX_ITEM);

/** The arguments of record_assumption, or `{error}` for the model. */
export function buildAssumption(args) {
    const statement = assumptionText(args?.statement ?? args?.assumption ?? args?.text);
    if (!statement) return { error: 'statement is required: one sentence saying what you are assuming' };
    const confidence = ['low', 'medium', 'high'].includes(args?.confidence) ? args.confidence : 'medium';
    return {
        assumption: {
            statement,
            reason: assumptionText(args?.reason).slice(0, 300),
            confidence,
            ...(assumptionText(args?.evidence) ? { evidence: assumptionText(args.evidence).slice(0, 300) } : {}),
        },
    };
}

/** The shared assumption list: the model writes it, the reviewer reads it in the final summary. */
export class AssumptionLedger {
    constructor({ limit = MAX_ASSUMPTIONS } = {}) {
        this.limit = limit;
        this.items = [];
    }

    /** Adds one assumption; a repeated statement is kept once. Returns the entry or null when the ledger is full. */
    record(assumption) {
        if (!assumption?.statement || this.items.length >= this.limit) return null;
        const key = assumption.statement.toLowerCase();
        if (this.items.some((entry) => entry.statement.toLowerCase() === key)) return this.items.find((entry) => entry.statement.toLowerCase() === key);
        this.items.push(assumption);
        return assumption;
    }

    list() {
        return this.items.map((entry) => ({ ...entry }));
    }

    section() {
        if (!this.items.length) return '';
        const lines = this.items.map((entry) => `- [${entry.confidence}] ${entry.statement}${entry.reason ? ` (${entry.reason})` : ''}${entry.evidence ? ` Evidence: ${entry.evidence}` : ''}`);
        return `\n\n---\n**Assumptions** (recorded by the agent; verify them before trusting the change):\n${lines.join('\n')}`;
    }
}

export const RECORD_ASSUMPTION = {
    type: 'function',
    function: {
        name: 'record_assumption',
        description:
            'Record one assumption you had to make because the task, the ticket or the repository did not settle it. The shared list is injected into your final summary so a reviewer can check it. ' +
            'Use it BEFORE acting on a guess, and always after the question budget is exhausted. One sentence, with why you chose it; do not record facts you verified. At most 20 per run.',
        parameters: {
            type: 'object',
            properties: {
                statement: { type: 'string', description: 'What you are assuming, in one sentence.' },
                reason: { type: 'string', description: 'Why this is the most reasonable assumption (up to 300 characters).' },
                confidence: { type: 'string', enum: ['low', 'medium', 'high'], description: 'Default medium.' },
                evidence: { type: 'string', description: 'Optional file, command or ticket line that supports it.' },
            },
            required: ['statement'],
            additionalProperties: false,
        },
    },
};

/** A bounded clarifying-question budget: after it is spent the agent must decide and record an assumption. */
export class QuestionBudget {
    constructor({ limit = 3, used = 0 } = {}) {
        this.limit = Math.max(0, Number(limit) || 0);
        this.used = Math.min(this.limit, Math.max(0, Number.parseInt(used, 10) || 0));
    }

    take() {
        if (this.used >= this.limit) return { allowed: false, used: this.used, limit: this.limit, remaining: 0 };
        this.used += 1;
        return { allowed: true, used: this.used, limit: this.limit, remaining: this.limit - this.used };
    }
}
