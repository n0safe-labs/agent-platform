import { describe, expect, it } from 'vitest';
import { prepareSpawn, validateSpawn, validateSpawnOutput } from './spawn-contract';

const base = { parentJobId: 'job-1', title: 'Fix the flaky test', task: 'Make the retry test deterministic.' };

describe('validateSpawn', () => {
    it('accepts a minimal contract and fills safe defaults', () => {
        const result = validateSpawn(base);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.value).toMatchObject({ ...base, role: 'issue_solver', artifacts: [] });
    });

    it('accepts artifacts the child starts with', () => {
        const result = validateSpawn({
            ...base,
            role: 'code_reviewer',
            repository: 'acme/app',
            artifacts: [
                { name: 'parent.patch', kind: 'patch', path: 'out/parent.patch' },
                { name: 'ci.log', kind: 'log', url: 'https://ci.example.com/log/1' },
            ],
        });
        expect(result.ok).toBe(true);
    });

    it('rejects a blank task, an oversized title and unknown fields', () => {
        expect(validateSpawn({ ...base, task: '  ' }).ok).toBe(false);
        expect(validateSpawn({ ...base, title: 'x'.repeat(201) }).ok).toBe(false);
        expect(validateSpawn({ ...base, extra: true }).ok).toBe(false);
        expect(validateSpawn(null).ok).toBe(false);
    });

    it('rejects unsafe artifact locators and duplicate names', () => {
        expect(validateSpawn({ ...base, artifacts: [{ name: 'x', path: '../etc/passwd' }] }).ok).toBe(false);
        expect(validateSpawn({ ...base, artifacts: [{ name: 'x', path: '/etc/passwd' }] }).ok).toBe(false);
        expect(validateSpawn({ ...base, artifacts: [{ name: 'x' }] }).ok).toBe(false);
        expect(validateSpawn({ ...base, artifacts: [{ name: 'x', path: 'a.patch' }, { name: 'X', path: 'b.patch' }] }).ok).toBe(false);
    });

    it('bounds the number of artifacts', () => {
        const artifacts = Array.from({ length: 51 }, (_, index) => ({ name: `a${index}`, path: `out/${index}.patch` }));
        expect(validateSpawn({ ...base, artifacts }).ok).toBe(false);
    });
});

describe('prepareSpawn', () => {
    it('names the role, place and carried artifacts', () => {
        const prepared = prepareSpawn({
            ...base,
            role: 'qa_tester',
            repository: 'acme/api',
            artifacts: [{ name: 'failures.log', kind: 'log', path: 'out/failures.log' }],
        });
        expect(prepared.note).toContain('qa_tester');
        expect(prepared.note).toContain('acme/api');
        expect(prepared.note).toContain('failures.log');
        expect(prepared.artifacts).toHaveLength(1);
        expect(prepared.output.schema).toBe('handoff');
    });
});

describe('validateSpawnOutput', () => {
    it('accepts a handoff and rejects a missing summary', () => {
        expect(validateSpawnOutput({ summary: 'done' }).ok).toBe(true);
        expect(validateSpawnOutput({}).ok).toBe(false);
        expect(validateSpawnOutput({ summary: 'done', files: [{ path: '../x' }] }).ok).toBe(false);
    });
});
