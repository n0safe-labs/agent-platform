import type { Draft, Target } from '@/components/projects/types';

/**
 * Pure reads of a project draft: what it allows, what the runtime will be, whether a job would be accepted, and
 * what a webhook would trigger. No React, no network: the tabs render these values and the tests pin them.
 */

export type Level = 'safe' | 'caution' | 'risky';

export interface McpServerLite {
    name: string;
    enabled: boolean;
}

/** Facts the tab can load (server list, plugin names, web setting) without making the model depend on the network. */
export interface CapabilityContext {
    providerName?: string;
    harnessName?: string;
    runtime?: string | null;
    webMode?: 'off' | 'allowlist' | 'public' | null;
    mcpServers?: McpServerLite[];
}

export const ROLE_LABELS: Record<string, string> = {
    issue_solver: 'Solve issues',
    code_reviewer: 'Review pull requests',
    issue_triage: 'Triage issues',
    qa_tester: 'Test changes',
    investigator: 'Investigate',
};

export const TOOL_PRESET_LABELS: Record<Draft['toolPreset'], string> = {
    full: 'Everything (files, shell, git, plan)',
    'no-shell': 'No shell (files only)',
    'read-only': 'Read-only (look, search, plan)',
};

export const EFFORT_LABELS: Record<Draft['effort'], string> = {
    auto: 'Fits the task',
    quick: 'Quick',
    standard: 'Standard (verifier)',
    thorough: 'Thorough (advisor + verifier)',
};

const KIND_LABELS: Record<string, string> = { issue: 'Issues', pull_request: 'Pull requests' };
const WRITE_ROLES = new Set(['issue_solver', 'qa_tester']);

const list = (values: readonly string[], labels: Record<string, string> = {}) =>
    values.length ? values.map((value) => labels[value] ?? value).join(', ') : 'None';

/** Which MCP servers reach this project's jobs, following the worker's own rule: an explicit project list wins. */
export function mcpUsage(draft: Draft, servers?: McpServerLite[]): {
    selected: boolean;
    names: string[];
    total: number;
    headers: number;
} {
    const entries = Object.entries(draft.mcpServers);
    const selected = entries.length > 0;
    const total = servers?.length ?? 0;
    if (!selected) {
        return { selected, names: (servers ?? []).filter((server) => server.enabled).map((server) => server.name), total, headers: 0 };
    }
    // A server named by the project runs unless the project switched it off; a server it does not name never runs.
    const names = entries.filter(([, entry]) => entry.enabled !== false).map(([name]) => name);
    const used = new Set(names);
    const headers = entries
        .filter(([name]) => used.has(name))
        .reduce((count, [, entry]) => count + Object.keys(entry.headers ?? {}).length, 0);
    return { selected, names, total, headers };
}

export interface MatrixRow {
    key: string;
    label: string;
    value: string;
    detail?: string;
    level: Level;
}

