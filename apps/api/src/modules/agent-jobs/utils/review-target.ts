import { z } from 'zod';

/**
 * What a review (or a test run) is about. A pull request or a ticket is what the platform always reviewed; a release, a range
 * of commits or a list of commits are new. The target is stored on the job so the worker can fetch the right code and diff.
 *
 *   ticket         one ticket: is it clear, complete, testable? (no code to read, but the repository is there for context)
 *   pull_request   one pull request (the existing behaviour)
 *   release        a tag, compared with the previous one (or an explicit base)
 *   range          everything between two refs (`base..head`)
 *   commits        an explicit list of commits (a cherry-pick list, a hotfix set)
 *   url            any pull request, issue, commit, release or compare link: resolved to one of the kinds above before the job exists
 *   repository     a repository as it is (or some of its paths) at a ref
 *   diff           a patch that is in no code host: its text is stored on the job
 *   text           a document (a design, an ADR, a runbook): its text is stored on the job
 *   task           nothing to read: the instruction is the work
 */
export const REVIEW_TARGET_TYPES = ['ticket', 'pull_request', 'release', 'range', 'commits', 'url', 'repository', 'diff', 'text', 'task'] as const;
export type ReviewTargetType = (typeof REVIEW_TARGET_TYPES)[number];

/** Largest stored patch and document, in characters (the same bounds as the API contract). */
export const MAX_PATCH_CHARS = 200_000;
export const MAX_TEXT_CHARS = 60_000;

/** A git ref or sha as it may appear on a command line: never starts with `-`, never has spaces or shell characters. */
const REF = /^(?!-)[A-Za-z0-9][A-Za-z0-9._/@~^+-]{0,199}$/;
const SHA = /^[0-9a-f]{7,64}$/i;
const ref = z.string().trim().regex(REF, 'not a valid git ref').refine((value) => !value.includes('..'), 'a ref cannot contain ".."');

const url = z.object({ type: z.literal('url'), url: z.string().trim().url().max(1000) });
const repository = z.object({ type: z.literal('repository'), ref: ref.optional(), paths: z.array(z.string().trim().min(1).max(300)).max(30).default([]) });
const diff = z.object({ type: z.literal('diff'), title: z.string().trim().max(200).default(''), patch: z.string().min(1).max(MAX_PATCH_CHARS) });
const text = z.object({ type: z.literal('text'), title: z.string().trim().max(200).default(''), body: z.string().min(1).max(MAX_TEXT_CHARS) });
const task = z.object({ type: z.literal('task') });
const ticket = z.object({ type: z.literal('ticket'), number: z.coerce.number().int().positive() });
const pullRequest = z.object({ type: z.literal('pull_request'), number: z.coerce.number().int().positive() });
const release = z.object({ type: z.literal('release'), tag: ref, previousTag: ref.optional() });
const range = z.object({ type: z.literal('range'), base: ref, head: ref });
const commits = z.object({ type: z.literal('commits'), shas: z.array(z.string().trim().regex(SHA, 'not a commit sha')).min(1).max(100) });

export const reviewTargetSchema = z.discriminatedUnion('type', [url, repository, diff, text, task, ticket, pullRequest, release, range, commits]);
export type ReviewTarget = z.infer<typeof reviewTargetSchema>;
/** What a job can hold: a `url` target is always resolved into one of these first. */
export type ConcreteReviewTarget = Exclude<ReviewTarget, { type: 'url' }>;

export function parseReviewTarget(value: unknown): ReviewTarget | null {
    const parsed = reviewTargetSchema.safeParse(value);
    return parsed.success ? parsed.data : null;
}

const titled = (label: string, title: string) => (title.trim() ? `${label}: ${title.trim()}` : label);

/** One line, for titles and events. */
export function describeTarget(target: ReviewTarget): string {
    switch (target.type) {
        case 'ticket':
            return `ticket #${target.number}`;
        case 'pull_request':
            return `pull request #${target.number}`;
        case 'release':
            return target.previousTag ? `release ${target.tag} (since ${target.previousTag})` : `release ${target.tag}`;
        case 'range':
            return `${target.base}..${target.head}`;
        case 'commits':
            return `${target.shas.length} commit${target.shas.length === 1 ? '' : 's'} (${target.shas.slice(0, 3).map((sha) => sha.slice(0, 8)).join(', ')}${target.shas.length > 3 ? ', …' : ''})`;
        case 'url':
            return target.url.length > 80 ? `${target.url.slice(0, 79)}…` : target.url;
        case 'repository':
            return `repository${target.ref ? ` @ ${target.ref}` : ''}${target.paths.length ? ` (${target.paths.length} path${target.paths.length === 1 ? '' : 's'})` : ''}`;
        case 'diff':
            return titled('patch', target.title);
        case 'text':
            return titled('document', target.title);
        case 'task':
            return 'task';
    }
}

/** The job's `targetType` column: the old kinds stay as they are, the new ones are named after the thing reviewed. */
export function jobTargetType(target: ReviewTarget): 'issue' | 'pull_request' | 'release' | 'commits' | 'repository' | 'diff' | 'text' | 'task' {
    switch (target.type) {
        case 'ticket':
            return 'issue';
        case 'pull_request':
            return 'pull_request';
        case 'release':
            return 'release';
        case 'repository':
            return 'repository';
        case 'diff':
            return 'diff';
        case 'text':
            return 'text';
        case 'task':
        case 'url':
            return 'task';
        default:
            return 'commits';
    }
}

