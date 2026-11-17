/** The two per-conversation switches: auto sub-agents, and plan first. Stored in the browser, like the model choice. */

export interface AgentModes {
    /** The assistant decides when a sub-agent is worth starting, and summarizes it. */
    autoAgents: boolean;
    /** The assistant proposes a plan and waits for approval before acting. */
    planMode: boolean;
}

export const DEFAULT_MODES: AgentModes = { autoAgents: true, planMode: false };

export type AgentModeKey = keyof AgentModes;

/** The two switches, in the order the menu lists them, with the sentence each state deserves. */
export const MODE_OPTIONS: ReadonlyArray<{ key: AgentModeKey; label: string; on: string; off: string }> = [
    { key: 'planMode', label: 'Plan first', on: 'It proposes a plan; nothing runs until you approve.', off: 'Answer and act directly.' },
    { key: 'autoAgents', label: 'Auto sub-agents', on: 'It may start sub-agents on its own.', off: 'Sub-agents only when you ask.' },
];

export const toggleMode = (modes: AgentModes, key: AgentModeKey): AgentModes => ({ ...modes, [key]: !modes[key] });

/** What the one mode control shows, and says, for the current switches. */
export function modeLabel(modes: AgentModes): string {
    if (modes.planMode && modes.autoAgents) return 'Plan · Auto';
    if (modes.planMode) return 'Plan first';
    if (modes.autoAgents) return 'Auto agents';
    return 'Direct';
}

export function modeDescription(modes: AgentModes): string {
    if (modes.planMode && modes.autoAgents) return 'It proposes a plan first; sub-agents run when they help.';
    if (modes.planMode) return MODE_OPTIONS[0]!.on;
    if (modes.autoAgents) return MODE_OPTIONS[1]!.on;
    return 'Answers and acts directly; sub-agents only when you ask.';
}

const KEY_PREFIX = 'ap-assistant-modes:';

export function readModes(conversationId: string | null): AgentModes {
    if (typeof window === 'undefined' || !conversationId) return DEFAULT_MODES;
    try {
        const raw = window.localStorage.getItem(`${KEY_PREFIX}${conversationId}`);
        if (!raw) return DEFAULT_MODES;
        const parsed = JSON.parse(raw) as Partial<AgentModes>;
        return { autoAgents: parsed.autoAgents !== false, planMode: parsed.planMode === true };
    } catch {
        return DEFAULT_MODES;
    }
}

export function writeModes(conversationId: string | null, modes: AgentModes): void {
    if (typeof window === 'undefined' || !conversationId) return;
    try {
        const key = `${KEY_PREFIX}${conversationId}`;
        if (modes.autoAgents === DEFAULT_MODES.autoAgents && modes.planMode === DEFAULT_MODES.planMode) window.localStorage.removeItem(key);
        else window.localStorage.setItem(key, JSON.stringify(modes));
    } catch {
        /* storage blocked */
    }
}
