import type { CiCompletion, HostEvent } from '@agent-platform/plugin-sdk';

/** Injected where the automations module lives; keeping the token here lets the webhook hook import it without a module cycle. */
export const AUTOMATION_EVENTS = Symbol('AUTOMATION_EVENTS');

/** The narrow surface the existing webhook pipeline forwards events through. Never throws. */
export interface AutomationEvents {
    handleCiCompleted(ci: CiCompletion, source: string): Promise<void>;
    handleIssueEvent(event: Extract<HostEvent, { type: 'work' }>, source: string): Promise<void>;
}
