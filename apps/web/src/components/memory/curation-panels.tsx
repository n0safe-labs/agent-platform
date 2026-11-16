import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangleIcon, ArchiveIcon, CopyIcon, MergeIcon, SparklesIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { ConfirmDialog, ListSkeleton, Notice, toast } from '@/components/app/kit';
import { invalidateRouters, orpc } from '@/lib/api';

const refresh = (queryClient: ReturnType<typeof useQueryClient>) => void invalidateRouters(queryClient, 'orchestrator');

/**
 * Pairs of memories that say the same thing (duplicates) or the opposite thing (contradictions). Nothing changes until a
 * person applies the suggested merge: one memory is created and both originals are archived.
 */
export function ConflictPanel({ ready, isAdmin }: { ready: boolean; isAdmin: boolean }) {
    const queryClient = useQueryClient();
    const query = useQuery({ ...orpc.orchestrator.memoryConflicts.queryOptions({ input: {} }), enabled: ready });
    const create = useMutation(orpc.orchestrator.createMemory.mutationOptions());
    const archive = useMutation(orpc.orchestrator.archiveMemories.mutationOptions());
    const [busy, setBusy] = useState<string | null>(null);
    const pairs = query.data?.pairs ?? [];

    const applyMerge = async (pair: (typeof pairs)[number]) => {
        setBusy(pair.aId + pair.bId);
        try {
            await create.mutateAsync({ ...pair.suggestedMerge, kind: pair.suggestedMerge.kind as 'fact' });
            await archive.mutateAsync({ ids: [pair.aId, pair.bId] });
            toast.success('Merged into one memory; the originals are archived');
            refresh(queryClient);
        } catch (error) {
            toast.error(error instanceof Error ? error.message : 'Could not apply the merge');
        } finally {
            setBusy(null);
        }
    };

    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex flex-wrap items-center gap-2">
                    <CopyIcon className="size-4" aria-hidden="true" />Conflicts
                    {pairs.length ? <Badge variant="secondary">{pairs.length}</Badge> : null}
                </CardTitle>
                <CardDescription>Memories in one scope that say the same thing or contradict each other (always/never, use/avoid). Lexical, so a paraphrase is missed.</CardDescription>
            </CardHeader>
            <CardContent>
                {!ready || query.isLoading ? <ListSkeleton rows={2} /> : query.isError ? (
                    <Notice tone="err" title="Could not check for conflicts">{query.error.message}</Notice>
                ) : !pairs.length ? (
                    <p className="text-sm text-muted-foreground">No duplicate or contradictory memory found.</p>
                ) : (
                    <ul className="grid gap-2">
                        {pairs.map((pair) => (
                            <li key={`${pair.aId}:${pair.bId}`} className="grid gap-1.5 rounded-md border p-2.5 text-sm">
                                <div className="flex flex-wrap items-center gap-2">
                                    <Badge variant={pair.kind === 'contradiction' ? 'destructive' : 'secondary'}>{pair.kind}</Badge>
                                    <span className="min-w-0 flex-1 break-words font-medium">{pair.aTitle} ↔ {pair.bTitle}</span>
                                    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{Math.round(pair.score * 100)}% overlap</span>
                                </div>
                                <p className="text-xs text-muted-foreground">{pair.reason}</p>
                                <p className="rounded bg-muted/40 p-2 text-xs whitespace-pre-wrap break-words">{pair.suggestedMerge.title}{'\n'}{pair.suggestedMerge.body}</p>
                                {isAdmin ? (
                                    <ConfirmDialog
                                        title="Merge these two memories?"
                                        description="One memory with the text above is created and both originals are archived. The originals stay in the list under “Archived”."
                                        confirmLabel="Create merged memory"
                                        onConfirm={() => void applyMerge(pair)}
                                    >
                                        <Button size="sm" variant="outline" className="justify-self-start" disabled={busy !== null}>
                                            <MergeIcon />{busy === pair.aId + pair.bId ? 'Merging…' : 'Apply merge'}
                                        </Button>
                                    </ConfirmDialog>
                                ) : null}
                            </li>
                        ))}
                    </ul>
                )}
            </CardContent>
        </Card>
    );
}

