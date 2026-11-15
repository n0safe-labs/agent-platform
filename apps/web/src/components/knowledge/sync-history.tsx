import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { HistoryIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { EmptyState, ListSkeleton, Notice, SelectField, StatusBadge } from '@/components/app/kit';
import { orpc } from '@/lib/api';
import { relativeTime } from '@/lib/format';
import { scopeLabel } from '@/lib/knowledge';
import type { KnowledgeSource } from '@/components/knowledge/source-dialog';

/** Recent sync attempts per source, so a source that keeps failing shows more than its last error. */
export function SyncHistory({ ready, sources }: { ready: boolean; sources: KnowledgeSource[] }) {
    const [sourceId, setSourceId] = useState('');
    const history = useQuery({
        ...orpc.knowledge.syncHistory.queryOptions({ input: { limit: 30, ...(sourceId ? { sourceId } : {}) } }),
        enabled: ready,
    });
    const events = history.data?.events ?? [];
    const choices = sources.filter((source) => source.kind !== 'text');

    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex flex-wrap items-center gap-2">
                    <HistoryIcon className="size-4 text-muted-foreground" />
                    Sync history
                    {events.length ? <Badge variant="secondary">{events.length} recent</Badge> : null}
                </CardTitle>
                <CardDescription>The last 30 attempts, newest first. A successful read clears the source’s error.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4">
                {choices.length ? (
                    <SelectField
                        small
                        label="Source"
                        className="sm:max-w-sm"
                        value={sourceId}
                        options={choices.map((source) => ({ value: source.id, label: source.name }))}
                        clearLabel="Every source"
                        onChange={(next) => setSourceId(next === '' ? '' : String(next))}
                    />
                ) : null}
                {!ready || history.isLoading ? (
                    <ListSkeleton rows={2} />
                ) : history.isError ? (
                    <Notice tone="err" title="Could not load the sync history">{history.error.message}</Notice>
                ) : !events.length ? (
                    <EmptyState icon={<HistoryIcon />} title="No sync attempts yet">
                        Press “Sync now” on a source, or wait for its schedule. Text sources are written by hand, so they are never synced.
                    </EmptyState>
                ) : (
                    <ul className="grid divide-y rounded-md border">
                        {events.map((event) => (
                            <li key={event.id} className="grid gap-1 p-3 text-sm">
                                <div className="flex flex-wrap items-center gap-2">
                                    <StatusBadge tone={event.status === 'ok' ? 'ok' : 'err'}>{event.status === 'ok' ? 'Read' : 'Failed'}</StatusBadge>
                                    <span className="min-w-0 break-words font-medium">{event.sourceName}</span>
                                    <span className="text-xs text-muted-foreground">{scopeLabel(event.scope)} · {relativeTime(event.at)}</span>
                                </div>
                                {event.error ? <p className="break-words text-xs text-destructive">{event.error}</p> : null}
                            </li>
                        ))}
                    </ul>
                )}
            </CardContent>
        </Card>
    );
}
