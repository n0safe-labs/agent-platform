import { useCallback, useEffect, useState } from 'react';
import { PinIcon, PinOffIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Popover, PopoverContent, PopoverTrigger } from '@n0safe-labs/ui/components/shadcn/popover';
import { isPinned, pinMessage, readPins, unpinMessage, writePins, type PinnedMessage } from '@/lib/pins';
import { cn } from '@/lib/utils';
import { Time } from './time';

/** The pins of one conversation, read from and written to localStorage; storage that is blocked just means none. */
export function usePinnedMessages(conversationId: string | null) {
    const [pins, setPins] = useState<PinnedMessage[]>([]);
    useEffect(() => {
        setPins(conversationId ? readPins(conversationId) : []);
    }, [conversationId]);
    const toggle = useCallback(
        (message: { id: string; role: string; content: string; createdAt?: string }) => {
            setPins((current) => {
                const next = isPinned(current, message.id) ? unpinMessage(current, message.id) : pinMessage(current, message);
                writePins(conversationId, next);
                return next;
            });
        },
        [conversationId],
    );
    const remove = useCallback(
        (id: string) => {
            setPins((current) => {
                const next = unpinMessage(current, id);
                writePins(conversationId, next);
                return next;
            });
        },
        [conversationId],
    );
    return { pins, toggle, remove };
}

/** The header button: pinned messages of this conversation, each one a jump back into the thread. */
export function PinnedPopover({ pins, onJump, onRemove }: { pins: PinnedMessage[]; onJump: (id: string) => void; onRemove: (id: string) => void }) {
    const [open, setOpen] = useState(false);
    const label = pins.length ? `Pinned messages (${pins.length})` : 'Pinned messages';
    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                <Button type="button" size="icon" variant="ghost" className="relative shrink-0" aria-label={label} title={label}>
                    <PinIcon aria-hidden="true" />
                    {pins.length ? (
                        <span className="absolute -top-0.5 -right-0.5 grid min-w-3.5 place-items-center rounded-full bg-primary px-1 text-[9px] font-medium text-primary-foreground" aria-hidden="true">
                            {pins.length}
                        </span>
                    ) : null}
                </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-80 max-w-[calc(100vw-1.5rem)] gap-0 p-0">
                <div className="flex items-center gap-1.5 border-b px-3 py-2">
                    <PinIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
                    <span className="flex-1 text-sm font-medium">Pinned messages</span>
                    <span className="text-xs text-muted-foreground">{pins.length}</span>
                </div>
                {pins.length ? (
                    <ul className="max-h-72 overflow-y-auto p-1 scrollbar-thin">
                        {pins.map((pin) => (
                            <li key={pin.id} className="group/pin flex items-start gap-1 rounded-md hover:bg-muted/60">
                                <button type="button" className="min-w-0 flex-1 rounded-md px-2 py-1.5 text-left focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none" onClick={() => { setOpen(false); onJump(pin.id); }}>
                                    <span className={cn('line-clamp-2 text-xs', pin.role === 'user' ? 'text-foreground' : 'text-muted-foreground')}>{pin.preview || 'Empty message'}</span>
                                    <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                                        <span>{pin.role === 'user' ? 'You' : 'Assistant'}</span>
                                        <Time iso={pin.createdAt} />
                                    </span>
                                </button>
                                <Button type="button" size="icon-xs" variant="ghost" className="mt-1 mr-1 shrink-0" aria-label="Unpin this message" title="Unpin" onClick={() => onRemove(pin.id)}>
                                    <PinOffIcon />
                                </Button>
                            </li>
                        ))}
                    </ul>
                ) : (
                    <p className="px-3 py-4 text-xs text-muted-foreground">No pinned message. Hover a message and choose Pin to keep it here.</p>
                )}
            </PopoverContent>
        </Popover>
    );
}
