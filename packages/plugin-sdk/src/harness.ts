import type { PluginContext } from './context';
import type { PluginManifest } from './manifest';

/** What the harness knows about the run it is shaping. */
export interface HarnessInput {
    jobId: string;
    /** The code repository the job works in. */
    repositoryFullName: string;
    /** Platform that hosts that code (`github`, `gitlab`...). */
    codePlugin?: string | null;
    /** Where the request came from: the platform and scope (a Jira project, a GitLab project...). */
    sourcePlugin?: string | null;
    sourceScope?: string | null;
    targetType?: 'issue' | 'pull_request' | null;
    role?: string | null;
    provider?: string | null;
    model?: string | null;
    /** What the operator wrote for this project: how it works, where code goes (also part of the task prompt). */
    projectInstructions?: string | null;
    /** The other repositories the job may use, with their access. */
    repositories?: ReadonlyArray<{ repository: string; access: 'read' | 'write' }>;
}

/** The tool vocabularies the platform's own agent can speak: its own, or the names another agent's models know. */
export const TOOL_STYLES = ['native', 'claude', 'opencode', 'vscode'] as const;
export type ToolStyle = (typeof TOOL_STYLES)[number];

/**
 * The tools of the platform's own agent, by the platform's own names: files (`list_files`, `read_file`, `search`,
 * `find_files`, `write_file`, `replace_in_file`, `delete_file`, `move_file`), the shell (`run_command`), the work so far
 * (`git_status`, `git_diff`) and a plan (`todo_write`).
 */
export const NATIVE_TOOLS = ['list_files', 'read_file', 'search', 'find_files', 'write_file', 'replace_in_file', 'delete_file', 'move_file', 'run_command', 'git_status', 'git_diff', 'todo_write'] as const;

/** How a harness wants the tools of the run: the names the model sees and, optionally, which of them it gets. */
export interface HarnessProfile {
    /** Names and argument spellings of another agent (default `native`). Every call still runs through the platform's own confined tools. */
    toolStyle?: ToolStyle;
    /** Only these tools, by the platform's own names (default: all). A read-only run never gets file-changing tools, whatever is listed. */
    tools?: readonly string[];
    /** How much of the agent's reasoning to record in the session; overrides the provider's own setting for this run. */
    reflection?: 'auto' | 'brief' | 'full' | 'off';
}

/**
 * The instructions an agent runs under: the system prompt for one job. A harness plugin is plain data plus a
 * function, so operators can edit the built-in one in the dashboard and install their own from the plugin folder.
 * It only applies to the platform's own agent runtime (9router / OpenAI-compatible), where the prompt is ours to set.
 */
export interface AgentHarnessPlugin {
    readonly manifest: PluginManifest;
    /** The full system prompt sent to the model for this job. Keep it under 20 000 characters. */
    systemPrompt(ctx: PluginContext, input: HarnessInput): Promise<string> | string;
    /** Which tools the run gets and how they are named. Absent: the platform's own tools under their own names. */
    profile?(ctx: PluginContext, input: HarnessInput): Promise<HarnessProfile> | HarnessProfile;
}
