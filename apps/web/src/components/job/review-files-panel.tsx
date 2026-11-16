import { useState, type ReactNode } from 'react';
import { ArrowUpRightIcon, ChevronRightIcon, FileIcon, FilePenLineIcon, FilesIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { EmptyState } from '@/components/app/kit';
import type { TranscriptController } from '@/components/session/transcript-controller';
import type { JobDetail } from '@/components/session/use-job-session';
import { deriveFiles, toolDomId, type FileEntry } from '@/lib/job-view';
import type { Session } from '@/lib/session';
import { cn } from '@/lib/utils';
import { DiffNav } from './diff-view';
import { DiffAnnotationsPanel, ReviewDiff } from './diff-review';

function Row({ file, kind, open, onToggle, controller, children }: { file: FileEntry; kind: 'changed' | 'read'; open: boolean; onToggle: () => void; controller: TranscriptController; children?: ReactNode }) {
    const counts = [file.changes ? `${file.changes} edit${file.changes === 1 ? '' : 's'}` : '', file.reads ? `${file.reads} read${file.reads === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');
    const jump = () => controller.jumpTo(toolDomId(file.firstToolId));
    return (
        <li>
            <div className="flex min-w-0 items-center gap-1">
                <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 py-1 text-left text-xs outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={kind === 'changed' ? onToggle : jump}
                    aria-expanded={kind === 'changed' ? open : undefined}
                >
                    {kind === 'changed' ? <ChevronRightIcon className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} aria-hidden="true" /> : null}
                    {kind === 'changed' ? <FilePenLineIcon className="size-3.5 shrink-0 text-warning" aria-hidden="true" /> : <FileIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />}
                    <code className={cn('min-w-0 flex-1 truncate', file.deleted && 'text-destructive line-through')} dir="rtl"><bdi>{file.path}</bdi></code>
                    {file.deleted ? <Badge variant="destructive" className="shrink-0">deleted</Badge> : file.moved ? <Badge variant="secondary" className="shrink-0">moved</Badge> : null}
                    <span className="shrink-0 text-muted-foreground tabular-nums">{counts}</span>
                </button>
                <Button size="icon-sm" variant="ghost" className="shrink-0" aria-label={`Jump to the call for ${file.path}`} title="Jump to the call" onClick={jump}><ArrowUpRightIcon /></Button>
            </div>
            {children}
        </li>
    );
}

/** The Files tab: changed files with a reviewable patch (select lines, leave comments), then files only read. */
export function ReviewFilesPanel({ job, session, controller }: { job: JobDetail; session: Session; controller: TranscriptController }) {
    const { changed, read } = deriveFiles(session);
    const [open, setOpen] = useState<string | null>(null);
    const changeIndex = open ? changed.findIndex((file) => file.path === open) : -1;
    const move = (delta: -1 | 1) => {
        const next = changed[changeIndex + delta];
        if (next) setOpen(next.path);
    };
    if (!changed.length && !read.length && !session.changes.length) {
        return <EmptyState icon={<FilesIcon />} title="No files yet">Files the agent reads or changes show up here, with a link to each call.</EmptyState>;
    }
    return (
        <div className="grid gap-5">
            <DiffAnnotationsPanel jobId={job.id} />
            {changed.length ? (
                <section className="grid gap-1">
                    <h3 className="flex items-center gap-2 text-sm font-medium">Changed <Badge variant="secondary">{changed.length}</Badge></h3>
                    <ul className="grid gap-1">
                        {changed.map((file) => (
                            <Row key={file.path} file={file} kind="changed" open={open === file.path} onToggle={() => setOpen(open === file.path ? null : file.path)} controller={controller}>
                                {open === file.path ? (
                                    <div className="mt-1 grid gap-1 md:ml-6">
                                        <div className="flex justify-end"><DiffNav index={changeIndex} total={changed.length} onPrev={() => move(-1)} onNext={() => move(1)} /></div>
                                        <ReviewDiff jobId={job.id} path={file.path} />
                                    </div>
                                ) : null}
                            </Row>
                        ))}
                    </ul>
                </section>
            ) : null}
            {read.length ? (
                <section className="grid gap-1">
                    <h3 className="flex items-center gap-2 text-sm font-medium">Read <Badge variant="secondary">{read.length}</Badge></h3>
                    <ul>{read.map((file) => <Row key={file.path} file={file} kind="read" open={false} onToggle={() => {}} controller={controller} />)}</ul>
                </section>
            ) : null}
        </div>
    );
}
