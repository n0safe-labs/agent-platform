import { useMemo } from 'react';
import { useMutation } from '@tanstack/react-query';
import { DownloadIcon, LockIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Notice } from '@/components/app/kit';
import { orpc } from '@/lib/api';
import { decodeSnapshot, expiryLabel } from '@/lib/assistant-share';
import { Markdown } from './markdown';
import { Avatar } from './messages';

/**
 * A conversation someone shared as a read-only link. Nothing here is editable or sent anywhere; the copy is imported as the
 * person's own conversation only when they ask for it.
 */
export function SharedSnapshotView({ token, onImported }: { token: string; onImported: (id: string) => void }) {
    const decoded = useMemo(() => decodeSnapshot(token), [token]);
    const importIt = useMutation(
        orpc.assistant.importSnapshot.mutationOptions({
            onSuccess: (data) => onImported(data.conversation.id),
        }),
    );
    if (!decoded.ok) {
        return (
            <div className="grid gap-3 p-4 sm:p-6">
                <Notice tone="warn" title="This shared conversation cannot be opened">{decoded.reason}</Notice>
            </div>
        );
    }
    const { snapshot } = decoded;
    return (
        <div className="mx-auto grid w-full max-w-[46rem] gap-4 p-4 sm:p-6">
            <header className="grid gap-2 rounded-xl border bg-card p-4">
                <p className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-muted-foreground uppercase"><LockIcon className="size-3.5" aria-hidden="true" />Read-only shared conversation</p>
                <h1 className="text-lg font-semibold break-words">{snapshot.title}</h1>
                <p className="text-xs text-muted-foreground">
                    {snapshot.scope ? `${snapshot.scope} · ` : ''}{expiryLabel(snapshot)} · {snapshot.messages.length} message{snapshot.messages.length === 1 ? '' : 's'}
                </p>
                <p className="text-xs text-muted-foreground">Redacted when shared. Nothing here talks to the assistant; importing makes your own copy.</p>
                <div>
                    <Button type="button" size="sm" disabled={importIt.isPending || !snapshot.messages.length} onClick={() => importIt.mutate({ title: snapshot.title, ...(snapshot.scope ? { scope: snapshot.scope } : {}), messages: snapshot.messages })}>
                        <DownloadIcon />{importIt.isPending ? 'Importing…' : 'Import a copy'}
                    </Button>
                </div>
                {importIt.isError ? <Notice tone="err" title="Could not import it">{importIt.error.message}</Notice> : null}
            </header>
            {snapshot.messages.length ? (
                <div className="grid gap-6" role="log" aria-label="Shared messages">
                    {snapshot.messages.map((message, index) =>
                        message.role === 'user' ? (
                            <div key={index} className="flex justify-end">
                                <div className="max-w-[85%] rounded-2xl rounded-br-md bg-primary px-3.5 py-2 text-sm leading-relaxed break-words whitespace-pre-wrap text-primary-foreground shadow-xs">{message.content}</div>
                            </div>
                        ) : (
                            <div key={index} className="flex gap-3">
                                <Avatar className="mt-0.5" />
                                <div className="min-w-0 flex-1"><Markdown text={message.content} /></div>
                            </div>
                        ),
                    )}
                </div>
            ) : (
                <p className="text-sm text-muted-foreground">This shared conversation has no message.</p>
            )}
        </div>
    );
}
