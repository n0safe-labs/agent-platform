import { EXTENSION_PERMISSIONS, type ExtensionPermission } from '@agent-platform/plugin-sdk';

/** Roles that must not change anything: they only get tools marked `readOnly`. */
export const READ_ONLY_ROLES: readonly string[] = ['code_reviewer', 'issue_triage', 'qa_tester', 'investigator'];

export interface ExtensionAccess {
    granted: string[];
    roles: string[];
    projects: string[];
    allProjects: boolean;
    disabledTools: string[];
}

export const NO_ACCESS: ExtensionAccess = { granted: [], roles: [], projects: [], allProjects: false, disabledTools: [] };

/** What a job is, as far as extensions are concerned. */
export interface JobLike {
    id?: string;
    role?: string;
    sourcePlugin: string;
    sourceScope?: string | null;
    repositoryFullName: string;
}

/** `<platform>:<project>`. */
export function projectOf(job: Pick<JobLike, 'sourcePlugin' | 'sourceScope' | 'repositoryFullName'>): string {
    return `${job.sourcePlugin}:${job.sourceScope ?? job.repositoryFullName}`;
}

/** What an extension may do: what its manifest asks for, narrowed to what an administrator granted. */
export function effectivePermissions(requested: readonly string[] | undefined, granted: readonly string[]): ExtensionPermission[] {
    return EXTENSION_PERMISSIONS.filter((permission) => (requested ?? []).includes(permission) && granted.includes(permission));
}

const JOB_ROLES: readonly string[] = ['issue_solver', 'code_reviewer', 'issue_triage', 'qa_tester', 'investigator'];

/**
 * Whether the extension's tools (or text, for `prompt`) may be offered to a job. Pure.
 * `projects` hold plain scope ids (`owner/repo`, a Jira key) or full `<platform>:<scope>`; either matches.
 * `roles` mix dashboard roles (admin/viewer, for panels) and optional job roles: job roles filter only when some are listed.
 */
export function mayServeJob(input: { effective: readonly string[]; enabled: boolean; access: ExtensionAccess; job: { role: string; project: string } }): boolean {
    const { access, job } = input;
    if (!input.enabled) return false;
    const jobRoles = access.roles.filter((role) => JOB_ROLES.includes(role));
    if (jobRoles.length > 0 && !jobRoles.includes(job.role)) return false;
    const bare = job.project.includes(':') ? job.project.slice(job.project.indexOf(':') + 1) : job.project;
    return access.allProjects || access.projects.includes(job.project) || access.projects.includes(bare);
}

/** Whether one tool may be offered to a job (the extension must already serve the job). */
export function mayUseTool(input: { effective: readonly string[]; enabled: boolean; access: ExtensionAccess; job: { role: string; project: string }; tool: { name: string; readOnly?: boolean } }): boolean {
    if (!input.effective.includes('tools')) return false;
    if (!mayServeJob(input)) return false;
    if (input.access.disabledTools.includes(input.tool.name)) return false;
    if (READ_ONLY_ROLES.includes(input.job.role) && input.tool.readOnly !== true) return false;
    return true;
}