/** What the project allows, in the order an administrator usually checks it. */
export function capabilityMatrix(draft: Draft, context: CapabilityContext = {}): MatrixRow[] {
    const mcp = mcpUsage(draft, context.mcpServers);
    const writes = draft.roles.some((role) => WRITE_ROLES.has(role));
    const subAgents = draft.createIssues && draft.subAgents;

    const mcpRow: MatrixRow = !context.mcpServers
        ? { key: 'mcp', label: 'MCP servers', value: 'Not checked', detail: 'The server list is visible to administrators.', level: 'safe' }
        : mcp.selected && mcp.names.length === 0
          ? { key: 'mcp', label: 'MCP servers', value: 'None enabled', detail: 'No MCP tools reach jobs here.', level: 'caution' }
          : mcp.selected
            ? {
                  key: 'mcp',
                  label: 'MCP servers',
                  value: `${mcp.names.length} enabled`,
                  detail: `${mcp.names.join(', ')}${mcp.headers ? ` · ${mcp.headers} header${mcp.headers === 1 ? '' : 's'}` : ''}`,
                  level: mcp.headers ? 'caution' : 'safe',
              }
            : mcp.names.length
              ? { key: 'mcp', label: 'MCP servers', value: `All ${mcp.names.length} globally enabled`, detail: `${mcp.names.join(', ')} · choose servers in the MCP tab to narrow this.`, level: 'caution' }
              : mcp.total
                ? { key: 'mcp', label: 'MCP servers', value: 'None enabled globally', detail: 'No MCP server is switched on for workers.', level: 'safe' }
                : { key: 'mcp', label: 'MCP servers', value: 'No servers', detail: 'No MCP server is registered.', level: 'safe' };

    return [
        {
            key: 'enabled',
            label: 'Enabled',
            value: draft.enabled ? 'On' : 'Off',
            detail: draft.enabled ? 'Triggers can create jobs here.' : 'Nothing runs here, whatever the rest says.',
            level: 'safe',
        },
        {
            key: 'roles',
            label: 'Work roles',
            value: list(draft.roles, ROLE_LABELS),
            detail: writes ? 'Can change files and publish a draft pull request.' : 'Reads and reports; never changes files.',
            level: writes ? 'caution' : 'safe',
        },
        {
            key: 'kinds',
            label: 'Target kinds',
            value: list(draft.kinds, KIND_LABELS),
            level: 'safe',
        },
        {
            key: 'runtime',
            label: 'Runtime',
            value: `${context.providerName ?? draft.provider}${draft.model ? ` · ${draft.model}` : ''} · ${(context.harnessName ?? draft.harness) || 'default harness'}`,
            detail: context.runtime ? `Worker runtime: ${context.runtime}` : undefined,
            level: draft.provider ? 'safe' : 'caution',
        },
        {
            key: 'toolbox',
            label: 'Toolbox',
            value: TOOL_PRESET_LABELS[draft.toolPreset],
            detail: draft.toolPreset === 'read-only' ? 'No file changes and no shell.' : draft.toolPreset === 'no-shell' ? 'File changes, but no commands.' : 'Shell commands are available.',
            level: draft.toolPreset === 'read-only' ? 'safe' : 'caution',
        },
        {
            key: 'autonomy',
            label: 'Autonomy and effort',
            value: `${draft.autonomy === 'autonomous' ? 'Fully autonomous' : 'Interactive'} · ${EFFORT_LABELS[draft.effort]}`,
            detail: draft.autonomy === 'autonomous' ? 'Never waits for a person.' : 'May ask people or an administrator.',
            level: draft.autonomy === 'autonomous' ? 'caution' : 'safe',
        },
        {
            key: 'access',
            label: 'Access requests',
            value: draft.allowAccessRequests ? 'Allowed' : 'Off',
            detail: draft.allowAccessRequests
                ? draft.autonomy === 'autonomous'
                    ? 'Autonomous jobs never wait, so a request cannot be approved in time.'
                    : 'The agent may ask an administrator for another repository.'
                : 'The agent cannot ask for more repositories.',
            level: draft.allowAccessRequests ? 'caution' : 'safe',
        },
        mcpRow,
        {
            key: 'limits',
            label: 'Limits',
            value: `${draft.daily ? `${draft.daily}/day` : 'No daily cap'} · ${draft.monthly ? `${draft.monthly}/month` : 'no monthly cap'} · ${Math.round(draft.timeout / 60)} min/job`,
            detail: `${draft.concurrency} job${draft.concurrency === 1 ? '' : 's'} at once · ${draft.maxSteps} steps per run`,
            level: draft.daily && draft.monthly ? 'safe' : 'caution',
        },
        {
            key: 'sub-agents',
            label: 'Sub-agents',
            value: subAgents ? `Up to ${draft.maxSubAgents} per job` : 'Off',
            detail: subAgents ? 'Follow-up issues can start their own agents.' : draft.createIssues ? 'Follow-up issues are allowed without sub-agents.' : 'Follow-up issues are off.',
            level: subAgents ? 'caution' : 'safe',
        },
        {
            key: 'files',
            label: 'File rules',
            value: draft.allowedPaths.length ? `Only ${draft.allowedPaths.length} allowed path${draft.allowedPaths.length === 1 ? '' : 's'}` : draft.blockedPaths.length ? `${draft.blockedPaths.length} blocked path${draft.blockedPaths.length === 1 ? '' : 's'}` : 'No path rules',
            detail: draft.blockedPaths.length ? `Never: ${draft.blockedPaths.slice(0, 4).join(', ')}${draft.blockedPaths.length > 4 ? '…' : ''}` : 'The agent may change any file the repository allows.',
            level: draft.allowedPaths.length ? 'safe' : 'caution',
        },
        {
            key: 'instructions',
            label: 'Project instructions',
            value: draft.instructions.trim() ? `${draft.instructions.length.toLocaleString()} characters` : 'Empty',
            detail: draft.instructions.trim() ? 'Stored with the policy and added to every job.' : 'The agent has no project-specific guidance.',
            level: draft.instructions.trim() ? 'safe' : 'caution',
        },
    ];
}

