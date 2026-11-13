/** What a review, test or investigation looks at, as the form collects it and as the lists describe it. Pure helpers, no UI. */

export type ReviewTarget =
    | { type: 'url'; url: string }
    | { type: 'repository'; ref?: string | undefined; paths: string[] }
    | { type: 'diff'; title: string; patch: string }
    | { type: 'text'; title: string; body: string }
    | { type: 'task' }
    | { type: 'ticket'; number: number }
    | { type: 'pull_request'; number: number }
    | { type: 'release'; tag: string; previousTag?: string | undefined }
    | { type: 'range'; base: string; head: string }
    | { type: 'commits'; shas: string[] };

export type TargetKind = ReviewTarget['type'];

export type ReviewMode = 'review' | 'test' | 'investigate';

export const MODES: Array<{ value: ReviewMode; label: string; hint: string }> = [
    { value: 'review', label: 'Review', hint: 'Read the changes and report what was found. Nothing is changed.' },
    { value: 'test', label: 'Test an environment', hint: 'Try it on a running environment, in a browser and over HTTP, and report what works.' },
    { value: 'investigate', label: 'Investigate', hint: 'Look into a problem or answer a question, and report what was found.' },
];

export const TARGET_KINDS: Array<{ value: TargetKind; label: string }> = [
    { value: 'url', label: 'Link' },
    { value: 'pull_request', label: 'Pull request' },
    { value: 'ticket', label: 'Ticket' },
    { value: 'release', label: 'Release' },
    { value: 'range', label: 'Range' },
    { value: 'commits', label: 'Commits' },
    { value: 'repository', label: 'Repository' },
    { value: 'diff', label: 'Pasted patch' },
    { value: 'text', label: 'Document' },
    { value: 'task', label: 'Just a task' },
];

export interface TargetFields {
    number: string;
    tag: string;
    previousTag: string;
    base: string;
    head: string;
    commits: string;
    url: string;
    ref: string;
    paths: string;
    patch: string;
    title: string;
    body: string;
}

export const NO_FIELDS: TargetFields = { number: '', tag: '', previousTag: '', base: '', head: '', commits: '', url: '', ref: '', paths: '', patch: '', title: '', body: '' };

/** Commit ids typed or pasted separated by spaces, commas or new lines; duplicates dropped, order kept. */
export function parseShas(text: string): string[] {
    const seen = new Set<string>();
    for (const part of text.split(/[\s,;]+/)) {
        const sha = part.trim();
        if (sha) seen.add(sha);
    }
    return [...seen];
}

/** Paths typed one per line or separated by commas; duplicates dropped. */
export function parsePaths(text: string): string[] {
    const seen = new Set<string>();
    for (const part of text.split(/[\n,]+/)) {
        const path = part.trim();
        if (path) seen.add(path);
    }
    return [...seen];
}

const SHA = /^[0-9a-f]{7,64}$/i;
const REF = /^(?!-)[A-Za-z0-9][A-Za-z0-9._/@~^+-]{0,199}$/;

export function isGitRef(value: string): boolean {
    return REF.test(value) && !value.includes('..');
}

/** `owner/name` or `<platform>:owner/name`; GitLab-style groups (`group/sub/name`) are fine. */
const REPOSITORY = /^(?:[A-Za-z0-9_-]+:)?[\w.-]+\/[\w.-]+(?:\/[\w.-]+)*$/;