/** Which ref the checkout should be taken at: the newest commit of what is reviewed. `null` = the default branch. */
export function checkoutRef(target: ReviewTarget): string | null {
    switch (target.type) {
        case 'release':
            return target.tag;
        case 'range':
            return target.head;
        case 'commits':
            return target.shas[target.shas.length - 1];
        case 'repository':
            return target.ref ?? null;
        default:
            return null;
    }
}

/** The ticket or pull request number a target stands for; 0 when it is not attached to one item. */
export function targetNumber(target: ReviewTarget): number {
    return target.type === 'ticket' || target.type === 'pull_request' ? target.number : 0;
}

/** The sentence at the top of the prompt for a review of something that is not one ticket or pull request. */
export function targetInstruction(target: ReviewTarget): string {
    switch (target.type) {
        case 'release':
            return `Review release ${target.tag}${target.previousTag ? ` against ${target.previousTag}` : ' against the previous release'}: what changed for users, what could break, what a release manager must check before or after shipping it.`;
        case 'range':
            return `Review everything between ${target.base} and ${target.head}.`;
        case 'commits':
            return `Review these commits, one by one and as a set: ${target.shas.join(', ')}. Say whether they belong together and whether any is risky on its own.`;
        case 'ticket':
            return `Review ticket #${target.number}: is the request clear, complete and testable? What is missing, ambiguous or contradictory, and what should be asked before work starts?`;
        case 'pull_request':
            return `Review pull request #${target.number}.`;
        case 'url':
            return `Look at ${target.url}.`;
        case 'repository':
            return `Look at the repository${target.ref ? ` at ${target.ref}` : ''}${target.paths.length ? `, concentrating on ${target.paths.join(', ')}` : ' as a whole'}.`;
        case 'diff':
            return `Review the patch${target.title.trim() ? ` “${target.title.trim()}”` : ''} given below. It is not in any code host; the checkout is the repository it is meant for.`;
        case 'text':
            return `Review the document${target.title.trim() ? ` “${target.title.trim()}”` : ''} given below: is it correct, complete, consistent with the code and with itself?`;
        case 'task':
            return 'Do what the instruction below asks. There is no change or ticket to look at: the repository checkout is your context.';
    }
}

export const REVIEW_MODES = ['review', 'test', 'investigate'] as const;
export type ReviewMode = (typeof REVIEW_MODES)[number];

/** What was asked besides the target itself: kept in the job's `target` column next to it. */
export interface ReviewRequestOptions {
    mode: ReviewMode;
    /** The person's own words: also stored as the job's trigger request. */
    instruction: string | null;
    environment: string | null;
    focus: string | null;
    /** The ticket or pull request the result is also posted on. */
    reportTo: number | null;
}

export const jobTargetColumn = (target: ReviewTarget, options: ReviewRequestOptions): Record<string, unknown> => ({ ...target, request: options });

export function reviewRequestOf(column: unknown): ReviewRequestOptions {
    const raw = (column as { request?: Partial<ReviewRequestOptions> & { test?: boolean } } | null)?.request ?? {};
    // Older jobs stored `test: true` instead of a mode.
    const mode: ReviewMode = (REVIEW_MODES as readonly string[]).includes(raw.mode as string) ? (raw.mode as ReviewMode) : raw.test === true ? 'test' : 'review';
    return {
        mode,
        instruction: typeof raw.instruction === 'string' && raw.instruction ? raw.instruction : null,
        environment: typeof raw.environment === 'string' && raw.environment ? raw.environment : null,
        focus: typeof raw.focus === 'string' && raw.focus ? raw.focus : null,
        reportTo: typeof raw.reportTo === 'number' && raw.reportTo > 0 ? raw.reportTo : null,
    };
}

/** What the job's stored `target` holds besides the request: the patch or the document of a `diff` / `text` target. */
export function storedBody(column: unknown): { patch: string | null; body: string | null; title: string } {
    const raw = (column ?? {}) as { type?: string; patch?: unknown; body?: unknown; title?: unknown };
    return {
        patch: raw.type === 'diff' && typeof raw.patch === 'string' ? raw.patch.slice(0, MAX_PATCH_CHARS) : null,
        body: raw.type === 'text' && typeof raw.body === 'string' ? raw.body.slice(0, MAX_TEXT_CHARS) : null,
        title: typeof raw.title === 'string' ? raw.title : '',
    };
}

/** The job's trigger request: what the person said, then what to look at first. Null when they said nothing. */
export function requestText(instruction: string | null | undefined, focus: string | null | undefined): string | null {
    const said = instruction?.trim() ?? '';
    const first = focus?.trim() ?? '';
    if (said && first) return `${said}\n\nLook at this first: ${first}`;
    return said || first || null;
}

/** The title of the job: what is done, to what. A task with no target is titled by its own words. */
export function jobTitle(mode: ReviewMode, target: ReviewTarget, instruction: string | null | undefined): string {
    const verb = mode === 'test' ? 'Test' : mode === 'investigate' ? 'Investigate' : 'Review';
    const said = (instruction ?? '').replace(/\s+/g, ' ').trim();
    if (target.type === 'task') return said ? `${verb}: ${said.length > 80 ? `${said.slice(0, 79)}…` : said}` : verb;
    return `${verb} ${describeTarget(target)}`;
}
