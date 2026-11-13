import { describe, expect, it } from 'vitest';
import { effectivePermissions, mayServeJob, mayUseTool, projectOf, type ExtensionAccess } from './access';

const access: ExtensionAccess = { granted: ['tools'], roles: ['admin', 'issue_solver', 'code_reviewer'], projects: ['github:acme/app'], allProjects: false, disabledTools: ['danger'] };
const job = { role: 'issue_solver', project: 'github:acme/app' };
const base = { effective: ['tools'] as string[], enabled: true, access, job };

describe('effectivePermissions', () => {
    it('is requested intersected with granted; nothing by default', () => {
        expect(effectivePermissions(['tools', 'network'], ['tools', 'ui'])).toEqual(['tools']);
        expect(effectivePermissions(['tools'], [])).toEqual([]);
        expect(effectivePermissions(undefined, ['tools'])).toEqual([]);
    });
});

describe('projectOf', () => {
    it('is <platform>:<scope>, falling back to the repository', () => {
        expect(projectOf({ sourcePlugin: 'jira', sourceScope: 'KEY', repositoryFullName: 'acme/app' })).toBe('jira:KEY');
        expect(projectOf({ sourcePlugin: 'github', sourceScope: null, repositoryFullName: 'acme/app' })).toBe('github:acme/app');
    });
});

describe('mayUseTool', () => {
    const tool = { name: 'lookup', readOnly: false };
    it('allows a granted, enabled extension for a listed role and project', () => {
        expect(mayUseTool({ ...base, tool })).toBe(true);
    });
    it('needs the tools permission, enabled, a listed job role and project', () => {
        expect(mayUseTool({ ...base, effective: [], tool })).toBe(false);
        expect(mayUseTool({ ...base, enabled: false, tool })).toBe(false);
        expect(mayUseTool({ ...base, job: { ...job, role: 'qa_tester' }, tool })).toBe(false);
        expect(mayUseTool({ ...base, job: { ...job, project: 'github:acme/other' }, tool })).toBe(false);
    });
    it('allProjects opens every project, but roles still apply', () => {
        const open = { ...access, allProjects: true };
        expect(mayUseTool({ ...base, access: open, job: { ...job, project: 'x:y' }, tool })).toBe(true);
        expect(mayUseTool({ ...base, access: open, job: { role: 'qa_tester', project: 'x:y' }, tool })).toBe(false);
    });
    it('nobody is allowed until projects are set; job roles filter only when listed; bare scopes match', () => {
        expect(mayServeJob({ ...base, access: { ...access, projects: [], allProjects: false } })).toBe(false);
        expect(mayServeJob({ ...base, access: { ...access, roles: [], projects: ['acme/app'] } })).toBe(true);
        expect(mayServeJob({ ...base, access: { ...access, roles: ['admin'], allProjects: true } })).toBe(true);
    });
    it('disabled tools are never offered', () => {
        expect(mayUseTool({ ...base, tool: { name: 'danger', readOnly: true } })).toBe(false);
    });
    it('read-only roles only get readOnly tools', () => {
        const reviewer = { ...job, role: 'code_reviewer' };
        expect(mayUseTool({ ...base, job: reviewer, tool: { name: 'write', readOnly: false } })).toBe(false);
        expect(mayUseTool({ ...base, job: reviewer, tool: { name: 'write' } })).toBe(false);
        expect(mayUseTool({ ...base, job: reviewer, tool: { name: 'read', readOnly: true } })).toBe(true);
    });
});