export function parseRepository(text: string): { repository: string } | { error: string } {
    const value = text.trim().replace(/^https?:\/\/[^/]+\//i, '').replace(/\.git$/i, '').replace(/\/+$/, '');
    if (!value) return { error: 'Enter the repository as owner/name.' };
    if (value.length < 3 || value.length > 300 || !REPOSITORY.test(value)) return { error: `"${text.trim()}" is not a repository. Use owner/name.` };
    return { repository: value };
}

/** The target the form describes, or what is missing. */
export function buildTarget(kind: TargetKind, fields: TargetFields): { target: ReviewTarget } | { error: string } {
    switch (kind) {
        case 'url': {
            const value = fields.url.trim();
            let parsed: URL | null = null;
            try {
                parsed = new URL(value);
            } catch {
                parsed = null;
            }
            if (!parsed || (parsed.protocol !== 'https:' && parsed.protocol !== 'http:')) return { error: 'Paste the full link, starting with https://.' };
            if (value.length > 1000) return { error: 'That link is too long.' };
            return { target: { type: 'url', url: value } };
        }
        case 'ticket':
        case 'pull_request': {
            const value = Number(fields.number.trim().replace(/^#/, ''));
            if (!Number.isInteger(value) || value <= 0) return { error: 'Enter the number.' };
            return { target: { type: kind, number: value } };
        }
        case 'release': {
            const tag = fields.tag.trim();
            if (!tag) return { error: 'Enter the release tag.' };
            if (!isGitRef(tag)) return { error: `"${tag}" is not a valid tag.` };
            const previousTag = fields.previousTag.trim();
            if (previousTag && !isGitRef(previousTag)) return { error: `"${previousTag}" is not a valid tag.` };
            return { target: previousTag ? { type: 'release', tag, previousTag } : { type: 'release', tag } };
        }
        case 'range': {
            const base = fields.base.trim();
            const head = fields.head.trim();
            if (!base || !head) return { error: 'Enter both the base and the head.' };
            if (!isGitRef(base) || !isGitRef(head)) return { error: 'The base and the head must be branches, tags or commits.' };
            return { target: { type: 'range', base, head } };
        }
        case 'commits': {
            const shas = parseShas(fields.commits);
            if (!shas.length) return { error: 'Enter at least one commit.' };
            const bad = shas.find((sha) => !SHA.test(sha));
            if (bad) return { error: `"${bad}" is not a commit id (7 to 64 hexadecimal characters).` };
            if (shas.length > 100) return { error: 'At most 100 commits.' };
            return { target: { type: 'commits', shas } };
        }
        case 'repository': {
            const ref = fields.ref.trim();
            if (ref && !isGitRef(ref)) return { error: `"${ref}" is not a valid branch, tag or commit.` };
            const paths = parsePaths(fields.paths);
            if (paths.length > 30) return { error: 'At most 30 paths.' };
            if (paths.some((path) => path.length > 300)) return { error: 'A path is too long.' };
            return { target: ref ? { type: 'repository', ref, paths } : { type: 'repository', paths } };
        }
        case 'diff': {
            if (!fields.patch.trim()) return { error: 'Paste the patch.' };
            if (fields.patch.length > 200_000) return { error: 'The patch is too long (200 000 characters at most).' };
            return { target: { type: 'diff', title: fields.title.trim().slice(0, 200), patch: fields.patch } };
        }
        case 'text': {
            if (!fields.body.trim()) return { error: 'Paste the document.' };
            if (fields.body.length > 60_000) return { error: 'The document is too long (60 000 characters at most).' };
            return { target: { type: 'text', title: fields.title.trim().slice(0, 200), body: fields.body } };
        }
        case 'task':
            return { target: { type: 'task' } };
    }
}

export interface ReviewRequest {
    platform?: string;
    scope?: string;
    repository?: string;
    target: ReviewTarget;
    mode: ReviewMode;
    instruction?: string;
    environment?: string;
    focus?: string;
    reportTo?: number;
}

export interface ReviewForm {
    mode: ReviewMode;
    kind: TargetKind;
    fields: TargetFields;
    /** The project picked from the list, if any; it wins over a typed repository. */
    place?: { platform: string; id: string } | undefined;
    repository: string;
    instruction: string;
    environment: string;
    focus: string;
    reportTo: string;
}

/** The request the form describes, or what is missing. */
export function buildReviewRequest(form: ReviewForm): { request: ReviewRequest } | { error: string } {
    const instruction = form.instruction.trim();
    const built = buildTarget(form.kind, form.fields);
    if ('error' in built) return built;
    if (form.kind === 'task' && !instruction) return { error: 'Say what you want done in the box “In your own words”.' };
    if (form.mode === 'investigate' && form.kind === 'task' && !instruction) return { error: 'Say what to look into.' };

    const request: ReviewRequest = { target: built.target, mode: form.mode };
    if (form.place) {
        request.platform = form.place.platform;
        request.scope = form.place.id;
    } else {
        const repository = parseRepository(form.repository);
        if ('error' in repository) return { error: form.repository.trim() ? repository.error : 'Choose a project, or type a repository as owner/name.' };
        request.repository = repository.repository;
    }
    if (instruction) request.instruction = instruction.slice(0, 4000);
    if (form.mode === 'test' && form.environment) request.environment = form.environment;
    if (form.focus.trim()) request.focus = form.focus.trim().slice(0, 1500);
    const report = form.reportTo.trim();
    if (report) {
        const value = Number(report.replace(/^#/, ''));
        if (!Number.isInteger(value) || value <= 0) return { error: 'The number to post on must be a positive whole number.' };
        request.reportTo = value;
    }
    return { request };
}

/** One line: "Release v1.4.0 since v1.3.2", "3 commits". */
export function summariseTarget(target: ReviewTarget | null | undefined, fallbackType = ''): string {
    if (!target) return fallbackType ? fallbackType.replace(/_/g, ' ') : 'Unknown target';
    switch (target.type) {
        case 'url': return `Link ${target.url}`;
        case 'repository': return `Repository${target.ref ? ` at ${target.ref}` : ''}${target.paths.length ? ` · ${target.paths.length} path${target.paths.length === 1 ? '' : 's'}` : ''}`;
        case 'diff': return target.title ? `Patch: ${target.title}` : 'Pasted patch';
        case 'text': return target.title ? `Document: ${target.title}` : 'Pasted document';
        case 'task': return 'A task';
        case 'ticket': return `Ticket #${target.number}`;
        case 'pull_request': return `Pull request #${target.number}`;
        case 'release': return target.previousTag ? `Release ${target.tag} since ${target.previousTag}` : `Release ${target.tag}`;
        case 'range': return `Changes from ${target.base} to ${target.head}`;
        case 'commits': return target.shas.length === 1 ? `Commit ${(target.shas[0] ?? '').slice(0, 8)}` : `${target.shas.length} commits`;
    }
}
