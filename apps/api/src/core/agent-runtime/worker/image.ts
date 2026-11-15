import { missingImageMessage } from './missing-image';
import type { ImageInspection, WorkerRuntime } from './worker-runtime.interface';

/** Labels an image can carry to say which source revision it was built from. */
export const SOURCE_SHA_LABELS = ['agent-platform.source.sha', 'org.opencontainers.image.revision'] as const;

/** Read a full or abbreviated git sha out of image labels; anything else (a branch, a version) is not a sha. */
export function imageSourceSha(labels: Record<string, string> | null | undefined): string | null {
    for (const label of SOURCE_SHA_LABELS) {
        const value = labels?.[label]?.trim();
        if (value && /^[0-9a-f]{7,40}$/i.test(value)) return value.toLowerCase();
    }
    return null;
}

/** The revision this API process was built from, when the build injected one. Never guessed. */
export function apiBuildSha(env: NodeJS.ProcessEnv = process.env): string | null {
    for (const name of ['AGENT_BUILD_SHA', 'GIT_SHA', 'SOURCE_COMMIT', 'BUILD_SHA', 'GITHUB_SHA']) {
        const value = env[name]?.trim();
        if (value && /^[0-9a-f]{7,40}$/i.test(value)) return value.toLowerCase();
    }
    return null;
}

export type ImageStaleness = 'match' | 'mismatch' | 'unknown';

/** Build systems truncate shas differently, so a prefix of the other sha is the same build. */
export function stalenessOf(imageSha: string | null | undefined, buildSha: string | null | undefined): ImageStaleness {
    if (!imageSha || !buildSha) return 'unknown';
    return imageSha === buildSha || imageSha.startsWith(buildSha) || buildSha.startsWith(imageSha) ? 'match' : 'mismatch';
}

export type ImagePreflight = { ok: true; inspection: ImageInspection | null } | { ok: false; image: string; message: string };

/**
 * Is the image on this engine? Called before a job may create a container, so an unbuilt image fails with the build hint
 * instead of a bare Docker error (and never starts anything). A probe that itself fails is not a verdict: the create call
 * still reports a missing image.
 */
export async function preflightImage(runtime: WorkerRuntime, image: string): Promise<ImagePreflight> {
    const probe = runtime.inspectImage;
    if (typeof probe !== 'function') return { ok: true, inspection: null };
    const inspection = await probe.call(runtime, image).catch(() => null);
    if (!inspection || inspection.exists) return { ok: true, inspection };
    return { ok: false, image, message: missingImageMessage(image) };
}

/** An image inspect answers 404 for an image this engine does not have. */
export function isMissingImageLookup(error: unknown): boolean {
    return (error as { statusCode?: number } | null)?.statusCode === 404;
}
