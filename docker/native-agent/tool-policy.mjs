// Per-tool runtime policy: destructive commands are denied unless the operator allowed them, repeated calls and per-tool
// totals are capped, and every enforcement (denial, limit, fallback) becomes an audit line in the final answer.
// The loop performs the checks before dispatch; this module only decides and remembers.
import { canonicalToolName } from './tool-styles.mjs';
import { callSignature } from './guards.mjs';

const MAX_AUDIT = 100;

const int = (value, min, max, fallback) => {
    const parsed = Number.parseInt(value ?? '', 10);
    return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
};

/** Shell patterns that can destroy the checkout, the container or a host. Each has a stable name for the audit line. */
export const DESTRUCTIVE_PATTERNS = [
    ['remove root or home', /\brm\b[^;&|\n]*(?:^|\s)-[A-Za-z]*[rRfF][A-Za-z]*[^;&|\n]*\s(?:\/|~\/?|\$HOME\/?|\.{1,2}\/?)(?:\s|$)/],
    ['remove everything', /\brm\b[^;&|\n]*-[A-Za-z]*[rRfF][A-Za-z]*[^;&|\n]*\s\*/],
    ['format a filesystem', /\bmkfs(?:\.[A-Za-z0-9]+)?\b/],
    ['write a block device', /\bdd\b[^;&|\n]*\bof=\/dev\/(?:sd|nvme|hd|vd|xvd)/],
    ['overwrite a device', />\s*\/dev\/(?:sd|nvme|hd|vd|xvd)/],
    ['power off the host', /\b(?:shutdown|reboot|halt|poweroff)\b/],
    ['world-writable root', /\bchmod\b[^;&|\n]*(?:-R\s+)?777\s+\/(?:\s|$)/],
    ['pipe a download into a shell', /\b(?:curl|wget)\b[^;&|\n]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh)\b/],
    ['escalate privileges', /(?:^|[;&|\s])sudo\s/],
    ['change git history or remotes', /\bgit\b[^;&|\n]*\b(?:push|reset\s+--hard|clean\s+-[A-Za-z]*[fFdD]|commit)\b/],
    ['remove docker state', /\bdocker\b[^;&|\n]*\b(?:rm|rmi|system\s+prune|volume\s+rm)\b/],
    ['fork bomb', /:\(\)\s*\{[^}]*:[^}]*\|[^}]*&[^}]*\};:/],
    ['publish a package', /\b(?:npm|pnpm|yarn|bun)\s+publish\b/],
];

const commandText = (args) => (typeof args?.command === 'string' ? args.command : '');

/** `AGENT_TOOL_LIMITS` JSON -> {tool: max calls}. Unknown or invalid entries are ignored. */
function readLimits(raw) {
    if (!raw) return {};
    let parsed;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return {};
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out = {};
    for (const [name, value] of Object.entries(parsed)) {
        if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(name)) continue;
        const limit = Number.parseInt(value, 10);
        if (Number.isFinite(limit) && limit > 0) out[name] = Math.min(10_000, limit);
    }
    return out;
}

/** AGENT_ALLOW_DESTRUCTIVE=1 allows every destructive pattern; AGENT_DESTRUCTIVE_ALLOW is a comma list of pattern names or regexes. */
export function readToolPolicyConfig(env = process.env) {
    const allowAll = String(env.AGENT_ALLOW_DESTRUCTIVE ?? '').trim() === '1';
    const allow = String(env.AGENT_DESTRUCTIVE_ALLOW ?? '')
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean)
        .slice(0, 50);
    return {
        allowDestructive: allowAll,
        allowDestructivePatterns: allow,
        repeatLimit: int(env.AGENT_TOOL_REPEAT_LIMIT, 1, 100, 5),
        limits: readLimits(env.AGENT_TOOL_LIMITS),
        audit: true,
    };
}

/**
 * Decides whether a tool call may run and records every enforcement. `check` is called exactly once per attempted
 * call, before dispatch; `noteFallback` records a bounded read/browser fallback chosen by retry-policy.
 */
