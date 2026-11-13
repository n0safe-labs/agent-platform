import { useState, type ReactNode } from 'react';
import { PencilIcon, SparklesIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { stripContext } from '@/lib/assistant';
import { cn } from '@/lib/utils';
import { Markdown } from './markdown';
import { EditForm } from './message-actions';
import { Time } from './time';

export { Time };

export function Avatar({ className }: { className?: string }) {
    return (
        <span className={cn('grid size-7 shrink-0 place-items-center rounded-full bg-gradient-to-br from-primary/20 to-primary/5 text-primary ring-1 ring-primary/15', className)} aria-hidden="true">
            <SparklesIcon className="size-3.5" />
        </span>
    );
}

/** The person's message: a compact bubble on the right. `edit` is only given for their last message; it adds the Edit action. */
export function UserMessage({ content, createdAt, pending, edit }: { content: string; createdAt: string; pending?: boolean; edit?: { onSave: (text: string) => Promise<boolean>; saving: boolean; error?: string | null | undefined } | undefined }) {
    const [editing, setEditing] = useState(false);
    if (editing && edit) return <EditForm content={content} saving={edit.saving} error={edit.error} onSave={(text) => void edit.onSave(text).then((ok) => ok && setEditing(false))} onCancel={() => setEditing(false)} />;
    return (
        <div className={cn('group/msg flex flex-col items-end gap-1', pending && 'opacity-70')}>
            <div className="max-w-[85%] rounded-2xl rounded-br-md bg-primary px-3.5 py-2 text-sm leading-relaxed text-primary-foreground shadow-xs">
                <p className="break-words whitespace-pre-wrap">{stripContext(content)}</p>
            </div>
            <div className="flex h-6 items-center gap-1 pr-1 opacity-0 transition-opacity group-hover/msg:opacity-100 group-focus-within/msg:opacity-100 [@media(hover:none)]:opacity-100">
                {pending ? (
                    <span className="text-[11px] text-muted-foreground">Sending…</span>
                ) : (
                    <>
                        {edit ? (
                            <Button type="button" variant="ghost" size="icon-xs" aria-label="Edit your message" title="Edit and resend" onClick={() => setEditing(true)}><PencilIcon /></Button>
                        ) : null}
                        <Time iso={createdAt} />
                    </>
                )}
            </div>
        </div>
    );
}

/** The assistant's turn: avatar on the left, full-width prose, no bubble. `before` holds the steps and cards, `actions` the row under the reply, `after` the follow-up chips. */
export function AssistantTurn({ before, content, compact, last, actions, after }: { before?: ReactNode; content?: string; createdAt?: string; compact?: boolean; last?: boolean; actions?: ReactNode; after?: ReactNode }) {
    return (
        <div className={cn('group/msg flex gap-3', last && 'min-h-0')}>
            <Avatar className="mt-0.5" />
            <div className="min-w-0 flex-1 space-y-3">
                {before}
                {content ? (
                    <div className="relative">
                        <Markdown text={content} compact={Boolean(compact)} />
                        {actions}
                    </div>
                ) : null}
                {after}
            </div>
        </div>
    );
}
