import type { PluginContext } from './context';
import type { PluginManifest } from './manifest';

export const NOTICE_TYPES = ['job.queued', 'job.running', 'job.succeeded', 'job.failed', 'job.cancelled', 'job.refused'] as const;
export type NoticeType = (typeof NOTICE_TYPES)[number];

/** Something that happened on the platform that a person may want to hear about elsewhere (chat, e-mail, a pager...). */
export interface PlatformNotice {
    type: NoticeType;
    /** ISO time. */
    at: string;
    /** Short human sentence, ready to post as-is. */
    title: string;
    /** Platform plugin the work came from (`github`, `jira`...). */
    source?: string;
    /** The repository or project the work belongs to, on `source`. */
    repository: string;
    /** Issue or pull request number the work is about. */
    number: number;
    /** Job id; absent for refusals (nothing was queued). */
    jobId?: string;
    role?: string;
    provider?: string | null;
    model?: string | null;
    /** Dashboard page for the job. */
    url?: string | null;
    pullRequestUrl?: string | null;
    /** Outcome text for finished jobs (already sanitised, possibly long). */
    summary?: string | null;
    failure?: string | null;
    /** Why a request was refused. */
    reason?: string | null;
}

export interface NotifierCheck {
    ready: boolean;
    detail?: string;
}

/**
 * Tells somebody about platform events. The core calls `notify` for every notice on every enabled notifier, in the
 * background: it must not throw for "normal" delivery problems it can log, and it is cut off after a few seconds.
 * Which notices a notifier forwards is up to the notifier (usually a setting in its manifest).
 */
export interface NotifierPlugin {
    readonly manifest: PluginManifest;
    /** Verify the settings (cheap; may send a test message when the host supports it). Must not throw. */
    check(ctx: PluginContext): Promise<NotifierCheck>;
    notify(ctx: PluginContext, notice: PlatformNotice): Promise<void>;
}
