import { describe, expect, it } from 'vitest';
import { agentJobTargetTypeSchema, agentRoleSchema } from '@agent-platform/api-contracts';
import { AGENT_ROLES } from './roles';
import { jobTargetType, type ReviewTarget } from './review-target';

/**
 * The API validates what it returns against the contract: a job role or target type the contract does not list turns every
 * job listing into a 500 as soon as one such job exists. These tests keep the two lists in step.
 */
describe('job fields stay inside the contract', () => {
    it('every role the platform can assign is a role the contract returns', () => {
        for (const role of AGENT_ROLES) expect(agentRoleSchema.options, role).toContain(role);
    });

    it('every target type a review request can store is a job target type the contract returns', () => {
        const targets: ReviewTarget[] = [
            { type: 'ticket', number: 1 },
            { type: 'pull_request', number: 1 },
            { type: 'release', tag: 'v1' },
            { type: 'range', base: 'a', head: 'b' },
            { type: 'commits', shas: ['abcdef1'] },
            { type: 'url', url: 'https://example.com/a/b/pull/1' },
            { type: 'repository', paths: [] },
            { type: 'diff', title: '', patch: 'x' },
            { type: 'text', title: '', body: 'x' },
            { type: 'task' },
        ] as ReviewTarget[];
        for (const target of targets) expect(agentJobTargetTypeSchema.options, target.type).toContain(jobTargetType(target));
    });
});