/** Memories worth archiving: the weaker copy of a duplicate, ones unused for 90 days, and ones people voted harmful. */
export function CleanupPanel({ ready, isAdmin }: { ready: boolean; isAdmin: boolean }) {
    const queryClient = useQueryClient();
    const query = useQuery({ ...orpc.orchestrator.memoryCleanup.queryOptions({ input: {} }), enabled: ready });
    const archive = useMutation(orpc.orchestrator.archiveMemories.mutationOptions({ onSuccess: () => refresh(queryClient), onError: (error: Error) => toast.error(error.message) }));
    const [selected, setSelected] = useState<string[] | null>(null);
    const candidates = query.data?.candidates ?? [];
    const counts = query.data?.counts;
    // Every suggestion selected until the person changes the choice.
    const chosen = (selected ?? candidates.map((candidate) => candidate.id)).filter((id) => candidates.some((candidate) => candidate.id === id));

    const toggle = (id: string) => {
        const current = selected ?? candidates.map((candidate) => candidate.id);
        setSelected(current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]);
    };

    const run = async () => {
        try {
            const { archived } = await archive.mutateAsync({ ids: chosen });
            toast.success(`Archived ${archived} memor${archived === 1 ? 'y' : 'ies'}`);
            setSelected(null);
        } catch {
            // The mutation's onError shows the reason.
        }
    };

    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex flex-wrap items-center gap-2">
                    <SparklesIcon className="size-4" aria-hidden="true" />Cleanup suggestions
                    {counts?.total ? <Badge variant="secondary">{counts.total}</Badge> : null}
                </CardTitle>
                <CardDescription>
                    {counts ? `${counts.duplicate} duplicate · ${counts.stale} stale · ${counts['low-value']} low-value. ` : ''}
                    Archiving keeps a memory but stops offering it to runs; it can be restored.
                </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
                {!ready || query.isLoading ? <ListSkeleton rows={2} /> : query.isError ? (
                    <Notice tone="err" title="Could not build the cleanup list">{query.error.message}</Notice>
                ) : !candidates.length ? (
                    <p className="text-sm text-muted-foreground">Nothing worth archiving right now.</p>
                ) : (
                    <>
                        <ul className="grid max-h-80 gap-1.5 overflow-y-auto scrollbar-thin">
                            {candidates.map((candidate) => (
                                <li key={candidate.id} className="flex items-start gap-2 rounded-md border px-2.5 py-2 text-sm">
                                    <input
                                        type="checkbox"
                                        className="mt-0.5 size-4 shrink-0 accent-primary"
                                        checked={chosen.includes(candidate.id)}
                                        onChange={() => toggle(candidate.id)}
                                        aria-label={`Select “${candidate.title}” to archive`}
                                        disabled={!isAdmin}
                                    />
                                    <div className="min-w-0 flex-1">
                                        <p className="flex flex-wrap items-center gap-1.5">
                                            <span className="min-w-0 break-words font-medium">{candidate.title}</span>
                                            {candidate.reasons.map((reason) => <Badge key={reason} variant="outline">{reason}</Badge>)}
                                        </p>
                                        <p className="text-xs text-muted-foreground">{candidate.detail.join(' ')}</p>
                                    </div>
                                </li>
                            ))}
                        </ul>
                        {isAdmin ? (
                            <ConfirmDialog
                                title={`Archive ${chosen.length} memor${chosen.length === 1 ? 'y' : 'ies'}?`}
                                description="Archived memories are no longer offered to runs. They stay in the list under “Archived” and can be restored."
                                confirmLabel="Archive"
                                onConfirm={() => void run()}
                            >
                                <Button size="sm" className="justify-self-start" disabled={!chosen.length || archive.isPending}>
                                    <ArchiveIcon />Archive selected ({chosen.length})
                                </Button>
                            </ConfirmDialog>
                        ) : (
                            <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><AlertTriangleIcon className="size-3.5" aria-hidden="true" />An administrator can archive these.</p>
                        )}
                    </>
                )}
            </CardContent>
        </Card>
    );
}
