import { describe, expect, it } from 'vitest';
import { inferRole, isAgentRole } from './roles';

describe('inferRole', () => {
    it('routes issues to the issue solver', () => {
        expect(inferRole({ targetType: 'issue', action: 'labeled', label: 'agent-ready' })).toBe('issue_solver');
    });

    it('routes pull requests to the code reviewer', () => {
        expect(inferRole({ targetType: 'pull_request', action: 'opened' })).toBe('code_reviewer');
    });

    it('routes the review label to issue triage', () => {
        expect(inferRole({ targetType: 'issue', action: 'labeled', label: 'agent-review' })).toBe('issue_triage');
        expect(
            inferRole({ targetType: 'issue', action: 'labeled', label: 'review-me', reviewLabel: 'review-me' }),
        ).toBe('issue_triage');
    });
});

describe('isAgentRole', () => {
    it('accepts known roles', () => {
        expect(isAgentRole('code_reviewer')).toBe(true);
        expect(isAgentRole('nope')).toBe(false);
    });
});
