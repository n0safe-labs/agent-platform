/**
 * Typed tool catalog. Registering a tool validates its metadata; calling a
 * tool validates the role and the argument object against the tool's small
 * JSON-schema-like input description. Everything is in-memory and immutable
 * after registration.
 */

import { AGENT_ROLES, type AgentRole } from '@/modules/agent-jobs/utils/roles';
import type { ApprovalDecision, JsonSchemaLike, ToolAccess, ToolDefinition } from './types';

export type ToolValidationCode = 'unknown-tool' | 'role-not-allowed' | 'invalid-args';

export type ToolValidation =
    | { ok: true; tool: ToolDefinition }
    | { ok: false; code: ToolValidationCode; reason: string };

const ACCESS_VALUES: readonly ToolAccess[] = ['read', 'write', 'shell', 'network'];
const APPROVAL_VALUES: readonly ApprovalDecision[] = ['allow', 'deny', 'needs-approval'];
const ID_PATTERN = /^[a-z][a-z0-9_.-]{1,63}$/;
const MAX_VALIDATION_DEPTH = 16;

export class ToolCatalog {
    private readonly tools = new Map<string, ToolDefinition>();

    constructor(definitions: readonly ToolDefinition[] = []) {
        for (const definition of definitions) this.register(definition);
    }

    register(definition: ToolDefinition): void {
        validateDefinition(definition);
        if (this.tools.has(definition.id)) throw new Error(`tool already registered: ${definition.id}`);
        this.tools.set(definition.id, freezeDefinition(definition));
    }

    get(id: string): ToolDefinition | undefined {
        return this.tools.get(id);
    }

    /** Deterministic registration view, sorted by tool id. */
    list(): ToolDefinition[] {
        return [...this.tools.values()].sort((left, right) => left.id.localeCompare(right.id));
    }

    validateCall(toolId: string, role: AgentRole, args: unknown): ToolValidation {
        const tool = this.tools.get(toolId);
        if (!tool) return { ok: false, code: 'unknown-tool', reason: `unknown tool: ${toolId}` };

        if (!tool.roles.includes(role)) {
            return { ok: false, code: 'role-not-allowed', reason: `role ${role} may not call ${toolId}` };
        }

        const error = validateValue(tool.input, args, 'args', 0);
        if (error) return { ok: false, code: 'invalid-args', reason: error };

        return { ok: true, tool };
    }
}

function validateDefinition(definition: ToolDefinition): void {
    if (typeof definition !== 'object' || definition === null) throw new TypeError('tool definition must be an object');
    if (typeof definition.id !== 'string' || !ID_PATTERN.test(definition.id)) {
        throw new Error(`invalid tool id: ${String(definition.id)}`);
    }
    if (typeof definition.name !== 'string' || definition.name.trim().length === 0) {
        throw new Error(`tool ${definition.id} needs a name`);
    }
    if (typeof definition.description !== 'string' || definition.description.trim().length === 0) {
        throw new Error(`tool ${definition.id} needs a description`);
    }
    if (!ACCESS_VALUES.includes(definition.access)) {
        throw new Error(`tool ${definition.id} has an invalid access mode: ${String(definition.access)}`);
    }
    if (!APPROVAL_VALUES.includes(definition.defaultApproval)) {
        throw new Error(`tool ${definition.id} has an invalid default approval: ${String(definition.defaultApproval)}`);
    }
    if (typeof definition.deterministic !== 'boolean') {
        throw new Error(`tool ${definition.id} deterministic must be a boolean`);
    }
    assertPositiveInteger(definition.timeoutMs, `tool ${definition.id} timeoutMs`);
    assertPositiveInteger(definition.maxOutputBytes, `tool ${definition.id} maxOutputBytes`);

    if (!Array.isArray(definition.roles) || definition.roles.length === 0) {
        throw new Error(`tool ${definition.id} must allow at least one role`);
    }
    for (const role of definition.roles) {
        if (!AGENT_ROLES.includes(role)) throw new Error(`tool ${definition.id} has an unknown role: ${String(role)}`);
    }

    if (!isPlainObject(definition.input)) throw new Error(`tool ${definition.id} input must be an object schema`);
    if (definition.input.type !== 'object') throw new Error(`tool ${definition.id} input must describe an object`);
}

function freezeDefinition(definition: ToolDefinition): ToolDefinition {
    const input = structuredClone(definition.input);
    freezeSchema(input);
    return Object.freeze({
        ...definition,
        roles: Object.freeze([...definition.roles]),
        input,
    });
}

function freezeSchema(schema: JsonSchemaLike): JsonSchemaLike {
    if (schema.properties) {
        for (const child of Object.values(schema.properties)) freezeSchema(child);
        Object.freeze(schema.properties);
    }
    if (schema.items) freezeSchema(schema.items);
    if (schema.required) Object.freeze(schema.required);
    if (schema.enum) Object.freeze(schema.enum);
    return Object.freeze(schema);
}

function validateValue(schema: JsonSchemaLike, value: unknown, path: string, depth: number): string | null {
    if (depth > MAX_VALIDATION_DEPTH) return `${path}: nested too deeply`;

    if (schema.enum && !schema.enum.some((candidate) => Object.is(candidate, value))) {
        return `${path}: must be one of ${schema.enum.map((entry) => JSON.stringify(entry)).join(', ')}`;
    }

    switch (schema.type) {
        case undefined:
            return null;
        case 'object':
            return validateObject(schema, value, path, depth);
        case 'array':
            if (!Array.isArray(value)) return `${path}: expected array`;
            if (schema.items) {
                for (let index = 0; index < value.length; index += 1) {
                    const error = validateValue(schema.items, value[index], `${path}[${index}]`, depth + 1);
                    if (error) return error;
                }
            }
            return null;
        case 'string':
            return typeof value === 'string' ? null : `${path}: expected string`;
        case 'number':
            return typeof value === 'number' && Number.isFinite(value) ? null : `${path}: expected number`;
        case 'integer':
            return typeof value === 'number' && Number.isInteger(value) ? null : `${path}: expected integer`;
        case 'boolean':
            return typeof value === 'boolean' ? null : `${path}: expected boolean`;
        case 'null':
            return value === null ? null : `${path}: expected null`;
        default:
            return `${path}: unsupported schema type`;
    }
}

function validateObject(schema: JsonSchemaLike, value: unknown, path: string, depth: number): string | null {
    if (!isPlainObject(value)) return `${path}: expected object`;
    const record = value;

    for (const key of schema.required ?? []) {
        if (!(key in record) || record[key] === undefined) return `${path}.${key}: required`;
    }

    const properties = schema.properties ?? {};
    if (schema.additionalProperties === false) {
        for (const key of Object.keys(record)) {
            if (!(key in properties)) return `${path}.${key}: unexpected property`;
        }
    }

    for (const [key, childSchema] of Object.entries(properties)) {
        const child = record[key];
        if (child === undefined) continue;
        const error = validateValue(childSchema, child, `${path}.${key}`, depth + 1);
        if (error) return error;
    }

    return null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

function assertPositiveInteger(value: number, name: string): void {
    if (typeof value !== 'number' || !Number.isFinite(value) || !Number.isInteger(value) || value <= 0) {
        throw new Error(`${name} must be a positive integer`);
    }
}
