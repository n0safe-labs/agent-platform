import { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckIcon, DownloadIcon, LinkIcon, MessageSquarePlusIcon, RotateCcwIcon, Trash2Icon, XIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Checkbox } from '@n0safe-labs/ui/components/shadcn/checkbox';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { toast } from '@/components/app/kit';
import { RelTime } from '@/components/session/rel-time';
import { apiBaseUrl } from '@/lib/api';
import {
    addDiffAnnotation,
    annotationsForFile,
    commentedLines,
    deleteDiffAnnotation,
    readDiffAnnotations,
    resolveDiffAnnotation,
    type DiffAnnotation,
} from '@/lib/job-annotations';
import { diffLines, type DiffLineKind } from '@/lib/job-diff';
import { reviewMarkdown, reviewSummary, shareJobLink, type ReviewJob } from '@/lib/job-export';
import { cn } from '@/lib/utils';

const TONE: Record<DiffLineKind, string> = {
    add: 'bg-success/10 text-success',
    del: 'bg-destructive/10 text-destructive',
    hunk: 'bg-info/10 text-info',
    meta: 'text-muted-foreground',
    context: '',
};

const CHANGED = 'job-diff-annotations-changed';
const announce = () => window.dispatchEvent(new Event(CHANGED));

/** The job's line comments, kept in this browser; every viewer on the page refreshes when one changes. */
export function useDiffAnnotations(jobId: string): [DiffAnnotation[], (next: DiffAnnotation[]) => void] {
    const [list, setList] = useState<DiffAnnotation[]>([]);
    useEffect(() => {
        const sync = () => setList(readDiffAnnotations(jobId));
        sync();
        window.addEventListener(CHANGED, sync);
        return () => window.removeEventListener(CHANGED, sync);
    }, [jobId]);
    const commit = useCallback((next: DiffAnnotation[]) => {
        setList(next);
        announce();
    }, []);
    return [list, commit];
}

function CommentRow({ jobId, annotation, onChanged, selected, onSelect }: { jobId: string; annotation: DiffAnnotation; onChanged: (next: DiffAnnotation[]) => void; selected?: boolean; onSelect?: () => void }) {
    const range = annotation.startLine === annotation.endLine ? `line ${annotation.startLine}` : `lines ${annotation.startLine}–${annotation.endLine}`;
    return (
        <li className={cn('grid gap-1 rounded-md border bg-card p-2 text-xs', annotation.resolved && 'opacity-60')}>
            <div className="flex flex-wrap items-center gap-2">
                {onSelect ? <Checkbox checked={selected ?? false} onCheckedChange={onSelect} aria-label={`Select the comment on ${annotation.file} ${range}`} /> : null}
                <Badge variant={annotation.resolved ? 'secondary' : 'outline'} className="max-w-full truncate font-mono font-normal" title={`${annotation.file}:${range}`}>{annotation.file}:{range}</Badge>
                <RelTime iso={annotation.createdAt} />
                <span className="ml-auto flex gap-0.5">
                    <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={annotation.resolved ? 'Reopen comment' : 'Resolve comment'}
                        title={annotation.resolved ? 'Reopen' : 'Resolve'}
                        onClick={() => onChanged(resolveDiffAnnotation(jobId, annotation.id, !annotation.resolved))}
                    >
                        {annotation.resolved ? <RotateCcwIcon /> : <CheckIcon />}
                    </Button>
                    <Button size="icon-xs" variant="ghost" aria-label="Delete comment" title="Delete" onClick={() => onChanged(deleteDiffAnnotation(jobId, annotation.id))}>
                        <Trash2Icon />
                    </Button>
                </span>
            </div>
            <p className="whitespace-pre-wrap break-words">{annotation.text}</p>
        </li>
    );
}