export interface PreviewCapability {
    key: 'files' | 'shell' | 'browser' | 'mcp' | 'subAgents' | 'access';
    label: string;
    on: boolean;
    detail: string;
}

export interface PreviewWarning {
    code: string;
    level: Level;
    message: string;
}

export interface RuntimePreview {
    runtime: string;
    provider: string;
    model: string;
    harness: string;
    capabilities: PreviewCapability[];
    warnings: PreviewWarning[];
}

/** What the selected runtime and harness will hand the agent, and the choices that fight each other. */
export function runtimePreview(draft: Draft, context: CapabilityContext = {}): RuntimePreview {
    const mcp = mcpUsage(draft, context.mcpServers);
    const browserOn = context.webMode === 'allowlist' || context.webMode === 'public';
    const writes = draft.roles.some((role) => WRITE_ROLES.has(role));
    const warnings: PreviewWarning[] = [];
    const warn = (code: string, level: Level, message: string) => warnings.push({ code, level, message });

    if (!draft.enabled) warn('disabled', 'caution', 'The bot is turned off here: no trigger can create a job.');
    if (draft.toolPreset === 'read-only' && writes) {
        warn('read-only-writes', 'risky', 'The toolbox is read-only, but a work role needs to change files: those jobs will fail when they try.');
    }
    if (draft.toolPreset === 'read-only' && draft.publishPr && !writes) {
        warn('read-only-pr', 'caution', 'Read-only jobs cannot produce the draft pull request this project asks for.');
    }
    if (draft.toolPreset === 'no-shell' && writes) {
        warn('no-shell', 'caution', 'No shell: the agent can change files but cannot run builds, tests or git commands.');
    }
    if (draft.toolPreset === 'full' && draft.autonomy === 'autonomous') {
        warn('autonomous-shell', 'caution', 'Full toolbox with a fully autonomous agent: it can run shell commands with nobody in the loop.');
    }
    if (draft.autonomy === 'autonomous' && draft.allowAccessRequests) {
        warn('autonomous-access', 'caution', 'Autonomous jobs never wait for an approval, so access requests cannot be granted in time.');
    }
    if (draft.allowedModels.length && !draft.model) {
        warn('model-required', 'risky', 'This project only allows specific models, but no model is chosen: every job is refused.');
    }
    if (draft.allowedProviders.length && !draft.allowedProviders.includes(draft.provider)) {
        warn('provider-not-allowed', 'risky', `“${draft.provider}” is not in the allowed providers: every job is refused until one is chosen.`);
    }
    if (mcp.selected && mcp.names.length === 0 && mcp.total > 0) {
        warn('mcp-none', 'caution', 'This project names MCP servers but enables none: jobs get no MCP tools.');
    }
    if (context.webMode === 'public' && draft.autonomy === 'autonomous') {
        warn('web-public-autonomous', 'risky', 'Public web access with a fully autonomous agent: it can read anything it finds.');
    }
    if (draft.subAgents && !draft.createIssues) {
        warn('sub-agents-without-issues', 'caution', 'Sub-agents need follow-up issues; saving with this combination turns them off.');
    }

    return {
        runtime: context.runtime?.trim() || 'Default worker runtime',
        provider: context.providerName ? `${context.providerName} (${draft.provider})` : draft.provider || 'Not set',
        model: draft.model || 'Provider default',
        harness: draft.harness ? (context.harnessName ? `${context.harnessName} (${draft.harness})` : draft.harness) : (context.harnessName ?? 'Default harness'),
        capabilities: [
            {
                key: 'files',
                label: 'Change files',
                on: draft.toolPreset !== 'read-only',
                detail: draft.toolPreset === 'read-only' ? 'Blocked by the read-only toolbox.' : 'Writes stay inside the file rules.',
            },
            {
                key: 'shell',
                label: 'Run shell commands',
                on: draft.toolPreset === 'full',
                detail: draft.toolPreset === 'full' ? 'Any command the worker image has.' : `Off with the “${TOOL_PRESET_LABELS[draft.toolPreset]}” toolbox.`,
            },
            {
                key: 'browser',
                label: 'Browse the web',
                on: browserOn,
                detail: context.webMode === undefined ? 'Web setting not loaded.' : context.webMode === 'off' ? 'Web access is off.' : context.webMode === 'public' ? 'Any public host.' : 'Allowed hosts only.',
            },
            {
                key: 'mcp',
                label: 'Use MCP tools',
                on: mcp.names.length > 0,
                detail: mcp.names.length ? mcp.names.join(', ') : context.mcpServers ? 'No server reaches this project.' : 'Server list not loaded.',
            },
            {
                key: 'subAgents',
                label: 'Start sub-agents',
                on: draft.createIssues && draft.subAgents,
                detail: draft.createIssues && draft.subAgents ? `Up to ${draft.maxSubAgents} per job.` : 'Off.',
            },
            {
                key: 'access',
                label: 'Ask for more access',
                on: draft.allowAccessRequests,
                detail: draft.allowAccessRequests ? (draft.autonomy === 'autonomous' ? 'Allowed, but an autonomous job will not wait.' : 'An administrator decides.') : 'Off.',
            },
        ],
        warnings,
    };
}

