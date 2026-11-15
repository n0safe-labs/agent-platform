import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { DownloadIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@n0safe-labs/ui/components/shadcn/sheet';
import { ListSkeleton, Notice, StatusBadge, toast } from '@/components/app/kit';
import { orpc } from '@/lib/api';
import { relativeTime } from '@/lib/format';
import { runStatusMeta, runsToCsv } from '@/lib/schedules';

/** What a schedule did each time it was due: started (with the job), skipped, or failed. */
export function HistorySheet({ scheduleId, name, onClose }: { scheduleId: string; name: string; onClose: () => void }) {
    const runs = useQuery(orpc.schedules.runs.queryOptions({ input: { scheduleId, limit: 50 } }));
    const rows = runs.data?.runs ?? [];
    const exportCsv = () => {
        const url = URL.createObjectURL(new Blob([runsToCsv(rows)], { type: 'text/csv' }));
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = 'schedule-history.csv';
        anchor.click();
        URL.revokeObjectURL(url);
        toast.success('CSV exported');
    };
    return (
        <Sheet open onOpenChange={(open) => { if (!open) onClose(); }}>
            <SheetContent className="w-full overflow-y-auto sm:max-w-md">
                <SheetHeader>
                    <SheetTitle>History</SheetTitle>
                    <SheetDescription>{name}</SheetDescription>
                    <Button size="sm" variant="outline" className="w-fit" disabled={!rows.length} onClick={exportCsv}><DownloadIcon />Export CSV</Button>
                </SheetHeader>
                <div className="grid gap-2 px-4 pb-4">
                    {runs.isLoading ? <ListSkeleton rows={4} /> : runs.isError ? (
                        <Notice tone="err" title="Could not load the history">{runs.error.message}</Notice>
                    ) : !runs.data?.runs.length ? (
                        <p className="text-sm text-muted-foreground">It has not run yet.</p>
                    ) : (
                        runs.data.runs.map((run) => {
                            const meta = runStatusMeta(run.status);
                            return (
                                <div key={run.id} className="grid gap-1 rounded-md border p-3 text-sm">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
                                        <span className="text-xs text-muted-foreground" title={new Date(run.at).toLocaleString()}>{relativeTime(run.at)}</span>
                                        {run.jobId ? <Link to="/jobs/$jobId" params={{ jobId: run.jobId }} className="ml-auto text-xs underline underline-offset-4">Open the job</Link> : null}
                                    </div>
                                    {run.message ? <p className="break-words text-xs text-muted-foreground">{run.message}</p> : null}
                                </div>
                            );
                        })
                    )}
                </div>
            </SheetContent>
        </Sheet>
    );
}
