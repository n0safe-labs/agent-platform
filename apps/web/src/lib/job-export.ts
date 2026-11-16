/**
 * Review export: the selected diff comments as Markdown, the one-paragraph review summary, and the shareable link.
 * Pure, so the exact text a reviewer pastes is tested.
 */
import type { DiffAnnotation } from './job-annotations';

export type ReviewJob = {
    id: string;
    title?: string | null;
    sourceRef?: string | null;
    repositoryFullName?: string | null;
    state?: string | null;
    role?: string | null;
    agentProvider?: string | null;
    agentModel?: string | null;
    pullRequestUrl?: string | null;
    branchName?: string | null;
};

export type ReviewFile = { path: string; additions?: number; deletions?: number };

const lineRange = (annotation: Pick<DiffAnnotation, 'startLine' | 'endLine'>): string =>
    annotation.startLine === annotation.endLine ? `line ${annotation.startLine}` : `lines ${annotation.startLine}–${annotation.endLine}`;

const quote = (text: string): string =>
    text
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n');

export const reviewTitle = (job: ReviewJob): string => job.title ?? job.sourceRef ?? `Job ${job.id.slice(0, 8)}`;

/** The link people paste in a review thread. */
export const shareJobLink = (origin: string, jobId: string): string => `${origin.replace(/\/$/, '')}/jobs/${jobId}`;

/**
 * The export a reviewer shares: what the job is, then every selected comment grouped by file, open ones first.
 * Resolved comments are marked, not dropped; the reader needs to know the discussion is closed.
 */
export function reviewMarkdown(job: ReviewJob, annotations: readonly DiffAnnotation[], files: readonly ReviewFile[] = [], origin = ''): string {
    const selected = [...annotations].sort((left, right) => Number(left.resolved) - Number(right.resolved) || left.file.localeCompare(right.file) || left.startLine - right.startLine);
    const byFile = new Map<string, DiffAnnotation[]>();
    for (const annotation of selected) {
        const list = byFile.get(annotation.file) ?? [];
        list.push(annotation);
        byFile.set(annotation.file, list);
    }
    const detail = [job.repositoryFullName, job.sourceRef, job.state, job.role, [job.agentProvider, job.agentModel].filter(Boolean).join(' · ')].filter(Boolean).join(' · ');
    const lines: string[] = [`# Review: ${reviewTitle(job)}`, '', detail, '', shareJobLink(origin, job.id), ''];

    if (job.pullRequestUrl) lines.push(`Pull/merge request: ${job.pullRequestUrl}`);
    if (job.branchName) lines.push(`Branch: \`${job.branchName}\``);
    if (job.pullRequestUrl || job.branchName) lines.push('');

    if (files.length) {
        lines.push('## Changed files', '');
        for (const file of files) {
            const counts = file.additions !== undefined || file.deletions !== undefined ? ` (+${file.additions ?? 0} −${file.deletions ?? 0})` : '';
            lines.push(`- \`${file.path}\`${counts}`);
        }
        lines.push('');
    }

    if (!selected.length) {
        lines.push('_No diff comments selected._', '');
        return lines.join('\n');
    }

    lines.push(`## Diff comments (${selected.length})`, '');
    let file = '';
    for (const annotation of selected) {
        if (annotation.file !== file) {
            if (file) lines.push('');
            file = annotation.file;
            lines.push(`### \`${file}\``, '');
        }
        lines.push(`- **${lineRange(annotation)}**${annotation.resolved ? ' _(resolved)_' : ''}`, '', quote(annotation.text), '');
    }
    return lines.join('\n').trimEnd() + '\n';
}

/** One or two sentences for a review comment box or a chat message. */
export function reviewSummary(job: ReviewJob, annotations: readonly DiffAnnotation[], origin = ''): string {
    const open = annotations.filter((annotation) => !annotation.resolved);
    const files = new Set(open.map((annotation) => annotation.file)).size;
    const head = `${reviewTitle(job)}${job.repositoryFullName ? ` (${job.repositoryFullName})` : ''}`;
    const comments = open.length ? `${open.length} open comment${open.length === 1 ? '' : 's'} across ${files} file${files === 1 ? '' : 's'}` : 'no open diff comments';
    const resolved = annotations.length - open.length;
    return `${head}: ${comments}${resolved ? `, ${resolved} resolved` : ''}. ${shareJobLink(origin, job.id)}`;
}