export type ActorKind = 'trusted' | 'listed' | 'stranger';
export type SimTrigger = 'mention' | 'label' | 'assignment' | 'command' | 'opened' | 'reply' | 'manual' | 'automatic';

export interface SimulationInput {
    actorKind: ActorKind;
    actorName?: string;
    /** Empty = infer from the target kind and the labels. */
    role?: string | null;
    kind: 'issue' | 'pull_request';
    labels: string[];
    trigger: SimTrigger;
}

export interface SimulationStep {
    rule: string;
    ok: boolean;
    detail: string;
}

export interface SimulationResult {
    allowed: boolean;
    decidingRule: string;
    reason: string;
    role: string;
    steps: SimulationStep[];
}

const REVIEW_LABEL = 'agent-review';

/** The role a job gets: pull requests are reviewed, the review label triages, anything else solves. */
export function inferJobRole(kind: 'issue' | 'pull_request', labels: readonly string[] = [], reviewLabel = REVIEW_LABEL): string {
    if (kind === 'pull_request') return 'code_reviewer';
    return labels.some((label) => label.trim().toLowerCase() === reviewLabel.toLowerCase()) ? 'issue_triage' : 'issue_solver';
}

/** Who may hand work to the bot, before the trigger or the target is considered. */
export function actorAllowed(draft: Draft, actorKind: ActorKind, actorName = ''): { ok: boolean; detail: string } {
    if (draft.actorMode === 'trusted') {
        return actorKind === 'stranger'
            ? { ok: false, detail: 'Trusted mode only accepts owners, members and collaborators.' }
            : { ok: true, detail: 'Owners, members and collaborators may start work.' };
    }
    const name = actorName.trim();
    if (!name) return { ok: false, detail: 'The project only accepts the people on its list: choose who is acting.' };
    const listed = draft.actors.some((actor) => actor.toLowerCase() === name.toLowerCase());
    return listed
        ? { ok: true, detail: `“${name}” is on the project's list.` }
        : { ok: false, detail: `“${name}” is not on the project's list.` };
}

