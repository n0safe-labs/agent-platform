import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CpuIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { toast } from '@/components/app/kit';
import { invalidateRouters, orpc } from '@/lib/api';


/** "Answer again with another model": the new answer lands in a copy, so the original stays where it is. */
export function RegenerateWithModelDialog({ open, onOpenChange, conversationId, onCreated }: { open: boolean; onOpenChange: (open: boolean) => void; conversationId: string; onCreated: (id: string) => void }) {
    const queryClient = useQueryClient();
    const [provider, setProvider] = useState('');
    const [model, setModel] = useState('');
    const providers = useQuery({ ...orpc.plugins.providers.queryOptions({ input: {} }), retry: false, staleTime: 60_000 });
    const models = useQuery({ ...orpc.plugins.models.queryOptions({ input: { pluginId: provider } }), enabled: Boolean(provider), retry: false, staleTime: 60_000 });
    const regenerate = useMutation(
        orpc.assistant.regenerate.mutationOptions({
            onSuccess: (data) => {
                onOpenChange(false);
                void invalidateRouters(queryClient, 'assistant');
                toast.success('A new answer is being written in a copy');
                onCreated(data.conversation.id);
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2"><CpuIcon className="size-4" aria-hidden="true" />Answer again with another model</DialogTitle>
                    <DialogDescription>The new answer is written in a copy of this conversation. This one, with its thumbs, is kept as it is.</DialogDescription>
                </DialogHeader>
                <div className="grid gap-3">
                    <label className="grid gap-1 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                        Provider
                        <select value={provider} onChange={(event) => { setProvider(event.target.value); setModel(''); }} aria-label="Provider" className="h-8 w-full rounded-md border bg-background px-2 text-sm font-normal tracking-normal normal-case outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
                            <option value="">Automatic (server setting)</option>
                            {(providers.data?.providers ?? []).map((entry) => (
                                <option key={entry.id} value={entry.id}>{entry.ready ? entry.name : `${entry.name} (not ready)`}</option>
                            ))}
                        </select>
                    </label>
                    <label className="grid gap-1 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                        Model
                        <select value={model} onChange={(event) => setModel(event.target.value)} aria-label="Model" disabled={!provider} className="h-8 w-full rounded-md border bg-background px-2 text-sm font-normal tracking-normal normal-case outline-none focus-visible:ring-2 focus-visible:ring-ring/50">
                            <option value="">Provider default</option>
                            {(models.data?.models ?? []).map((entry) => (
                                <option key={entry.id} value={entry.id}>{entry.label === entry.id ? entry.id : `${entry.label} · ${entry.id}`}</option>
                            ))}
                        </select>
                        {provider && models.data?.error ? <span className="text-[11px] font-normal tracking-normal normal-case text-warning">{models.data.error}</span> : null}
                    </label>
                </div>
                <DialogFooter>
                    <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
                    <Button type="button" disabled={regenerate.isPending} onClick={() => regenerate.mutate({ conversationId, keepOriginal: true, ...(provider ? { provider } : {}), ...(model ? { model } : {}) })}>
                        <CpuIcon />Answer again
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
