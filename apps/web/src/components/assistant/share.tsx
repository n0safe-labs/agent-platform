import { useId, useMemo, useState } from 'react';
import { CheckIcon, CopyIcon, DownloadIcon, LinkIcon, Share2Icon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Checkbox } from '@n0safe-labs/ui/components/shadcn/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { toast } from '@/components/app/kit';
import { exportFilename } from '@/lib/assistant';
import { SHARE_TTLS, buildSnapshot, encodeSnapshot, expiryLabel, shareUrl, type ShareTtl } from '@/lib/assistant-share';
import { DEFAULT_SHARE_OPTIONS, shareTranscript, type ShareMessage, type ShareOptions } from '@/lib/share';
import { downloadTextFile } from './download';

export interface ShareConversationDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    title: string;
    scope?: string | null;
    messages: ReadonlyArray<ShareMessage>;
}

/** A labelled, redacted transcript of this conversation: copy it or save it. No public link, nothing leaves the browser. */
export function ShareConversationDialog({ open, onOpenChange, title, scope, messages }: ShareConversationDialogProps) {
    const id = useId();
    const [options, setOptions] = useState<ShareOptions>(DEFAULT_SHARE_OPTIONS);
    const [copied, setCopied] = useState(false);
    const [ttl, setTtl] = useState<ShareTtl>('24h');
    const [link, setLink] = useState<{ url: string; expiry: string } | null>(null);
    const transcript = useMemo(() => shareTranscript({ title, scope, messages }, options), [title, scope, messages, options]);
    const typed = messages.filter((message) => message.role !== 'tool').length;
    const copy = () => {
        navigator.clipboard?.writeText(transcript).then(
            () => {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1500);
            },
            () => toast.error('Could not copy the transcript'),
        );
    };
    /** The snapshot lives in the address itself: the recipient opens it read-only until it expires. */
    const makeLink = () => {
        const snapshot = buildSnapshot({ title, scope, messages }, { ttl });
        const url = shareUrl(encodeSnapshot(snapshot));
        setLink({ url, expiry: expiryLabel(snapshot) });
        navigator.clipboard?.writeText(url).then(
            () => toast.success('Read-only link copied'),
            () => toast.info('The link is below; copy it by hand'),
        );
    };
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="flex max-h-[min(86dvh,44rem)] w-[min(42rem,calc(100vw-1.5rem))] max-w-none flex-col gap-0 overflow-hidden p-0">
                <DialogHeader className="border-b p-4 pr-12">
                    <DialogTitle className="flex items-center gap-2 text-base"><Share2Icon className="size-4" aria-hidden="true" />Share this conversation</DialogTitle>
                    <DialogDescription>
                        A redacted transcript you can copy or save. It is a file, not a public link: review it before sending it anywhere.
                    </DialogDescription>
                </DialogHeader>
                <div className="grid gap-2 border-b px-4 py-3">
                    <label className="flex items-center gap-2 text-sm" htmlFor={`${id}-tools`}>
                        <Checkbox id={`${id}-tools`} checked={options.includeToolSteps} onCheckedChange={(checked) => setOptions((current) => ({ ...current, includeToolSteps: checked === true }))} />
                        Include tool calls
                    </label>
                    <label className="flex items-center gap-2 text-sm" htmlFor={`${id}-artifacts`}>
                        <Checkbox id={`${id}-artifacts`} checked={options.includeArtifacts} onCheckedChange={(checked) => setOptions((current) => ({ ...current, includeArtifacts: checked === true }))} />
                        Include code and artifacts
                    </label>
                    <p className="text-xs text-muted-foreground">Emails, credentials and local paths are masked automatically · {typed} message{typed === 1 ? '' : 's'}</p>
                </div>
                <div className="grid gap-2 border-b px-4 py-3">
                    <div className="flex flex-wrap items-end gap-2">
                        <label className="grid gap-1 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                            Read-only link lasts
                            <select value={ttl} onChange={(event) => { setTtl(event.target.value as ShareTtl); setLink(null); }} aria-label="How long the read-only link lasts" className="h-8 rounded-md border bg-background px-2 text-sm font-normal tracking-normal normal-case outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
                                {SHARE_TTLS.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
                            </select>
                        </label>
                        <Button type="button" variant="outline" size="sm" disabled={!typed} onClick={makeLink}><LinkIcon />Copy read-only link</Button>
                        <span className="text-xs text-muted-foreground">{link ? link.expiry : 'Redacted; the link is the snapshot, nothing is stored.'}</span>
                    </div>
                    {link ? <p className="max-h-16 overflow-auto rounded-md border bg-muted/40 p-2 font-mono text-[10px] break-all">{link.url}</p> : null}
                </div>
                <div className="min-h-0 flex-1 overflow-auto bg-muted/20 p-3">
                    {typed ? (
                        <pre className="max-h-72 overflow-auto rounded-lg border bg-background p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-words scrollbar-thin" aria-label="Transcript preview">{transcript}</pre>
                    ) : (
                        <p className="px-1 py-6 text-center text-sm text-muted-foreground">Nothing to share yet: this conversation has no message.</p>
                    )}
                </div>
                <DialogFooter className="flex-row items-center justify-end gap-2 border-t p-3">
                    <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Close</Button>
                    <Button type="button" variant="outline" disabled={!typed} onClick={copy}>
                        {copied ? <CheckIcon /> : <CopyIcon />}{copied ? 'Copied' : 'Copy'}
                    </Button>
                    <Button type="button" disabled={!typed} onClick={() => downloadTextFile(exportFilename(null, title), transcript)}>
                        <DownloadIcon />Download
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
