import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BookmarkIcon, GlobeIcon, LockIcon, XIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Checkbox } from '@n0safe-labs/ui/components/shadcn/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Field, toast } from '@/components/app/kit';
import { invalidateRouters, orpc } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { addSavedView, describeSavedView, type SavedView } from '@/lib/job-list';
import { canManageView, mergeSavedViews } from '@/lib/job-saved-views';
import type { ViewDraft } from './filters-saved-views';

/**
 * Saved views, server first with the browser list as fallback: shared team views come from the API, local views stay as
 * the offline/older-server fallback. Chips apply with one click; the owner (or an administrator) can share, unshare or
 * delete a team view, and the dialog saves to the server with a local copy if that fails.
 */
export function TeamSavedViews({ localViews, draft, open, onOpenChange, onApply, onSaveLocal }: {
    localViews: SavedView[];
    draft: ViewDraft;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onApply: (view: SavedView) => void;
    onSaveLocal: (next: SavedView[]) => void;
}) {
    const queryClient = useQueryClient();
    const { isMember, isAdmin, status } = useAuth();
    const actor = status?.user?.login ?? null;
    const [name, setName] = useState('');
    const [shared, setShared] = useState(true);

    const server = useQuery({ ...orpc.agentJobs.listSavedViews.queryOptions({ input: {} }), enabled: isMember, retry: false });
    const views = mergeSavedViews(server.data?.views ?? [], localViews);
    const remoteIds = new Set((server.data?.views ?? []).map((view) => view.id));
    const invalidate = () => invalidateRouters(queryClient, 'agentJobs');
    const remove = useMutation(
        orpc.agentJobs.removeSavedView.mutationOptions({
            onSuccess: async () => { toast.success('Saved view deleted'); await invalidate(); },
            onError: (error) => toast.error(error.message),
        }),
    );
    const update = useMutation(
        orpc.agentJobs.updateSavedView.mutationOptions({
            onSuccess: async () => { await invalidate(); },
            onError: (error) => toast.error(error.message),
        }),
    );
    const create = useMutation(
        orpc.agentJobs.createSavedView.mutationOptions({
            onSuccess: async ({ view }) => {
                toast.success(view.shared ? 'View saved for the team' : 'View saved');
                await invalidate();
            },
        }),
    );

    const save = () => {
        const viewName = name.trim();
        if (!viewName) return;
        const local = addSavedView(localViews, { name: viewName, ...draft });
        if (!isMember) {
            onSaveLocal(local);
            close();
            return;
        }
        create.mutate(
            { name: viewName, shared, state: draft.state, repository: draft.repository, query: draft.query, role: draft.role, sort: draft.sort },
            {
                // A server that is down or older must not lose the filter: keep the browser copy too.
                onError: () => {
                    onSaveLocal(local);
                    toast.info('Saved in this browser only');
                    close();
                },
                onSuccess: () => close(),
            },
        );
    };
    const close = () => {
        setName('');
        onOpenChange(false);
    };
    const forget = (view: SavedView) => {
        if (remoteIds.has(view.id)) remove.mutate({ id: view.id });
        else onSaveLocal(localViews.filter((entry) => entry.id !== view.id));
    };

    return (
        <>
            {views.length ? (
                <div className="flex flex-wrap items-center gap-1.5" aria-label="Saved views">
                    <span className="flex items-center gap-1 text-xs text-muted-foreground"><BookmarkIcon className="size-3.5" aria-hidden="true" />Saved</span>
                    {views.map((view) => {
                        const remote = remoteIds.has(view.id);
                        const remoteView = server.data?.views.find((entry) => entry.id === view.id);
                        const canManage = remote && canManageView({ owner: remoteView?.owner ?? '' }, actor, isAdmin);
                        const isShared = remoteView?.shared === true;
                        return (
                            <span key={view.id} className="inline-flex items-center rounded-full border bg-card text-xs shadow-xs" title={`${describeSavedView(view)}${remote ? `${isShared ? ' · shared with the team' : ' · private'}${remoteView?.owner ? ` · ${remoteView.owner}` : ''}` : ' · this browser'}`}>
                                <button type="button" className="max-w-40 truncate rounded-l-full py-1 pr-1.5 pl-2.5 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50" onClick={() => onApply(view)}>
                                    {view.name}
                                </button>
                                {remote ? (isShared ? <GlobeIcon className="size-3 shrink-0 text-muted-foreground" aria-label="Shared" /> : <LockIcon className="size-3 shrink-0 text-muted-foreground" aria-label="Private" />) : null}
                                {canManage ? (
                                    <button
                                        type="button"
                                        className="grid size-5 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                                        aria-label={isShared ? `Make ${view.name} private` : `Share ${view.name} with the team`}
                                        disabled={update.isPending}
                                        onClick={() => update.mutate({ id: view.id, shared: !isShared })}
                                    >
                                        {isShared ? <LockIcon className="size-3" /> : <GlobeIcon className="size-3" />}
                                    </button>
                                ) : null}
                                <button type="button" className="grid size-5 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50" aria-label={`Forget the saved view ${view.name}`} onClick={() => forget(view)}>
                                    <XIcon className="size-3" />
                                </button>
                            </span>
                        );
                    })}
                </div>
            ) : null}

            <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : close())}>
                <DialogContent className="sm:max-w-sm">
                    <form
                        className="grid gap-4"
                        onSubmit={(event) => {
                            event.preventDefault();
                            save();
                        }}
                    >
                        <DialogHeader>
                            <DialogTitle>Save these filters</DialogTitle>
                            <DialogDescription>{isMember ? 'Shared views appear for the whole team; a private one stays yours.' : 'Views stay in this browser.'}</DialogDescription>
                        </DialogHeader>
                        <Input autoFocus value={name} maxLength={60} placeholder="For example: My failing jobs" aria-label="Name of the saved view" onChange={(event) => setName(event.target.value)} />
                        {isMember ? (
                            <Field label="Visibility">
                                <label className="flex items-center gap-2 text-sm">
                                    <Checkbox checked={shared} onCheckedChange={(checked) => setShared(checked === true)} aria-label="Share this view with the team" />
                                    Share with the team
                                </label>
                            </Field>
                        ) : null}
                        <p className="text-xs text-muted-foreground">{describeSavedView(draft)}</p>
                        <DialogFooter>
                            <Button type="button" variant="ghost" onClick={close}>Cancel</Button>
                            <Button type="submit" disabled={!name.trim() || create.isPending}>Save</Button>
                        </DialogFooter>
                    </form>
                </DialogContent>
            </Dialog>
        </>
    );
}
