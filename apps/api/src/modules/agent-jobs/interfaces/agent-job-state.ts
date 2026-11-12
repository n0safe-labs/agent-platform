/**
 * Explicit agent job lifecycle.
 *
 * Pure, dependency-free and unit tested: this is the single source of truth for
 * which state changes are legal. Errors and cancellation are first-class
 * transitions, not side effects.
 */

export const AGENT_JOB_STATES = [
    'QUEUED',
    'SCHEDULING',
    'PROVISIONING',
    'STARTING',
    'RUNNING',
    'WAITING_FOR_INPUT',
    'VALIDATING',
    'PUBLISHING',
    'SUCCEEDED',
    'FAILED',
    'CANCELLED',
    'TIMED_OUT',
    'CLEANING_UP',
] as const;

export type AgentJobState = (typeof AGENT_JOB_STATES)[number];

export const TERMINAL_STATES: readonly AgentJobState[] = [
    'SUCCEEDED',
    'FAILED',
    'CANCELLED',
    'TIMED_OUT',
];

/** States of a job that is not finished (a parked job included). */
export const ACTIVE_STATES: readonly AgentJobState[] = [
    'SCHEDULING',
    'PROVISIONING',
    'STARTING',
    'RUNNING',
    'WAITING_FOR_INPUT',
    'VALIDATING',
    'PUBLISHING',
    'CLEANING_UP',
];

/**
 * States that hold a worker and count against concurrency budgets. WAITING_FOR_INPUT does not: its container is
 * removed when it parks, so a job waiting for an answer or an access decision must not block its repository, and a
 * controller restart must not fail it.
 */
export const WORKER_STATES: readonly AgentJobState[] = ACTIVE_STATES.filter((state) => state !== 'WAITING_FOR_INPUT');

const TRANSITIONS: Record<AgentJobState, readonly AgentJobState[]> = {
    QUEUED: ['SCHEDULING', 'CANCELLED', 'FAILED'],
    SCHEDULING: ['PROVISIONING', 'QUEUED', 'FAILED', 'CANCELLED', 'TIMED_OUT'],
    PROVISIONING: ['STARTING', 'CLEANING_UP', 'FAILED', 'CANCELLED', 'TIMED_OUT'],
    STARTING: ['RUNNING', 'CLEANING_UP', 'FAILED', 'CANCELLED', 'TIMED_OUT'],
    RUNNING: ['WAITING_FOR_INPUT', 'VALIDATING', 'CLEANING_UP', 'FAILED', 'CANCELLED', 'TIMED_OUT'],
    WAITING_FOR_INPUT: ['QUEUED', 'RUNNING', 'CLEANING_UP', 'FAILED', 'CANCELLED', 'TIMED_OUT'],
    VALIDATING: ['PUBLISHING', 'CLEANING_UP', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'TIMED_OUT'],
    PUBLISHING: ['CLEANING_UP', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'TIMED_OUT'],
    SUCCEEDED: ['CLEANING_UP'],
    FAILED: ['CLEANING_UP'],
    CANCELLED: ['CLEANING_UP'],
    TIMED_OUT: ['CLEANING_UP'],
    CLEANING_UP: ['SUCCEEDED', 'FAILED', 'CANCELLED', 'TIMED_OUT'],
};

export function isTerminal(state: AgentJobState): boolean {
    return TERMINAL_STATES.includes(state);
}

export function isActive(state: AgentJobState): boolean {
    return ACTIVE_STATES.includes(state);
}

export function canTransition(from: AgentJobState, to: AgentJobState): boolean {
    return TRANSITIONS[from]?.includes(to) ?? false;
}

export function allowedTransitions(from: AgentJobState): readonly AgentJobState[] {
    return TRANSITIONS[from] ?? [];
}

export class InvalidTransitionError extends Error {
    constructor(
        readonly from: AgentJobState,
        readonly to: AgentJobState,
    ) {
        super(`Invalid agent job transition ${from} -> ${to}`);
        this.name = 'InvalidTransitionError';
    }
}

export function assertTransition(from: AgentJobState, to: AgentJobState): void {
    if (!canTransition(from, to)) {
        throw new InvalidTransitionError(from, to);
    }
}