/** Overview's list of every diff comment on this job, with the file and line range, selection and export. */
export function DiffAnnotationsPanel({ jobId, job }: { jobId: string; job?: ReviewJob }) {
    const [annotations, setAnnotations] = useDiffAnnotations(jobId);
    const [selected, setSelected] = useState<Set<string>>(new Set());
    useEffect(() => setSelected(new Set(annotations.map((entry) => entry.id))), [annotations]);
    if (!annotations.length) return null;
    const open = annotations.filter((entry) => !entry.resolved).length;
    const reviewJob: ReviewJob = job ?? { id: jobId };
    const chosen = annotations.filter((entry) => selected.has(entry.id));
    const origin = typeof window === 'undefined' ? '' : window.location.origin;
    const toggle = (id: string) => setSelected((current) => {
        const next = new Set(current);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
    });
    const exportMarkdown = () => {
        const blob = new Blob([reviewMarkdown(reviewJob, chosen, [], origin)], { type: 'text/markdown;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `review-${jobId.slice(0, 8)}.md`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
    const copySummary = () => void navigator.clipboard?.writeText(reviewSummary(reviewJob, annotations, origin)).then(() => toast.success('Review summary copied'), () => toast.error('Could not copy the summary'));
    const copyLink = () => void navigator.clipboard?.writeText(shareJobLink(origin, jobId)).then(() => toast.success('Job link copied'), () => toast.error('Could not copy the link'));

    return (
        <section className="grid gap-2" aria-label="Diff comments">
            <div className="flex items-center gap-1.5">
                <MessageSquarePlusIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
                <h3 className="text-sm font-medium">Diff comments</h3>
                <span className="ml-auto text-[11px] text-muted-foreground tabular-nums">{open} open · {annotations.length} total</span>
            </div>
            <div className="flex flex-wrap gap-1">
                <Button size="xs" variant="outline" disabled={!chosen.length} onClick={exportMarkdown} title="Export the selected comments as Markdown">
                    <DownloadIcon />Export {chosen.length ? `${chosen.length} ` : ''}Markdown
                </Button>
                <Button size="xs" variant="outline" onClick={copySummary} title="Copy a review summary with a link to this job">
                    <LinkIcon />Copy summary
                </Button>
                <Button size="xs" variant="ghost" onClick={copyLink} title="Copy a shareable link to this job">Copy link</Button>
                <Button size="xs" variant="ghost" onClick={() => setSelected(new Set(annotations.map((entry) => entry.id)))}>Select all</Button>
            </div>
            <ul className="grid gap-1.5">
                {annotations.map((annotation) => (
                    <CommentRow
                        key={annotation.id}
                        jobId={jobId}
                        annotation={annotation}
                        onChanged={setAnnotations}
                        selected={selected.has(annotation.id)}
                        onSelect={() => toggle(annotation.id)}
                    />
                ))}
            </ul>
        </section>
    );
}

/** One file patch with selectable lines: click a line, shift-click another, then comment on the range. */
export function ReviewDiff({ jobId, path }: { jobId: string; path: string }) {
    const [patch, setPatch] = useState<{ patch: string; truncated?: boolean } | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [attempt, setAttempt] = useState(0);
    const [anchor, setAnchor] = useState<number | null>(null);
    const [focus, setFocus] = useState<number | null>(null);
    const [draft, setDraft] = useState('');
    const [annotations, setAnnotations] = useDiffAnnotations(jobId);

    useEffect(() => {
        let alive = true;
        setPatch(null);
        setError(null);
        fetch(`${apiBaseUrl}/agent-jobs/${jobId}/diff/files?path=${encodeURIComponent(path)}`, { credentials: 'include' })
            .then(async (response) => {
                if (!response.ok) throw new Error(response.status === 404 ? 'No patch for this file (it is not in the published change).' : `Patch failed (${response.status})`);
                return (await response.json()) as { patch: string; truncated: boolean };
            })
            .then((data) => alive && setPatch(data))
            .catch((cause: Error) => alive && setError(cause.message));
        return () => { alive = false; };
    }, [jobId, path, attempt]);

    const lines = useMemo(() => (patch ? diffLines(patch.patch) : []), [patch]);
    const comments = annotationsForFile(annotations, path);
    const tinted = useMemo(() => commentedLines(comments), [comments]);
    const from = anchor === null ? null : Math.min(anchor, focus ?? anchor);
    const to = anchor === null ? null : Math.max(anchor, focus ?? anchor);

    const pick = (index: number, shift: boolean) => {
        if (shift && anchor !== null) setFocus(index);
        else {
            setAnchor(index);
            setFocus(index);
        }
    };
    const save = () => {
        if (from === null || to === null || !draft.trim()) return;
        setAnnotations(addDiffAnnotation(jobId, { file: path, startLine: from + 1, endLine: to + 1, text: draft }, { lineCount: lines.length }));
        setDraft('');
        setAnchor(null);
        setFocus(null);
        toast.success('Comment added to the diff');
    };

    if (error) {
        return (
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-warning/40 bg-warning/5 px-2 py-1.5 text-xs text-muted-foreground">
                <span className="min-w-0 flex-1">{error}</span>
                <Button size="xs" variant="outline" onClick={() => setAttempt((value) => value + 1)}>Retry</Button>
            </div>
        );
    }
    if (!patch) return <p className="rounded-md border px-2 py-1.5 text-xs text-muted-foreground">Loading patch…</p>;

    return (
        <div className="grid gap-2">
            <div className="min-w-0 max-w-full overflow-auto rounded-md border bg-muted/20" style={{ maxHeight: 420 }}>
                <div className="min-w-full font-mono text-[11px] leading-[1.55]" role="group" aria-label={`Patch for ${path}`}>
                    {lines.map((line, index) => {
                        const selected = from !== null && to !== null && index >= from && index <= to;
                        const commented = tinted.has(index + 1);
                        return (
                            <button
                                key={index}
                                type="button"
                                aria-pressed={selected}
                                aria-label={`Line ${index + 1}${commented ? ', commented' : ''}`}
                                className={cn(
                                    'flex w-full items-stretch gap-0 text-left outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring',
                                    TONE[line.kind],
                                    selected && 'bg-primary/15',
                                    commented && 'border-l-2 border-warning',
                                )}
                                onClick={(event) => pick(index, event.shiftKey)}
                            >
                                <span className="w-10 shrink-0 select-none px-1 text-right text-muted-foreground/70 tabular-nums">{index + 1}</span>
                                <span className={cn('w-4 shrink-0 select-none text-center', commented ? 'text-warning' : 'text-transparent')} aria-hidden="true">●</span>
                                <span className="whitespace-pre px-1">{line.text || ' '}</span>
                            </button>
                        );
                    })}
                </div>
                {patch.truncated ? <p className="border-t px-2 py-1 text-[11px] text-muted-foreground">Patch truncated</p> : null}
            </div>

            {from !== null && to !== null ? (
                <div className="grid gap-1.5 rounded-md border border-primary/40 bg-primary/5 p-2">
                    <p className="text-xs font-medium">Comment on {from === to ? `line ${from + 1}` : `lines ${from + 1}–${to + 1}`}</p>
                    <Textarea rows={2} autoFocus value={draft} aria-label="Diff comment" placeholder="What should change here?" onChange={(event) => setDraft(event.target.value)} />
                    <div className="flex justify-end gap-1">
                        <Button size="xs" variant="ghost" onClick={() => { setAnchor(null); setFocus(null); setDraft(''); }}><XIcon />Cancel</Button>
                        <Button size="xs" variant="outline" disabled={!draft.trim()} onClick={save}><MessageSquarePlusIcon />Add comment</Button>
                    </div>
                </div>
            ) : (
                <p className="text-[11px] text-muted-foreground">Click a line to comment; shift-click to extend the range.</p>
            )}

            {comments.length ? (
                <ul className="grid gap-1.5">
                    {comments.map((annotation) => <CommentRow key={annotation.id} jobId={jobId} annotation={annotation} onChanged={setAnnotations} />)}
                </ul>
            ) : null}
        </div>
    );
}
