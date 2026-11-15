/**
 * Shared types for the tool gateway. Kept dependency-free so the catalog,
 * policy, preview and gateway modules can agree on one vocabulary.
 */

import type { AgentRole } from '@/modules/agent-jobs/utils/roles';

export type ToolAccess = 'read' | 'write' | 'shell' | 'network';

export type ApprovalDecision = 'allow' | 'deny' | 'needs-approval';

/**
 * A deliberately small JSON-schema-like description. It is enough to validate
 * tool arguments without pulling in a schema library.
 */
export interface JsonSchemaLike {
    type?: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null';
    description?: string;
    properties?: Record<string, JsonSchemaLike>;
    required?: readonly string[];
    items?: JsonSchemaLike;
    enum?: readonly unknown[];
    additionalProperties?: boolean;
}

export interface ToolDefinition {
    /** Stable id used by calls, e.g. `repo.read_file`. */
    id: string;
    /** Human-readable name. */
    name: string;
    description: string;
    input: JsonSchemaLike;
    roles: readonly AgentRole[];
    access: ToolAccess;
    deterministic: boolean;
    timeoutMs: number;
    defaultApproval: ApprovalDecision;
    maxOutputBytes: number;
}
