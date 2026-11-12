import { describe, expect, it } from 'vitest';
import {
    AGENT_JOB_STATES,
    allowedTransitions,
    canTransition,
    isActive,
    isTerminal,
} from './agent-job-state';

describe('agent job state machine', () => {
    it('marks the four outcome states as terminal', () => {
        expect(['SUCCEEDED', 'FAILED', 'CANCELLED', 'TIMED_OUT'].every((s) => isTerminal(s as never))).toBe(true);
        expect(isTerminal('RUNNING')).toBe(false);
    });

    it('treats in-flight states as active', () => {
        expect(isActive('RUNNING')).toBe(true);
        expect(isActive('PROVISIONING')).toBe(true);
        expect(isActive('QUEUED')).toBe(false);
        expect(isActive('SUCCEEDED')).toBe(false);
    });

    it('allows the happy path QUEUED -> ... -> SUCCEEDED', () => {
        const path = [
            ['QUEUED', 'SCHEDULING'],
            ['SCHEDULING', 'PROVISIONING'],
            ['PROVISIONING', 'STARTING'],
            ['STARTING', 'RUNNING'],
            ['RUNNING', 'VALIDATING'],
            ['VALIDATING', 'SUCCEEDED'],
        ] as const;
        for (const [from, to] of path) {
            expect(canTransition(from, to)).toBe(true);
        }
    });

    it('rejects illegal transitions such as QUEUED -> SUCCEEDED', () => {
        expect(canTransition('QUEUED', 'SUCCEEDED')).toBe(false);
        expect(canTransition('SUCCEEDED', 'RUNNING')).toBe(false);
        expect(canTransition('QUEUED', 'RUNNING')).toBe(false);
    });

    it('lets an answer queue a fresh attempt, while keeping the running path', () => {
        expect(canTransition('WAITING_FOR_INPUT', 'QUEUED')).toBe(true);
        expect(canTransition('WAITING_FOR_INPUT', 'RUNNING')).toBe(true);
    });

    it('lets any running job be cancelled or timed out', () => {
        for (const state of ['PROVISIONING', 'STARTING', 'RUNNING', 'VALIDATING'] as const) {
            expect(canTransition(state, 'CANCELLED')).toBe(true);
            expect(canTransition(state, 'TIMED_OUT')).toBe(true);
        }
    });

    it('only exposes declared transitions', () => {
        expect(allowedTransitions('SUCCEEDED')).toEqual(['CLEANING_UP']);
        expect(AGENT_JOB_STATES.length).toBe(13);
    });
});