function triggerCheck(draft: Draft, trigger: SimTrigger): { ok: boolean; detail: string } {
    switch (trigger) {
        case 'mention':
            return draft.allowMention ? { ok: true, detail: 'Tagging the bot can start work.' } : { ok: false, detail: 'Starting work by mention is turned off.' };
        case 'label':
            return draft.allowLabel ? { ok: true, detail: 'The trigger label can start work.' } : { ok: false, detail: 'Starting work by label is turned off.' };
        case 'assignment':
            return draft.allowAssignment ? { ok: true, detail: 'Assigning the bot can start work.' } : { ok: false, detail: 'Starting work by assignment is turned off.' };
        case 'opened':
            return draft.onOpened ? { ok: true, detail: 'Every new issue starts a job.' } : { ok: false, detail: 'Starting on every new issue is off.' };
        case 'reply':
            return draft.followReplies ? { ok: true, detail: 'Replies on the bot’s threads continue the work.' } : { ok: false, detail: 'Replies do not start work here.' };
        case 'command':
            return { ok: true, detail: `A comment starting with “${draft.commentCommand.trim() || '/agent run'}” starts work.` };
        case 'manual':
            return { ok: true, detail: 'Manual runs are started from the dashboard.' };
        case 'automatic':
            return { ok: true, detail: 'The runtime starts this automatically.' };
    }
}

/** Would the draft policy accept this job, and which rule decides? Mirrors the API's order of checks. */
export function simulatePolicy(draft: Draft, input: SimulationInput): SimulationResult {
    const role = input.role?.trim() || inferJobRole(input.kind, input.labels);
    const labels = input.labels.map((label) => label.trim().toLowerCase()).filter(Boolean);
    const steps: SimulationStep[] = [];
    const add = (rule: string, ok: boolean, detail: string) => steps.push({ rule, ok, detail });

    add('Enabled', draft.enabled, draft.enabled ? 'The bot is on for this project.' : 'The bot is turned off here.');

    if (input.trigger === 'manual' || input.trigger === 'automatic') {
        const actor = input.trigger === 'manual' ? 'A dashboard run is started by an administrator.' : 'Started by the runtime, not by a person.';
        add('Actor', true, actor);
    } else {
        const actor = actorAllowed(draft, input.actorKind, input.actorName);
        add('Actor', actor.ok, actor.detail);
    }

    add(
        'Target kind',
        draft.kinds.includes(input.kind),
        draft.kinds.includes(input.kind) ? `${input.kind === 'pull_request' ? 'Pull requests' : 'Issues'} are allowed.` : `${input.kind === 'pull_request' ? 'Pull requests' : 'Issues'} are not a target kind here.`,
    );

    const trigger = triggerCheck(draft, input.trigger);
    add('Trigger', trigger.ok, trigger.detail);

    const blocked = draft.blockLabels.map((label) => label.trim().toLowerCase()).find((label) => labels.includes(label));
    add('Blocked labels', !blocked, blocked ? `Blocked by the “${blocked}” label.` : 'No blocked label is present.');

    const required = draft.requireLabels.map((label) => label.trim().toLowerCase()).filter(Boolean);
    const satisfied = !required.length || required.some((label) => labels.includes(label));
    add(
        'Required labels',
        satisfied,
        satisfied ? 'The required-label rule is met.' : `Needs one of: ${draft.requireLabels.join(', ')}.`,
    );

    const rolesForKind = input.kind === 'pull_request' ? ['code_reviewer'] : ['issue_solver', 'issue_triage'];
    const roleFitsKind = rolesForKind.includes(role);
    const roleOn = draft.roles.includes(role);
    add(
        'Role',
        roleFitsKind && roleOn,
        !roleFitsKind
            ? `“${ROLE_LABELS[role] ?? role}” cannot run on ${input.kind === 'pull_request' ? 'pull requests' : 'issues'}.`
            : roleOn
              ? `“${ROLE_LABELS[role] ?? role}” is enabled.`
              : `“${ROLE_LABELS[role] ?? role}” is not enabled for this project.`,
    );

    const providerAllowed = !draft.allowedProviders.length || draft.allowedProviders.includes(draft.provider);
    const modelAllowed = !draft.allowedModels.length || Boolean(draft.model && draft.allowedModels.includes(draft.model));
    add(
        'AI provider',
        providerAllowed && modelAllowed,
        !providerAllowed
            ? `The policy does not allow the provider “${draft.provider}”.`
            : !modelAllowed
              ? draft.model
                  ? `The policy does not allow the model “${draft.model}”.`
                  : 'The policy only allows specific models: pick one.'
              : 'The provider and model are allowed.',
    );

    const failed = steps.find((step) => !step.ok);
    return {
        allowed: !failed,
        decidingRule: failed?.rule ?? 'All checks pass',
        reason: failed?.detail ?? `A job would be allowed with the “${ROLE_LABELS[role] ?? role}” role.`,
        role,
        steps,
    };
}

