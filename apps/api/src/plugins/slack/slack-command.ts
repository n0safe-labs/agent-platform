/** What `/agent` can ask for. Each maps to one agent role. */
export const SLACK_ACTIONS = ['job', 'triage', 'learn'] as const;
export type SlackAction = (typeof SLACK_ACTIONS)[number];

export interface SlackCommand {
    action: SlackAction;
    /** The linked project (a work scope on the configured platform); null when the default is used. */
    project: string | null;
    request: string;
}

const MAX_REQUEST = 4000;

/** Slack posts slash commands as `application/x-www-form-urlencoded`. */
export function parseSlackForm(rawBody: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [key, value] of new URLSearchParams(rawBody)) out[key] = value;
    return out;
}

/**
 * `/agent [job|triage|learn] [project] request...`
 *
 * The action defaults to `job`. The project is the second word only when it is one the caller knows (the configured
 * default or a scope-looking value); otherwise the whole remainder is the request. Pure: the caller resolves the
 * project against the links it has.
 */
export function parseSlackCommand(text: string | undefined, options: { project?: string | null } = {}): SlackCommand | { error: string } {
    const words = (text ?? '').trim().split(/\s+/).filter(Boolean);
    if (!words.length) return { error: 'Say what to do: `/agent job <project> fix the flaky test`' };
    const action = (SLACK_ACTIONS as readonly string[]).includes(words[0]) ? (words.shift() as SlackAction) : 'job';
    let project: string | null = null;
    const next = words[0];
    if (next && (next === options.project || /^[\w.-]+\/[\w.-]+$/.test(next) || /^[A-Z][A-Z0-9_]*$/.test(next))) {
        project = words.shift() ?? null;
    }
    const request = words.join(' ').trim();
    if (!request) return { error: 'Add what to do after the project: `/agent job <project> fix the flaky test`' };
    if (!project && !options.project) return { error: 'Name a linked project: `/agent job <project> fix the flaky test`' };
    return { action, project: project ?? options.project ?? null, request: request.slice(0, MAX_REQUEST) };
}
