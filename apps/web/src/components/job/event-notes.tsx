import { useEffect, useState } from 'react';
import { PinIcon, PinOffIcon, SaveIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { toast } from '@/components/app/kit';
import { pinEvent, setEventPinNote, unpinEvent, type EventPin } from '@/lib/job-event-notes';
import type { JobEvent } from '@/lib/session';
import { cn } from '@/lib/utils';
import { eventLabel } from './event-label';

/**
 * The pinned events of one job and the note attached to each. Pinning happens on the timeline rows; this panel is
 * where a person writes down why the event matters and removes a pin that no longer does. The page owns the list, so
 * the timeline and the panel always show the same pins.
 */
export function EventNotes({ jobId, events, pins, onChange, className }: {
    jobId: string;
    events: readonly JobEvent[];
    pins: EventPin[];
    onChange: (pins: EventPin[]) => void;
    className?: string;
}) {
    const [drafts, setDrafts] = useState<Record<string, string>>({});
    useEffect(() => setDrafts({}), [jobId]);
    const draftOf = (pin: EventPin) => drafts[pin.eventId] ?? pin.note;

    const save = (eventId: string) => {
        const next = setEventPinNote(jobId, eventId, draftOf(pins.find((pin) => pin.eventId === eventId)!));
        onChange(next);
        setDrafts((all) => ({ ...all, [eventId]: next.find((pin) => pin.eventId === eventId)?.note ?? '' }));
        toast.success('Note saved');
    };
    const remove = (eventId: string) => {
        onChange(unpinEvent(jobId, eventId));
        setDrafts((all) => {
            const next = { ...all };
            delete next[eventId];
            return next;
        });
        toast.info('Unpinned');
    };
    const pinLatestError = () => {
        const latest = [...events].reverse().find((event) => event.level === 'error');
        if (!latest) {
            toast.info('No error event to pin');
            return;
        }
        onChange(pinEvent(jobId, latest));
        toast.success('Pinned the latest error');
    };

    return (
        <section className={cn('grid gap-2', className)} aria-label="Pinned events">
            <div className="flex flex-wrap items-center gap-2">
                <h3 className="flex items-center gap-1.5 text-sm font-medium"><PinIcon className="size-3.5 text-warning" aria-hidden="true" />Pinned events</h3>
                <span className="text-[11px] tabular-nums text-muted-foreground">{pins.length}</span>
                <Button size="xs" variant="outline" className="ml-auto" onClick={pinLatestError}><PinIcon />Pin latest error</Button>
            </div>
            {!pins.length ? (
                <p className="rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground">Pin an event from the timeline to keep it here with a note.</p>
            ) : (
                <ul className="grid gap-2">
                    {pins.map((pin) => {
                        const current = draftOf(pin);
                        const dirty = current !== pin.note;
                        const event = events.find((entry) => entry.id === pin.eventId);
                        return (
                            <li key={pin.eventId} className="grid gap-1.5 rounded-md border bg-card px-2.5 py-2">
                                <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                                    <span className="tabular-nums">#{pin.seq}</span>
                                    <span className="min-w-0 truncate" title={pin.type}>{eventLabel(pin.type)}</span>
                                    <time dateTime={pin.at} className="ml-auto tabular-nums">{new Date(pin.at).toLocaleTimeString()}</time>
                                    {!event ? <span className="text-warning">not in this page of events</span> : null}
                                </div>
                                {pin.message ? <p className="line-clamp-2 text-xs text-muted-foreground" title={pin.message}>{pin.message}</p> : null}
                                <Textarea rows={2} maxLength={2000} value={current} aria-label={`Note on event ${pin.seq}`} placeholder="Why does this event matter?" onChange={(change) => setDrafts((all) => ({ ...all, [pin.eventId]: change.target.value }))} />
                                <div className="flex justify-end gap-1">
                                    <Button size="xs" variant="ghost" onClick={() => remove(pin.eventId)}><PinOffIcon />Unpin</Button>
                                    <Button size="xs" variant="outline" disabled={!dirty} onClick={() => save(pin.eventId)}><SaveIcon />Save note</Button>
                                </div>
                            </li>
                        );
                    })}
                </ul>
            )}
        </section>
    );
}