/* ── Triggers ─────────────────────────────────────────────────────────────────────────────── */

const MENTION_RE = /@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))/g;

export function normalizeHandle(handle: string): string {
    const trimmed = handle.trim();
    return (trimmed.startsWith('@') ? trimmed : `@${trimmed}`).toLowerCase();
}

export function parseMentions(text: string | null | undefined): string[] {
    if (!text) return [];
    const found = new Set<string>();
    for (const match of text.matchAll(MENTION_RE)) found.add(`@${match[1].toLowerCase()}`);
    return [...found];
}

export function matchedHandles(text: string | null | undefined, handles: readonly string[]): string[] {
    if (!handles.length) return [];
    const mentioned = new Set(parseMentions(text));
    return handles.map(normalizeHandle).filter((handle) => mentioned.has(handle));
}

/** Whether a comment starts with the configured command, as a whole word and regardless of case. */
export function isCommand(body: string, command: string): boolean {
    const wanted = command.trim().toLowerCase();
    if (!wanted) return false;
    const text = body.trim().toLowerCase();
    if (!text.startsWith(wanted)) return false;
    const next = text.charAt(wanted.length);
    return !next || /\s/.test(next);
}

export const TRIGGER_EVENTS = [
    { value: 'issues.opened', label: 'Issue opened' },
    { value: 'issues.labeled', label: 'Label applied to an issue' },
    { value: 'issues.assigned', label: 'Issue assigned' },
    { value: 'issue_comment.created', label: 'Comment created' },
    { value: 'pull_request.opened', label: 'Pull request opened' },
    { value: 'pull_request.ready_for_review', label: 'Pull request ready for review' },
] as const;

export type TriggerTestEvent = (typeof TRIGGER_EVENTS)[number]['value'];

export interface TriggerConfig {
    triggerLabel: string;
    mentionHandles: string[];
    reviewLabel: string;
    /** Whether the platform has a machine user whose assignment hands work over. */
    botAssignee: boolean;
}

export interface TriggerTestInput {
    event: TriggerTestEvent;
    actorName: string;
    actorKind: ActorKind;
    labels: string[];
    appliedLabel: string;
    /** Issue body or comment text; mention and command detection both read it. */
    text: string;
    assignedToBot: boolean;
}

export interface TriggerTestResult {
    fired: boolean;
    trigger: string | null;
    role: string | null;
    kind: 'issue' | 'pull_request';
    autonomy: Draft['autonomy'];
    reason: string;
    mentionMatched: string[];
    /** The draft policy's verdict on the job this trigger would create. */
    policy: SimulationResult | null;
}

