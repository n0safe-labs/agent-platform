import { useQuery } from '@tanstack/react-query';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { ListSkeleton } from '@/components/app/kit';
import { orpc } from '@/lib/api';
import { relativeTime } from '@/lib/format';
import { describeChange, type SettingView } from '@/lib/settings';

export function AuditPanel({ settings }: { settings: SettingView[] }) {
    const audit = useQuery({ ...orpc.settings.audit.queryOptions({ input: { limit: 30 } }), refetchInterval: 30_000 });
    const entries = audit.data?.entries ?? [];
    return (
        <Card>
            <CardHeader>
                <CardTitle>Recent changes</CardTitle>
                <CardDescription>Who changed which setting, and when.</CardDescription>
            </CardHeader>
            <CardContent>
                {audit.isLoading ? <ListSkeleton rows={3} /> : !entries.length ? <p className="text-sm text-muted-foreground">Nothing has been changed here yet.</p> : (
                    <ul className="grid gap-3">
                        {entries.map((entry) => (
                            <li key={entry.id} className="grid gap-0.5 text-sm">
                                <span className="font-medium">
                                    {entry.label}
                                    {entry.scope !== 'global' ? <span className="font-normal text-muted-foreground"> · {entry.scope}</span> : null}
                                </span>
                                <span className="text-muted-foreground">{describeChange(entry, settings.find((setting) => setting.key === entry.key))}</span>
                                <span className="text-xs text-muted-foreground">{entry.actor} · {relativeTime(entry.at)}</span>
                            </li>
                        ))}
                    </ul>
                )}
            </CardContent>
        </Card>
    );
}
