/**
 * Agent roles. A single platform hosts several roles; the web app enables the
 * ones a repository wants and the trigger decides which one a job runs as.
 */

export const AGENT_ROLES = ['issue_solver', 'code_reviewer', 'issue_triage', 'qa_tester', 'investigator'] as const;
export type AgentRole = (typeof AGENT_ROLES)[number];

/** Roles that look and report: they are never given tools that change files. */
export const READ_ONLY_ROLES: readonly AgentRole[] = ['code_reviewer', 'issue_triage', 'qa_tester', 'investigator'];

export function isAgentRole(value: string): value is AgentRole {
    return (AGENT_ROLES as readonly string[]).includes(value);
}

export interface RoleInferenceInput {
    targetType: 'issue' | 'pull_request';
    /** GitHub action, e.g. labeled | opened | created. */
    action?: string;
    /** Trigger label, when the trigger was a label. */
    label?: string;
    /** Configured review label, defaults to "agent-review". */
    reviewLabel?: string;
}

/**
 * Infer the role for a job:
 * - pull requests and their comments -> code_reviewer
 * - the configured review label on an issue -> issue_triage
 * - otherwise -> issue_solver
 */
export function inferRole(input: RoleInferenceInput): AgentRole {
    if (input.targetType === 'pull_request') return 'code_reviewer';
    const reviewLabel = input.reviewLabel ?? 'agent-review';
    if (input.label && input.label === reviewLabel) return 'issue_triage';
    return 'issue_solver';
}
