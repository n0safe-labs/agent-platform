/**
 * Scoped secrets broker. Secrets are registered per name/project/tool and can
 * only be resolved by the exact tool they were issued to. The broker never
 * exposes values through its metadata listing or JSON serialization, and its
 * `redact` helper is meant to scrub audit records before they are stored.
 */

export interface SecretRegistration {
    name: string;
    projectId: string;
    tool: string;
    value: string;
    description?: string;
}

export interface SecretMetadata {
    name: string;
    projectId: string;
    tool: string;
    description?: string;
}

export type SecretResolution =
    | { ok: true; value: string }
    | { ok: false; reason: 'not-found' | 'forbidden' };

interface StoredSecret extends SecretMetadata {
    value: string;
}

const MIN_SECRET_LENGTH = 4;

export class SecretsBroker {
    private readonly secrets = new Map<string, StoredSecret>();

    register(registration: SecretRegistration): SecretMetadata {
        assertNonEmpty(registration.name, 'secret name');
        assertNonEmpty(registration.projectId, 'secret projectId');
        assertNonEmpty(registration.tool, 'secret tool');
        if (typeof registration.value !== 'string' || registration.value.length < MIN_SECRET_LENGTH) {
            throw new Error(`secret ${registration.name} value must be at least ${MIN_SECRET_LENGTH} characters`);
        }
        if (registration.description !== undefined && typeof registration.description !== 'string') {
            throw new Error(`secret ${registration.name} description must be a string`);
        }

        const key = keyOf(registration.name, registration.projectId, registration.tool);
        if (this.secrets.has(key)) {
            throw new Error(`secret already registered: ${registration.projectId}/${registration.name}/${registration.tool}`);
        }

        const stored: StoredSecret = {
            name: registration.name,
            projectId: registration.projectId,
            tool: registration.tool,
            description: registration.description,
            value: registration.value,
        };
        this.secrets.set(key, Object.freeze(stored));
        return metadataOf(stored);
    }

    /**
     * Resolve a secret only for the exact tool that owns it. A project/name
     * match with another tool is `forbidden`; everything else is `not-found`.
     */
    resolve(name: string, projectId: string, tool: string): SecretResolution {
        const exact = this.secrets.get(keyOf(name, projectId, tool));
        if (exact) return { ok: true, value: exact.value };

        for (const secret of this.secrets.values()) {
            if (secret.name === name && secret.projectId === projectId) return { ok: false, reason: 'forbidden' };
        }
        return { ok: false, reason: 'not-found' };
    }

    /** Metadata only; values are never returned here. */
    list(filter: { projectId?: string; tool?: string } = {}): SecretMetadata[] {
        return [...this.secrets.values()]
            .filter((secret) => filter.projectId === undefined || secret.projectId === filter.projectId)
            .filter((secret) => filter.tool === undefined || secret.tool === filter.tool)
            .map(metadataOf)
            .sort((left, right) => {
                const byProject = left.projectId.localeCompare(right.projectId);
                if (byProject !== 0) return byProject;
                const byName = left.name.localeCompare(right.name);
                return byName !== 0 ? byName : left.tool.localeCompare(right.tool);
            });
    }

    /** Replace every registered value inside `text`. Longest values first. */
    redact(text: string): string {
        const values = [...new Set([...this.secrets.values()].map((secret) => secret.value))].sort(
            (left, right) => right.length - left.length,
        );
        let output = text;
        for (const value of values) output = output.split(value).join('[redacted]');
        return output;
    }

    size(): number {
        return this.secrets.size;
    }

    /** Prevent accidental value leakage when a broker is serialized. */
    toJSON(): SecretMetadata[] {
        return this.list();
    }
}

function keyOf(name: string, projectId: string, tool: string): string {
    return `${projectId}\u0000${name}\u0000${tool}`;
}

function metadataOf(secret: StoredSecret): SecretMetadata {
    return {
        name: secret.name,
        projectId: secret.projectId,
        tool: secret.tool,
        description: secret.description,
    };
}

function assertNonEmpty(value: string, name: string): void {
    if (typeof value !== 'string' || value.trim().length === 0) throw new Error(`${name} must be a non-empty string`);
}
