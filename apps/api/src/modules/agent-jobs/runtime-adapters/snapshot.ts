/** Snapshot metadata, checksum and tool state. A snapshot without a verifiable checksum is not restorable. */

import { createHash } from 'node:crypto';

export interface GitToolState {
    branch?: string;
    head?: string;
    dirty?: boolean;
}

export interface ShellToolState {
    cwd?: string;
    envNames?: readonly string[];
}

export interface McpToolState {
    servers?: readonly string[];
    tools?: readonly string[];
}

export interface ToolState {
    git?: GitToolState;
    shell?: ShellToolState;
    mcp?: McpToolState;
    [tool: string]: unknown;
}

export interface SnapshotMetadata {
    id: string;
    jobId: string;
    workerId: string;
    adapterId: string;
    image: string | null;
    /** Epoch milliseconds. */
    createdAt: number;
    files: number;
    bytes: number;
}

export interface Snapshot {
    metadata: SnapshotMetadata;
    /** SHA-256 over the canonical metadata and tool state, prefixed with `sha256:`. */
    checksum: string;
    toolState: ToolState;
}

export interface SnapshotInput {
    toolState?: ToolState;
    image?: string;
}

const stableValue = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(stableValue);
    if (value !== null && typeof value === 'object') {
        const source = value as Record<string, unknown>;
        const out: Record<string, unknown> = {};
        for (const key of Object.keys(source).sort()) {
            if (source[key] !== undefined) out[key] = stableValue(source[key]);
        }
        return out;
    }
    return value;
};

export const canonicalJson = (value: unknown): string => JSON.stringify(stableValue(value));

export function snapshotChecksum(metadata: SnapshotMetadata, toolState: ToolState): string {
    return `sha256:${createHash('sha256').update(canonicalJson({ metadata, toolState })).digest('hex')}`;
}

export function createSnapshot(input: { metadata: SnapshotMetadata; toolState?: ToolState }): Snapshot {
    if (!input || typeof input !== 'object' || !input.metadata) throw new TypeError('snapshot needs metadata');
    const { metadata } = input;
    if (typeof metadata.id !== 'string' || metadata.id.trim() === '') throw new TypeError('snapshot id is required');
    if (typeof metadata.jobId !== 'string' || metadata.jobId.trim() === '') throw new TypeError('snapshot job id is required');
    if (typeof metadata.workerId !== 'string' || metadata.workerId.trim() === '') throw new TypeError('snapshot worker id is required');
    if (typeof metadata.adapterId !== 'string' || metadata.adapterId.trim() === '') throw new TypeError('snapshot adapter id is required');
    if (!Number.isFinite(metadata.createdAt) || metadata.createdAt < 0) throw new RangeError('snapshot createdAt is invalid');
    if (!Number.isInteger(metadata.files) || metadata.files < 0) throw new RangeError('snapshot files must be a non-negative integer');
    if (!Number.isFinite(metadata.bytes) || metadata.bytes < 0) throw new RangeError('snapshot bytes must be non-negative');

    const toolState = input.toolState ?? {};
    return { metadata: { ...metadata }, checksum: snapshotChecksum(metadata, toolState), toolState };
}

/** Recomputes the checksum; false also covers a missing or malformed snapshot. */
export function verifySnapshot(snapshot: Snapshot): boolean {
    if (!snapshot || typeof snapshot !== 'object' || !snapshot.metadata) return false;
    try {
        return snapshotChecksum(snapshot.metadata, snapshot.toolState ?? {}) === snapshot.checksum;
    } catch {
        return false;
    }
}