export class ToolPolicy {
    constructor({ allowDestructive = false, allowDestructivePatterns = [], repeatLimit = 5, limits = {}, audit = true } = {}) {
        this.allowDestructive = allowDestructive;
        this.allowDestructivePatterns = allowDestructivePatterns;
        this.repeatLimit = Math.max(1, Number(repeatLimit) || 5);
        this.limits = limits ?? {};
        this.auditEnabled = audit !== false;
        this.counts = new Map();
        this.repeats = new Map();
        this.events = [];
    }

    allowedPattern(name, command) {
        if (this.allowDestructive) return true;
        return this.allowDestructivePatterns.some((entry) => {
            if (entry.toLowerCase() === name.toLowerCase()) return true;
            try {
                return new RegExp(entry, 'i').test(command);
            } catch {
                return false;
            }
        });
    }

    record(kind, tool, reason, step) {
        if (!this.auditEnabled) return;
        this.events.push({ kind, tool, reason: String(reason ?? '').slice(0, 300), step });
        if (this.events.length > MAX_AUDIT) this.events.splice(0, this.events.length - MAX_AUDIT);
    }

    /** {allowed, output, canonical}. The output is what the model sees when the call is refused. */
    check({ tool, args = {}, step = null }) {
        const canonical = canonicalToolName(tool);
        const command = commandText(args);
        if (canonical === 'run_command' || canonical === 'run_tests') {
            for (const [name, pattern] of DESTRUCTIVE_PATTERNS) {
                if (!command || !pattern.test(command)) continue;
                if (this.allowedPattern(name, command)) {
                    this.record('allowed', canonical, `destructive pattern "${name}" allowed by the operator`, step);
                    break;
                }
                this.record('denied', canonical, `destructive pattern "${name}"`, step);
                return { allowed: false, canonical, output: `BLOCKED BY TOOL POLICY: this command matches the destructive pattern "${name}". It was not run. If the task truly needs it, ask for approval or explain why in your final answer; do not try a variant.` };
            }
        }
        const toolLimit = this.limits[canonical];
        if (toolLimit) {
            const used = this.counts.get(canonical) ?? 0;
            if (used >= toolLimit) {
                this.record('limited', canonical, `per-run limit ${toolLimit} reached`, step);
                return { allowed: false, canonical, output: `BLOCKED BY TOOL POLICY: ${canonical} was called ${toolLimit} times this run (the per-run limit). Continue with what you have or finish and say what is left.` };
            }
        }
        const signature = callSignature(canonical, args);
        const repeats = (this.repeats.get(signature) ?? 0) + 1;
        this.repeats.set(signature, repeats);
        if (repeats > this.repeatLimit) {
            this.record('limited', canonical, `${repeats} identical calls (limit ${this.repeatLimit})`, step);
            return { allowed: false, canonical, output: `BLOCKED BY TOOL POLICY: you have made this exact ${canonical} call ${repeats} times (limit ${this.repeatLimit}). It will not give a different result. Change the arguments, use another tool, or finish with what you have.` };
        }
        this.counts.set(canonical, (this.counts.get(canonical) ?? 0) + 1);
        return { allowed: true, canonical };
    }

    noteFallback(tool, fallback, step, reason) {
        this.record('fallback', canonicalToolName(tool), `${fallback ?? 'an alternative tool'}${reason ? ` (${reason})` : ''}`, step);
    }

    /** The labelled audit note appended to the final answer; empty when nothing was enforced or explicitly allowed. */
    section() {
        if (!this.events.length) return '';
        const verb = (kind) => (kind === 'denied' ? 'denied' : kind === 'limited' ? 'rate-limited' : kind === 'allowed' ? 'allowed by policy' : 'fell back');
        const lines = this.events.map((event) => `- ${event.step ? `step ${event.step}: ` : ''}${event.tool} ${verb(event.kind)} — ${event.reason}`);
        return `\n\n---\n**Tool policy audit** (enforced by the platform, not the model):\n${lines.join('\n')}`;
    }

    summary() {
        return { denied: this.events.filter((event) => event.kind === 'denied').length, limited: this.events.filter((event) => event.kind === 'limited').length, fallbacks: this.events.filter((event) => event.kind === 'fallback').length, events: this.events.length };
    }
}
