import type { PluginContext } from './context';
import type { PluginManifest } from './manifest';

/** A tool an extension gives agents. `inputSchema` is a JSON Schema object (the MCP shape). */
export interface ExtensionTool {
    /** lower_snake_case; the agent sees it as `<plugin id>__<name>`. */
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
    /** Changes nothing anywhere: lets read-only roles (reviews, tests) use it. Default false. */
    readOnly?: boolean;
}

/** What a tool call is about, so the extension can scope its answer. Never includes credentials. */
export interface ExtensionJobInfo {
    jobId: string;
    role: string;
    /** `<platform>:<project>`. */
    project: string;
    repository: string;
}

export interface ExtensionToolResult {
    /** Text the agent reads. Capped by the platform. */
    content: string;
    isError?: boolean;
}

/** A page the extension adds to the dashboard. It is rendered in a sandboxed frame: no access to the dashboard itself. */
export interface ExtensionPanel {
    id: string;
    title: string;
    /** A lucide icon name (`chart-bar`, `bug`...); unknown names get a default. */
    icon?: string;
    /** `nav`: its own entry in the sidebar. `job`: a tab on every job page (receives `jobId`). */
    placement: 'nav' | 'job';
}

export interface ExtensionPanelRequest {
    path: string;
    query: Readonly<Record<string, string>>;
    /** The person looking, never a token. */
    viewer: { name: string; role: string };
    jobId?: string;
}

/** Something that happened, for extensions with the `events` permission. */
export type ExtensionEvent =
    | { type: 'job.queued' | 'job.running' | 'job.succeeded' | 'job.failed' | 'job.cancelled'; at: string; jobId: string; project: string; repository: string; role: string; summary?: string | null }
    | { type: 'feature.used'; at: string; jobId: string; project: string; feature: string; detail?: string }
    | { type: 'capability.decided'; at: string; jobId: string; project: string; kind: string; approved: boolean; by: string };

/**
 * Adds things to the platform: tools for agents, pages in the dashboard, listeners for what happens, text for prompts.
 * Each is a permission an administrator grants separately, and every call is bounded (time, size) and counted.
 * Extensions run inside the controller with its privileges: install only code you trust.
 */
export interface ExtensionPlugin {
    readonly manifest: PluginManifest;
    check(ctx: PluginContext): Promise<{ ready: boolean; detail?: string }>;
    /** `tools` permission. */
    tools?(ctx: PluginContext): Promise<ExtensionTool[]> | ExtensionTool[];
    callTool?(ctx: PluginContext, call: { tool: string; args: Record<string, unknown>; job: ExtensionJobInfo }): Promise<ExtensionToolResult>;
    /** `ui` permission: the panels, and their HTML. */
    panels?: readonly ExtensionPanel[];
    renderPanel?(ctx: PluginContext, panelId: string, request: ExtensionPanelRequest): Promise<{ html: string }>;
    /** `events` permission. Must not throw for ordinary problems; it is cut off after a few seconds. */
    onEvent?(ctx: PluginContext, event: ExtensionEvent): Promise<void>;
    /** `prompt` permission: text added to the agent's instructions for this job (short; it is capped and labelled as coming from the extension). */
    promptContext?(ctx: PluginContext, job: ExtensionJobInfo): Promise<string | null>;
}
