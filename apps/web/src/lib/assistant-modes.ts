/** The two per-conversation switches: auto sub-agents, and plan first. Stored in the browser, like the model choice. */

export interface AgentModes {
    /** The assistant decides when a sub-agent is worth starting, and summarizes it. */
    autoAgents: boolean;
    /** The assistant proposes a plan and waits for approval before acting. */
    planMode: boolean;
}

export const DEFAULT_MODES: AgentModes = { autoAgents: true, planMode: false };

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
