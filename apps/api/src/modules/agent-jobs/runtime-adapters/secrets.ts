/** Credential rotation contract. Requests name keys, never secret values, so events and logs stay safe. */

export interface RotationRequest {
    /** Logical credential names to rotate, for example `git-token` or `model-api-key`. */
    keys: readonly string[];
    scope?: string;
}

export interface RotationResult {
    rotated: string[];
    /** Epoch milliseconds. */
    at: number;
}

export function assertRotationRequest(request: RotationRequest): void {
    if (!request || typeof request !== 'object') throw new TypeError('rotation request must be an object');
    if (!Array.isArray(request.keys) || request.keys.length === 0) {
        throw new TypeError('rotation request needs at least one key');
    }
    for (const key of request.keys) {
        if (typeof key !== 'string' || key.trim() === '') throw new TypeError('rotation keys must be non-empty strings');
    }
    if (request.scope !== undefined && typeof request.scope !== 'string') throw new TypeError('rotation scope must be a string');
}
