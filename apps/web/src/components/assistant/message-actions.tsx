import { useState } from 'react';
import { CheckIcon, CpuIcon, GitBranchIcon, PinIcon, PinOffIcon, RefreshCwIcon, ThumbsDownIcon, ThumbsUpIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { CopyButton, CopyLinkButton } from '@/components/session/copy-button';
import { MAX_MESSAGE, stripContext, type Feedback } from '@/lib/assistant';
import { cn } from '@/lib/utils';
import { Time } from './time';

/** Under an assistant reply: copy, pin, regenerate (last reply only), thumbs. Shown on hover or focus, always on touch screens. */
export function ReplyActions({ content, createdAt, feedback, onFeedback, onReason, feedbackReason, onRegenerate, onRegenerateWithModel, regenerating, alwaysVisible, permalink, pinned, onPin, onBranch, branching }: {
    content: string;
    createdAt?: string | undefined;
    /** A link to this reply, copied as-is from the hover actions. */
    permalink?: string | undefined;
    feedback: Feedback | null;
    onFeedback?: ((value: Feedback) => void) | undefined;
    /** The optional words sent with a thumbs-down, after the thumb was recorded. */
    onReason?: ((reason: string) => void) | undefined;
    feedbackReason?: string | null | undefined;
    /** Only given for the last assistant message while the assistant is idle. */
    onRegenerate?: (() => void) | undefined;
    /** Answer again in a copy of the conversation with another provider/model; the original stays. */
    onRegenerateWithModel?: (() => void) | undefined;
    regenerating?: boolean | undefined;
    alwaysVisible?: boolean | undefined;
    /** Pinned in this conversation, with the action to toggle it; no pin action when the thread has no pins. */
    pinned?: boolean | undefined;
    onPin?: (() => void) | undefined;
    /** Start a new conversation that keeps everything up to this reply. */
    onBranch?: (() => void) | undefined;
    branching?: boolean | undefined;
}) {
    const [reasonOpen, setReasonOpen] = useState(false);
    const [reason, setReason] = useState(feedbackReason ?? '');
    return (
        <>
        <div className={cn('mt-1 flex h-6 items-center gap-0.5 opacity-0 transition-opacity group-hover/msg:opacity-100 group-focus-within/msg:opacity-100 [@media(hover:none)]:opacity-100', alwaysVisible && 'opacity-100')}>
            <CopyButton text={content} label="Copy reply" />
            {permalink ? <CopyLinkButton url={permalink} label="Copy a link to this reply" /> : null}
            {onPin ? (
                <Button type="button" variant="ghost" size="icon-xs" aria-label={pinned ? 'Unpin this message' : 'Pin this message'} aria-pressed={pinned} title={pinned ? 'Unpin' : 'Pin'} className={cn(pinned && 'text-primary')} onClick={onPin}>
                    {pinned ? <PinOffIcon /> : <PinIcon />}
                </Button>
            ) : null}
            {onBranch ? (
                <Button type="button" variant="ghost" size="icon-xs" aria-label="Branch the conversation from this reply" title="Branch from here" disabled={branching} onClick={onBranch}>
                    <GitBranchIcon />
                </Button>
            ) : null}
            {onRegenerate ? (
                <Button type="button" variant="ghost" size="icon-xs" aria-label="Regenerate the answer" title="Regenerate" disabled={regenerating} onClick={onRegenerate}>
                    <RefreshCwIcon className={cn(regenerating && 'animate-spin motion-reduce:animate-none')} />
                </Button>
            ) : null}
            {onRegenerateWithModel ? (
                <Button type="button" variant="ghost" size="icon-xs" aria-label="Answer again with another model, keeping this answer" title="Try another model" disabled={regenerating} onClick={onRegenerateWithModel}>
                    <CpuIcon />
                </Button>
            ) : null}
            {onFeedback ? (
                <>
                    <Button type="button" variant="ghost" size="icon-xs" aria-label="Good answer" aria-pressed={feedback === 'up'} title="Good answer" className={cn(feedback === 'up' && 'bg-success/15 text-success hover:bg-success/20 hover:text-success')} onClick={() => onFeedback('up')}>
                        <ThumbsUpIcon className={cn(feedback === 'up' && 'fill-current')} />
                    </Button>
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label="Poor answer"
                        aria-pressed={feedback === 'down'}
                        title="Poor answer"
                        className={cn(feedback === 'down' && 'bg-destructive/15 text-destructive hover:bg-destructive/20 hover:text-destructive')}
                        onClick={() => {
                            const next = feedback === 'down' ? null : 'down';
                            onFeedback('down');
                            if (next) setReasonOpen(true);
                        }}
                    >
                        <ThumbsDownIcon className={cn(feedback === 'down' && 'fill-current')} />
                    </Button>
                </>
            ) : null}
            {createdAt ? <Time iso={createdAt} className="ml-1" /> : null}
        </div>
        <Dialog open={reasonOpen} onOpenChange={setReasonOpen}>
            <DialogContent className="sm:max-w-sm">
                <DialogHeader>
                    <DialogTitle>What was wrong?</DialogTitle>
                    <DialogDescription>Optional. It is kept with the thumb so the answer can be improved.</DialogDescription>
                </DialogHeader>
                <Textarea autoFocus rows={3} value={reason} maxLength={500} aria-label="Why the answer was poor" className="min-h-0 resize-y text-sm" onChange={(event) => setReason(event.target.value)} />
                <DialogFooter>
                    <Button type="button" variant="ghost" onClick={() => setReasonOpen(false)}>Skip</Button>
                    <Button
                        type="button"
                        onClick={() => {
                            onReason?.(reason);
                            setReasonOpen(false);
                        }}
                    >
                        <CheckIcon />Send feedback
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
        </>
    );
}

/** The inline editor that replaces the person's last message: Save & resend or Cancel. */
export function EditForm({ content, onSave, onCancel, saving, error }: { content: string; onSave: (text: string) => void; onCancel: () => void; saving: boolean; error?: string | null | undefined }) {
    const original = stripContext(content);
    const [text, setText] = useState(original);
    const trimmed = text.trim();
    const canSave = Boolean(trimmed) && trimmed !== original.trim() && trimmed.length <= MAX_MESSAGE && !saving;
    return (
        <form
            className="grid w-full max-w-[85%] gap-2 justify-self-end rounded-2xl border bg-card p-2 shadow-xs"
            onSubmit={(event) => {
                event.preventDefault();
                if (canSave) onSave(trimmed);
            }}
        >
            <Textarea
                autoFocus
                rows={3}
                value={text}
                aria-label="Edit your message"
                className="min-h-0 resize-y text-sm"
                onChange={(event) => setText(event.target.value)}
                onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                        event.preventDefault();
                        event.stopPropagation();
                        onCancel();
                    } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
                        event.preventDefault();
                        if (canSave) onSave(trimmed);
                    }
                }}
            />
            {error ? <p className="text-xs text-destructive" role="alert">{error}</p> : null}
            <div className="flex items-center justify-end gap-2">
                <span className="mr-auto hidden text-[11px] text-muted-foreground sm:inline">Everything after this message is replaced.</span>
                <Button type="button" size="xs" variant="ghost" onClick={onCancel} disabled={saving}>Cancel</Button>
                <Button type="submit" size="xs" disabled={!canSave}><CheckIcon />Save &amp; resend</Button>
            </div>
        </form>
    );
}

/** Follow-up chips under the latest reply; a click sends that text. */
export function SuggestionChips({ items, onPick }: { items: string[]; onPick: (text: string) => void }) {
    if (!items.length) return null;
    return (
        <ul className="flex flex-wrap gap-1.5 pt-1" aria-label="Suggested follow-ups">
            {items.map((text) => (
                <li key={text} className="max-w-full">
                    <button type="button" className="max-w-full truncate rounded-full border bg-card px-3 py-1 text-left text-xs text-foreground shadow-xs transition-colors hover:border-primary/40 hover:bg-primary/5 focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50" title={text} onClick={() => onPick(text)}>
                        {text}
                    </button>
                </li>
            ))}
        </ul>
    );
}
