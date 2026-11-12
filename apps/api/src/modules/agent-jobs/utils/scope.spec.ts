import { describe, expect, it } from 'vitest';
import { assertInScope, filterInScope, isInScope, ScopeViolationError } from './scope';

const scope = { primary: 'acme/app', allowed: ['acme/shared-lib', 'acme/docs'] };

describe('isInScope', () => {
    it('always allows the primary repository', () => {
        expect(isInScope(scope, 'acme/app')).toBe(true);
    });

    it('allows configured repositories, case-insensitively', () => {
        expect(isInScope(scope, 'ACME/Shared-Lib')).toBe(true);
    });

    it('refuses everything else', () => {
        expect(isInScope(scope, 'acme/other')).toBe(false);
        expect(isInScope({ primary: 'acme/app', allowed: [] }, 'acme/other')).toBe(false);
    });
});

describe('assertInScope', () => {
    it('throws a scope violation outside the allowlist', () => {
        expect(() => assertInScope(scope, 'acme/other')).toThrow(ScopeViolationError);
        expect(() => assertInScope(scope, 'acme/shared-lib')).not.toThrow();
    });
});

describe('filterInScope', () => {
    it('keeps only in-scope references', () => {
        const refs = [
            { repositoryFullName: 'acme/app', number: 1 },
            { repositoryFullName: 'acme/shared-lib', number: 2 },
            { repositoryFullName: 'evil/repo', number: 3 },
        ];
        expect(filterInScope(scope, refs).map((r) => r.number)).toEqual([1, 2]);
    });
});
