import { canaryBucket } from '@/modules/agent-jobs/orchestration/canary-router';

/**
 * Canary worker image, project-scoped (`worker.imageCanary`).
 *
 * The setting is one value: a tag and the share of jobs that get it, written `tag@percent` (for example `canary@20`).
 * Which jobs land in the canary lane comes from the job id, so a retry or a controller restart never moves a job between
 * images. The image is derived from the job's normal image (only the tag changes), so a project cannot point jobs at an
 * arbitrary image through this setting.
 */
export interface CanaryImageSetting {
    tag: string;
    percent: number;
}

export interface CanaryImageChoice {
    image: string;
    tag: string;
    percent: number;
    bucket: number;
}

const TAG = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;

/** `tag@percent`; anything else (empty, a full image ref, a percent outside 1..100) means "no canary". */
export function parseCanarySetting(raw: unknown): CanaryImageSetting | null {
    if (typeof raw !== 'string') return null;
    const [tagPart, percentPart, ...rest] = raw.split('@');
    if (rest.length || !percentPart) return null;
    const tag = tagPart.trim();
    if (!TAG.test(tag)) return null;
    if (!/^\d+$/.test(percentPart.trim())) return null;
    const percent = Number.parseInt(percentPart, 10);
    if (!Number.isInteger(percent) || percent < 1 || percent > 100) return null;
    return { tag, percent };
}

/** Replace the tag of an image ref, keeping a registry port intact (`host:5000/app` has no tag to replace). */
export function withTag(image: string, tag: string): string {
    const ref = image.trim();
    const lastColon = ref.lastIndexOf(':');
    const lastSlash = ref.lastIndexOf('/');
    return lastColon > lastSlash ? `${ref.slice(0, lastColon)}:${tag}` : `${ref}:${tag}`;
}

/** The canary image for this job, or null when the setting is off/malformed or the job is not in the canary bucket. */
export function selectCanaryImage(jobId: string, baseImage: string, raw: unknown): CanaryImageChoice | null {
    const setting = parseCanarySetting(raw);
    if (!setting || !jobId) return null;
    const bucket = canaryBucket(jobId);
    if (bucket >= setting.percent) return null;
    return { image: withTag(baseImage, setting.tag), tag: setting.tag, percent: setting.percent, bucket };
}