/** Replays the API's trigger order for one fixture: mention, assignment, label, opening, review, command. */
export function testTrigger(draft: Draft, config: TriggerConfig, input: TriggerTestInput): TriggerTestResult {
    const kind: 'issue' | 'pull_request' = input.event.startsWith('pull_request') ? 'pull_request' : 'issue';
    const autonomy = draft.autonomy;
    const ignore = (reason: string): TriggerTestResult => ({
        fired: false,
        trigger: null,
        role: null,
        kind,
        autonomy,
        reason,
        mentionMatched: [],
        policy: null,
    });
    const fire = (trigger: string, reason: string, labels: string[], mentionMatched: string[] = []): TriggerTestResult => {
        const role = inferJobRole(kind, labels, config.reviewLabel);
        const simTrigger: SimTrigger =
            trigger === 'mention' ? 'mention'
            : trigger === 'issue_comment' ? 'mention'
            : trigger === 'issue_label' ? 'label'
            : trigger === 'assigned' ? 'assignment'
            : trigger === 'issue_opened' ? 'opened'
            : 'automatic';
        return {
            fired: true,
            trigger,
            role,
            kind,
            autonomy,
            reason,
            mentionMatched,
            policy: simulatePolicy(draft, {
                actorKind: input.actorKind,
                actorName: input.actorName,
                role,
                kind,
                labels,
                trigger: simTrigger,
            }),
        };
    };

    if (!draft.enabled) return ignore('The bot is turned off here: no trigger fires.');

    const mentionable =
        input.event === 'issues.opened' ||
        input.event === 'issue_comment.created' ||
        input.event === 'pull_request.opened' ||
        input.event === 'pull_request.ready_for_review';
    const handles = matchedHandles(input.text, config.mentionHandles);
    if (mentionable && handles.length) {
        const actor = actorAllowed(draft, input.actorKind, input.actorName);
        if (!actor.ok) return ignore(`The mention is refused: ${actor.detail}`);
        return fire('mention', `The bot is mentioned (${handles.join(', ')}).`, input.labels, handles);
    }

    if (input.event === 'issues.assigned') {
        if (!config.botAssignee) return ignore('No bot account is linked for assignment: link one on the Bot page.');
        if (!input.assignedToBot) return ignore('The issue is assigned to someone other than the bot.');
        return fire('assigned', 'The issue is assigned to the bot.', input.labels);
    }

    if (input.event === 'issues.labeled') {
        const label = input.appliedLabel.trim();
        if (label.toLowerCase() === config.triggerLabel.toLowerCase()) {
            return fire('issue_label', `The “${label}” trigger label is applied.`, [...input.labels, label]);
        }
        if (label.toLowerCase() === config.reviewLabel.toLowerCase()) {
            return fire('issue_label', `The “${label}” review label is applied.`, [...input.labels, label]);
        }
        return ignore(`“${label || 'No label'}” is neither the trigger label (“${config.triggerLabel}”) nor the review label (“${config.reviewLabel}”).`);
    }

    if (input.event === 'issues.opened') {
        if (!draft.onOpened) return ignore('Starting on every new issue is off.');
        return fire('issue_opened', 'The issue was opened and the project starts on every new issue.', input.labels);
    }

    if (input.event === 'pull_request.opened' || input.event === 'pull_request.ready_for_review') {
        if (!draft.autoReview) return ignore('Reviewing every new pull request is off.');
        return fire('pull_request', 'The pull request is new or ready for review, and automatic review is on.', input.labels);
    }

    if (input.event === 'issue_comment.created') {
        const command = draft.commentCommand.trim() || '/agent run';
        if (!isCommand(input.text, command)) return ignore(`The comment does not start with “${command}”.`);
        const actor = actorAllowed(draft, input.actorKind, input.actorName);
        if (!actor.ok) return ignore(`The command is refused: ${actor.detail}`);
        return fire('issue_comment', `The comment starts with “${command}”.`, input.labels);
    }

    return ignore('This event is not a trigger.');
}

/* ── Standards ────────────────────────────────────────────────────────────────────────────── */

/** What the native agent reads as project guidance, in this order (first 6000 characters in total). */
export const GUIDELINE_FILES = ['AGENTS.md', 'AGENT.md', 'CLAUDE.md', 'CONTRIBUTING.md', '.github/CONTRIBUTING.md'] as const;
export const GUIDELINES_MAX_CHARS = 6000;
export const SKILL_ROOTS = ['.agents/skills', '.claude/skills', 'skills'] as const;
export const SKILL_MAX_BYTES = 30_000;

/** A copyable starting point for the project's own AGENTS.md. */
export function agentsTemplate(where: Pick<Target, 'id' | 'label' | 'platformName'>): string {
    return `# AGENTS.md

Guidance for AI agents working on ${where.label} (${where.platformName}: ${where.id}).
This file is read from the code checkout at the start of every job.

## Where the code lives

- Main repository: ${where.id}
- Other repositories this job may use are listed in its context; use them read-only unless the context says write.

## Commands

- Install: <add the command>
- Build: <add the command>
- Test: <add the command>
- Lint: <add the command>

## Conventions

- Match the existing structure, naming and style before inventing new patterns.
- Keep changes focused: do not refactor unrelated code in the same change.
- Add or update tests for behaviour you change.
- Never commit secrets, credentials or generated files.

## Before you finish

- Run the tests that cover what you changed and say what you ran.
- Summarise what changed, why, and anything you could not verify.
- If something is unclear, say so in the summary instead of guessing silently.
`;
}
