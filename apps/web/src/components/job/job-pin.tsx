import { useEffect, useState } from 'react';
import { PinIcon, PinOffIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { toast } from '@/components/app/kit';
import { readPins, setPinNote, togglePin, writePins, type PinnedJob } from '@/lib/job-pins';

const CHANGED = 'ap-job-pins-changed';
const announce = () => window.dispatchEvent(new Event(CHANGED));

/** Pins for one person, shared by every mounted component through a small event. */
export function useJobPins(user: string | null | undefined) {
    const [pins, setPins] = useState<PinnedJob[]>([]);
    useEffect(() => {
        const sync = () => setPins(readPins(user));
        sync();
        window.addEventListener(CHANGED, sync);
        return () => window.removeEventListener(CHANGED, sync);
    }, [user]);
    const commit = (next: PinnedJob[]) => {
        writePins(user, next);
        setPins(next);
        announce();
    };
    return {
        pins,
        toggle: (job: Pick<PinnedJob, 'id' | 'sourceRef' | 'repositoryFullName'> & Partial<Pick<PinnedJob, 'title' | 'state'>>) => {
            const next = togglePin(readPins(user), job);
            commit(next);
            toast.success(next.some((pin) => pin.id === job.id) ? 'Pinned' : 'Unpinned');
            return next;
        },
        setNote: (id: string, note: string) => commit(setPinNote(readPins(user), id, note)),
    };
}

/** The pin toggle on a job: in the list's menu and beside the job's quick actions. */
export function PinJobButton({ job, user, size = 'xs', variant = 'outline', label = false }: {
    job: Pick<PinnedJob, 'id' | 'sourceRef' | 'repositoryFullName'> & Partial<Pick<PinnedJob, 'title' | 'state'>>;
    user: string | null | undefined;
    size?: 'xs' | 'sm' | 'icon-sm';
    variant?: 'outline' | 'ghost';
    label?: boolean;
}) {
    const { pins, toggle } = useJobPins(user);
    const pinned = pins.some((pin) => pin.id === job.id);
    const Icon = pinned ? PinOffIcon : PinIcon;
    return (
        <Button size={size} variant={variant} aria-pressed={pinned} aria-label={pinned ? 'Unpin this job' : 'Pin this job'} title={pinned ? 'Unpin this job' : 'Pin this job, with a private note'} onClick={() => toggle(job)}>
            <Icon />
            {label ? <span className="hidden xl:inline">{pinned ? 'Unpin' : 'Pin'}</span> : null}
        </Button>
    );
}

/** The private note that belongs to a pin. Saving a note pins the job, so a note never gets lost. */
export function JobPrivateNote({ job, user }: {
    job: Pick<PinnedJob, 'id' | 'sourceRef' | 'repositoryFullName'> & Partial<Pick<PinnedJob, 'title' | 'state'>>;
    user: string | null | undefined;
}) {
    const { pins, toggle, setNote } = useJobPins(user);
    const pin = pins.find((entry) => entry.id === job.id);
    const [draft, setDraft] = useState('');

    useEffect(() => setDraft(pin?.note ?? ''), [pin?.note, job.id]);

    const save = () => {
        if (!pin) {
            const next = toggle(job);
            if (next.some((entry) => entry.id === job.id)) setNote(job.id, draft);
        } else {
            setNote(job.id, draft);
        }
        toast.success('Note saved');
    };

    return (
        <section className="grid gap-1.5" aria-label="Private note">
            <div className="flex items-center gap-1.5">
                <PinIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
                <h3 className="text-sm font-medium">Private note</h3>
                <span className="ml-auto text-[11px] text-muted-foreground">Only in this browser</span>
            </div>
            <Textarea rows={2} maxLength={2000} value={draft} aria-label="Private note about this job" placeholder="Why you care about this run…" onChange={(event) => setDraft(event.target.value)} />
            <div className="flex justify-end">
                <Button size="xs" variant="outline" disabled={!draft.trim() && !pin?.note} onClick={save}>Save note</Button>
            </div>
        </section>
    );
}
