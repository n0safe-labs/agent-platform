import { useEffect, useState } from 'react';
import { BookmarkIcon, CheckIcon, MapPinIcon, PencilIcon, Trash2Icon, XIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { RelTime } from '@/components/session/rel-time';
import type { TranscriptController } from '@/components/session/transcript-controller';
import type { Checkpoint } from '@/lib/job-cockpit';
import { addAnnotation, deleteAnnotation, editAnnotation, readAnnotations, type Annotation } from '@/lib/session-annotations';

/**
 * Notes a person keeps on one job, in this browser only. A note can be attached to a step, so it is also a
 * bookmark: Jump takes the transcript back to that call or phase.
 */
export function AnnotationsPanel({ jobId, checkpoints, controller }: { jobId: string; checkpoints: readonly Checkpoint[]; controller: TranscriptController }) {
    const [annotations, setAnnotations] = useState<Annotation[]>([]);
    const [draft, setDraft] = useState('');
    const [targetId, setTargetId] = useState('');
    const [editing, setEditing] = useState<string | null>(null);
    const [editText, setEditText] = useState('');

    useEffect(() => {
        setAnnotations(readAnnotations(jobId));
        setEditing(null);
    }, [jobId]);

    const add = () => {
        const text = draft.trim();
        if (!text) return;
        const target = checkpoints.find((checkpoint) => checkpoint.id === targetId);
        setAnnotations(addAnnotation(jobId, { text, ...(target ? { target: { domId: target.domId, label: target.label } } : {}) }));
        setDraft('');
        setTargetId('');
    };
    const saveEdit = (id: string) => {
        const text = editText.trim();
        if (!text) return;
        setAnnotations(editAnnotation(jobId, id, text));
        setEditing(null);
    };

    return (
        <section className="grid gap-2" aria-label="Session notes">
            <div className="flex items-baseline justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-sm font-medium"><BookmarkIcon className="size-3.5" aria-hidden="true" />Notes</h3>
                {annotations.length ? <span className="text-[11px] tabular-nums text-muted-foreground">{annotations.length}</span> : null}
            </div>
            <div className="grid gap-1.5">
                <Textarea rows={2} maxLength={4000} value={draft} aria-label="New session note" placeholder="Remember why this call matters…" onChange={(event) => setDraft(event.target.value)} />
                <select
                    aria-label="Step this note is about"
                    className="h-8 w-full rounded-md border bg-background px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    value={targetId}
                    onChange={(event) => setTargetId(event.target.value)}
                >
                    <option value="">Not attached to a step</option>
                    {checkpoints.map((checkpoint) => <option key={checkpoint.id} value={checkpoint.id}>{checkpoint.label}</option>)}
                </select>
                <div className="flex justify-end">
                    <Button size="sm" variant="outline" disabled={!draft.trim()} onClick={add}><BookmarkIcon />Add note</Button>
                </div>
            </div>
            {annotations.length ? (
                <ul className="grid gap-1.5">
                    {annotations.map((annotation) => (
                        <li key={annotation.id} className="grid gap-1.5 rounded-md border bg-card p-2 text-sm">
                            {editing === annotation.id ? (
                                <>
                                    <Textarea rows={2} value={editText} aria-label="Edit session note" onChange={(event) => setEditText(event.target.value)} />
                                    <div className="flex justify-end gap-1">
                                        <Button size="xs" variant="ghost" onClick={() => setEditing(null)}><XIcon />Cancel</Button>
                                        <Button size="xs" variant="outline" disabled={!editText.trim()} onClick={() => saveEdit(annotation.id)}><CheckIcon />Save</Button>
                                    </div>
                                </>
                            ) : (
                                <>
                                    <p className="whitespace-pre-wrap break-words">{annotation.text}</p>
                                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
                                        <RelTime iso={annotation.createdAt} />
                                        {annotation.target ? (
                                            <button
                                                type="button"
                                                className="inline-flex min-w-0 items-center gap-1 rounded underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                                onClick={() => controller.jumpTo(annotation.target!.domId)}
                                                aria-label={`Jump to ${annotation.target.label}`}
                                            >
                                                <MapPinIcon className="size-3 shrink-0" aria-hidden="true" />
                                                <span className="truncate">{annotation.target.label}</span>
                                            </button>
                                        ) : null}
                                        <span className="ml-auto flex gap-0.5">
                                            <Button size="icon-xs" variant="ghost" aria-label="Edit note" onClick={() => { setEditing(annotation.id); setEditText(annotation.text); }}><PencilIcon /></Button>
                                            <Button size="icon-xs" variant="ghost" aria-label="Delete note" onClick={() => setAnnotations(deleteAnnotation(jobId, annotation.id))}><Trash2Icon /></Button>
                                        </span>
                                    </div>
                                </>
                            )}
                        </li>
                    ))}
                </ul>
            ) : (
                <p className="text-xs text-muted-foreground">Notes are kept in this browser for this job only.</p>
            )}
        </section>
    );
}
