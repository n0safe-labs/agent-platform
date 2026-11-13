import { describe, expect, it } from 'vitest';
import { cleanClaimPath, parseAgentComment, parseAgentMessage, parseEnvironmentNote, parseMemoryNote, parseWorkClaim } from '@agent-platform/api-contracts';

describe('parseAgentComment', () => {
    it('needs a body, defaults the kind and the key, and trims', () => {
        expect(parseAgentComment({ body: '  Looks like the cache is stale.  ', title: 'Finding' })).toEqual({ key: 'note', kind: 'note', title: 'Finding', body: 'Looks like the cache is stale.' });
        expect(parseAgentComment({ body: '', title: 'x' })).toBeNull();
        expect(parseAgentComment(null)).toBeNull();
        expect(parseAgentComment({ body: 'x', kind: 'plan' })?.key).toBe('plan');
    });

    it('accepts only safe keys and known kinds', () => {
        expect(parseAgentComment({ body: 'x', key: 'Step-1' })?.key).toBe('step-1');
        expect(parseAgentComment({ body: 'x', key: 'has space!', kind: 'finding' })?.key).toBe('finding');
        expect(parseAgentComment({ body: 'x', kind: 'shout' })?.kind).toBe('note');
        expect(parseAgentComment({ body: 'x'.repeat(9000) })?.body).toHaveLength(4000);
    });
});

describe('parseMemoryNote', () => {
    it('needs a title and a body; tags are cleaned; the scope defaults to the project', () => {
        const note = parseMemoryNote({ title: 'Use bun, not npm', body: 'The repo has a bun.lock.', kind: 'convention', tags: ['Tooling', 'tooling', 'bad tag!', 'ci.yml'], scope: 'repository' });
        expect(note).toEqual({ kind: 'convention', title: 'Use bun, not npm', body: 'The repo has a bun.lock.', tags: ['tooling', 'ci.yml'], scope: 'repository' });
        expect(parseMemoryNote({ title: 'x' })).toBeNull();
        expect(parseMemoryNote({ title: 'a', body: 'b', kind: 'nonsense', scope: 'global' })).toMatchObject({ kind: 'fact', scope: 'project' });
    });
});

describe('work claims', () => {
    it('keeps real repository-relative paths and drops anything that could leave the repository', () => {
        expect(cleanClaimPath('./src/payments/')).toBe('src/payments/');
        expect(cleanClaimPath('/docs/api.md')).toBe('docs/api.md');
        for (const bad of ['../secrets', 'src/../../x', '.git/config', '.git', 'src/*.ts', '', 'a\nb', 7]) expect(cleanClaimPath(bad as never), String(bad)).toBeNull();
    });

    it('needs at least one valid path, removes duplicates and caps the list', () => {
        expect(parseWorkClaim({ paths: ['src/a.ts', 'src/a.ts', '../x'], intent: 'Fix the parser' })).toEqual({ paths: ['src/a.ts'], intent: 'Fix the parser' });
        expect(parseWorkClaim({ paths: ['../x'] })).toBeNull();
        expect(parseWorkClaim({ paths: Array.from({ length: 40 }, (_, index) => `f${index}.ts`) })?.paths).toHaveLength(20);
    });
});

describe('parseAgentMessage', () => {
    it('reaches everyone unless a job id is given', () => {
        expect(parseAgentMessage({ body: 'I am changing the schema', kind: 'warning' })).toEqual({ to: 'all', kind: 'warning', body: 'I am changing the schema' });
        const id = '0b6f0a6e-6b0e-4c0b-9d0a-1d3f4f0e8a11';
        expect(parseAgentMessage({ body: 'Which file?', to: id.toUpperCase(), kind: 'question' })).toEqual({ to: id, kind: 'question', body: 'Which file?' });
        expect(parseAgentMessage({ body: 'x', to: 'not-an-id' })?.to).toBe('all');
        expect(parseAgentMessage({ body: '  ' })).toBeNull();
    });
});

describe('parseEnvironmentNote', () => {
    const base = { name: 'QA-EU', base_url: 'https://qa-eu.acme.test/', notes: 'login with the qa account' };
    it('accepts any label as the kind and defaults to other', () => {
        expect(parseEnvironmentNote({ ...base, kind: 'qa-eu' })).toMatchObject({ name: 'qa-eu', kind: 'qa-eu', baseUrl: 'https://qa-eu.acme.test', apiUrl: null });
        expect(parseEnvironmentNote({ ...base, kind: ' Customer-Demo ' })?.kind).toBe('customer-demo');
        expect(parseEnvironmentNote({ ...base, kind: 'staging' })?.kind).toBe('staging');
        expect(parseEnvironmentNote({ ...base, kind: 'Not a label!' })?.kind).toBe('other');
        expect(parseEnvironmentNote({ ...base, kind: 'x'.repeat(41) })?.kind).toBe('other');
        expect(parseEnvironmentNote(base)?.kind).toBe('other');
    });
    it('still refuses a bad name or address', () => {
        expect(parseEnvironmentNote({ ...base, name: 'has space' })).toBeNull();
        expect(parseEnvironmentNote({ ...base, base_url: 'ftp://x.test' })).toBeNull();
    });
});
