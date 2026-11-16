// Dry-run preview for mutating tools: what files a write/patch would touch, what a shell call would run, and how risky it
// is. `preview` mode shows it and still applies; `confirm` mode holds the first call until the model repeats it with
// `confirm: true`. Pure mapping; the loop owns the gate and the card.
export const DRY_RUN_MODES = ['off', 'preview', 'confirm'];
export const WRITEISH = new Set(['write_file', 'replace_in_file', 'delete_file', 'move_file', 'apply_edits', 'apply_patch', 'synthesize_test']);
export const SHELLISH = new Set(['run_command', 'run_tests', 'coverage_delta']);

/** AGENT_DRY_RUN=off|preview|confirm. Off by default: no behaviour change unless the platform asks for it. */
export function readDryRunMode(env = process.env) {
    const value = String(env.AGENT_DRY_RUN ?? '').trim().toLowerCase();
    return DRY_RUN_MODES.includes(value) ? value : 'off';
}

const PATH_KEYS = ['from', 'path', 'file_path', 'filePath', 'to', 'target_file', 'test_path'];
const pathOf = (value) => (typeof value === 'string' ? value.trim().replace(/^\.\//, '').slice(0, 300) : '');
const withoutConfirm = (args) => {
    const copy = { ...args };
    delete copy.confirm;
    delete copy.dry_run;
    return copy;
};

const HIGH_RISK_COMMAND = /(\brm\s+-[a-z]*[rf]|\bgit\s+(push|reset\s+--hard|clean\s+-[a-z]*f|checkout\s+--\s+\.)|\bsudo\b|\bchmod\s+-R|\b(curl|wget)\b[^\n]*\|\s*(sh|bash)|\bdd\s+if=|\bmkfs\b|\btruncate\b|>\s*\/etc\/|:\s*\(\)\s*\{)/i;
const MEDIUM_RISK_COMMAND = /(\b(npm|pnpm|yarn|bun)\s+(install|add|ci|update)|\bpip3?\s+install|\bpoetry\s+(add|install)|\bmigrat|\bdeploy|\bdocker\s+(rm|system\s+prune)|\bkill\b)/i;
const CI_PATH = /(^|\/)(\.github\/workflows|\.gitlab-ci\.yml|Jenkinsfile|\.circleci)(\/|$)/i;
const SENSITIVE_PATH = /(^|\/)(\.git|\.env|id_rsa|credentials|secrets?)(\/|$)/i;

function riskFor({ files = [], commands = [], tool }) {
    const reasons = [];
    let level = 'low';
    const raise = (next, reason) => {
        if (next === 'high' || (next === 'medium' && level === 'low')) level = next;
        reasons.push(reason);
    };
    if (tool === 'delete_file') raise('high', 'deletes a file');
    if (tool === 'move_file') raise('medium', 'moves a file');
    if (tool === 'apply_patch' || tool === 'apply_edits') raise('medium', 'applies a multi-hunk change');
    for (const file of files) {
        if (file.startsWith('/') || file.split('/').includes('..')) raise('high', `${file} is outside the workspace`);
        if (CI_PATH.test(file)) raise('high', `${file} is CI configuration`);
        if (SENSITIVE_PATH.test(file)) raise('high', `${file} is a sensitive path`);
    }
    for (const command of commands) {
        if (HIGH_RISK_COMMAND.test(command)) raise('high', 'the command is destructive or reaches outside the sandbox');
        else if (MEDIUM_RISK_COMMAND.test(command)) raise('medium', 'the command installs, migrates, deploys or stops something');
    }
    return { level, reasons: [...new Set(reasons)].slice(0, 8) };
}

/**
 * What a call would do, or null for a read-only tool. `args` is the parsed arguments object. `confirm` is stripped from
 * the copy the dispatcher receives, so a preview toggle never reaches a tool that does not know it.
 */
export function previewToolCall(name, args = {}) {
    const tool = String(name ?? '');
    if (!WRITEISH.has(tool) && !SHELLISH.has(tool)) return null;
    const files = [];
    if (WRITEISH.has(tool)) {
        for (const key of PATH_KEYS) {
            const value = pathOf(args?.[key]);
            if (value && !files.includes(value)) files.push(value);
        }
        if (Array.isArray(args?.paths)) for (const entry of args.paths.slice(0, 40)) {
            const value = pathOf(entry);
            if (value && !files.includes(value)) files.push(value);
        }
        if (Array.isArray(args?.edits)) for (const edit of args.edits.slice(0, 40)) {
            const value = pathOf(edit?.path ?? edit?.file_path);
            if (value && !files.includes(value)) files.push(value);
        }
    }
    const commands = [];
    if (SHELLISH.has(tool)) {
        const command = typeof args?.command === 'string' ? args.command.trim() : '';
        if (command) commands.push(command.slice(0, 500));
        else if (tool === 'run_tests') commands.push('(the project\'s discovered test command)');
        else if (tool === 'coverage_delta') commands.push('(the project\'s discovered coverage command)');
    }
    const risk = riskFor({ files, commands, tool });
    return {
        tool,
        kind: WRITEISH.has(tool) ? 'files' : 'command',
        files: files.slice(0, 40),
        commands,
        risk: risk.level,
        reasons: risk.reasons.length ? risk.reasons : ['no destructive pattern was recognised'],
        args: withoutConfirm(args),
    };
}

/** The text the model sees instead of an applied change. */
export function previewText(preview) {
    const lines = [`[dry run] ${preview.tool} would ${preview.kind === 'files' ? 'touch these files' : 'run these commands'} (risk: ${preview.risk}):`];
    if (preview.files.length) lines.push(...preview.files.map((file) => `- ${file}`));
    if (preview.commands.length) lines.push(...preview.commands.map((command) => `- \`${command}\``));
    if (preview.reasons.length) lines.push(`Why: ${preview.reasons.join('; ')}.`);
    return lines.join('\n');
}

/** The card that shows the preview in the session (one living card, replaced by the next preview). */
export function previewCard(preview, { step = null } = {}) {
    return {
        key: 'dry-run',
        title: `Dry run: ${preview.tool}`,
        tone: preview.risk === 'high' ? 'danger' : preview.risk === 'medium' ? 'warning' : 'info',
        body: `${previewText(preview)}\n\n\`\`\`agent-dry-run\n${JSON.stringify({ tool: preview.tool, kind: preview.kind, files: preview.files, commands: preview.commands, risk: preview.risk, reasons: preview.reasons })}\n\`\`\``,
        facts: [
            { label: 'Risk', value: preview.risk },
            { label: 'Files', value: String(preview.files.length) },
            { label: 'Commands', value: String(preview.commands.length) },
            ...(step ? [{ label: 'Step', value: String(step) }] : []),
        ],
    };
}

/** In `confirm` mode the first call is held; the model repeats it with confirm:true. */
export function confirmationNote(preview, name) {
    return `${previewText(preview)}\n\nNothing was applied. This run requires confirmation: call ${name} again with the same arguments plus "confirm": true to apply it.`;
}
