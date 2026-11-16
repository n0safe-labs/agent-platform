import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellRingIcon, EyeIcon, SendIcon } from 'lucide-react';
import type { NotificationPreferences as Preferences } from '@agent-platform/api-contracts/modules/notifications';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { EmptyState, LoadingButton, Notice, SelectField, SwitchField, TextField, toast } from '@/components/app/kit';
import { invalidateRouters, orpc } from '@/lib/api';

const EVENT_ROWS: Array<{ key: keyof Preferences['events']; label: string; hint: string }> = [
    { key: 'approvals', label: 'Approvals waiting', hint: 'An agent asked for something only a person can grant.' },
    { key: 'jobFailed', label: 'Job failures', hint: 'A job failed or timed out.' },
    { key: 'reviewDone', label: 'Reviews finished', hint: 'A code review job finished, whatever it found.' },
    { key: 'mentions', label: 'Mentions', hint: 'Someone mentioned the agent in a thread you started.' },
];

const HOURS = Array.from({ length: 24 }, (_unused, hour) => ({ value: hour, label: `${String(hour).padStart(2, '0')}:00 UTC` }));

/**
 * Per-person notification preferences and digest preview. Stored as a document under the signed-in login, so the panel
 * needs no administrator and no migration. Channel availability comes from the server: an absent notifier is shown as
 * unavailable rather than as a switch that silently does nothing.
 */
export function NotificationPreferences() {
    const queryClient = useQueryClient();
    const query = useQuery({ ...orpc.notifications.preferences.queryOptions({ input: {} }), refetchOnWindowFocus: false });
    const [draft, setDraft] = useState<Preferences | null>(null);
    const [previewOpen, setPreviewOpen] = useState(false);

    useEffect(() => {
        if (query.data) setDraft(query.data.preferences);
    }, [query.data]);

    const data = query.data;
    const value = draft ?? data?.preferences ?? null;
    const email = data?.email;
    const webhook = data?.webhook;
    const refresh = () => invalidateRouters(queryClient, 'notifications');

    const save = useMutation({
        mutationFn: (preferences: Preferences) => orpc.notifications.savePreferences.call(preferences),
        onSuccess: (result) => {
            setDraft(result.preferences);
            toast.success('Notification preferences saved');
            void refresh();
        },
        onError: (error) => toast.error(error.message),
    });
    const preview = useQuery({ ...orpc.notifications.digestPreview.queryOptions({ input: {} }), enabled: previewOpen });
    const send = useMutation({
        mutationFn: () => orpc.notifications.sendDigest.call({ force: false }),
        onSuccess: (result) => {
            if (result.deferred) {
                toast.message(result.skipped[0]?.reason ?? 'Deferred by quiet hours');
            } else if (result.delivered.length) {
                toast.success(`Digest sent: ${result.delivered.join(', ')}`);
                if (result.skipped.length) toast.error(result.skipped.map((entry) => `${entry.channel}: ${entry.reason}`).join('; '));
            } else {
                toast.error(result.skipped.map((entry) => `${entry.channel}: ${entry.reason}`).join('; ') || 'Nothing was delivered');
            }
            void refresh();
            void preview.refetch();
        },
        onError: (error) => toast.error(error.message),
    });

    const patch = (change: (current: Preferences) => Preferences) => setDraft((current) => (current ? change(current) : current));
    const setEvent = (key: keyof Preferences['events'], on: boolean) => patch((current) => ({ ...current, events: { ...current.events, [key]: on } }));
    const setChannel = (key: keyof Preferences['channels'], on: boolean) => patch((current) => ({ ...current, channels: { ...current.channels, [key]: on } }));
    const setQuiet = (change: Partial<Preferences['quietHours']>) => patch((current) => ({ ...current, quietHours: { ...current.quietHours, ...change } }));
    const setDigest = (change: Partial<Preferences['digest']>) => patch((current) => ({ ...current, digest: { ...current.digest, ...change } }));

    return (
        <Card>
            <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
                <div>
                    <CardTitle className="flex items-center gap-2">
                        <BellRingIcon className="size-4" /> Notifications
                    </CardTitle>
                    <p className="text-xs text-muted-foreground">What reaches you, where, and when. Only you can change this.</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <Button size="sm" variant="outline" onClick={() => setPreviewOpen((open) => !open)} aria-expanded={previewOpen}>
                        <EyeIcon /> Digest preview
                    </Button>
                    <Button size="sm" variant="outline" disabled={send.isPending} onClick={() => send.mutate()}>
                        <SendIcon /> Send now
                    </Button>
                </div>
            </CardHeader>
            <CardContent className="grid gap-6">
                {query.isLoading ? (
                    <p className="text-sm text-muted-foreground">Loading your preferences…</p>
                ) : query.isError ? (
                    <Notice tone="err" title="Your notification preferences could not be loaded">
                        {query.error instanceof Error ? query.error.message : 'Try again in a moment.'}
                    </Notice>
                ) : !value ? (
                    <EmptyState title="Nothing to configure">Preferences are unavailable right now.</EmptyState>
                ) : (
                    <>
                        <div className="grid gap-6 md:grid-cols-2">
                            <section className="grid content-start gap-3">
                                <h3 className="text-sm font-semibold">Events</h3>
                                {EVENT_ROWS.map((row) => (
                                    <SwitchField key={row.key} checked={value.events[row.key]} onChange={(on) => setEvent(row.key, on)} label={row.label} hint={row.hint} />
                                ))}
                            </section>
                            <section className="grid content-start gap-3">
                                <h3 className="text-sm font-semibold">Channels</h3>
                                <SwitchField checked={value.channels.inApp} onChange={(on) => setChannel('inApp', on)} label="In-app" hint="The notifications feed on the Activity page." />
                                <SwitchField
                                    checked={value.channels.email}
                                    onChange={(on) => setChannel('email', on)}
                                    label="E-mail"
                                    disabled={!email?.available}
                                    hint={email?.available ? `Sent through the ${email.notifier ?? 'configured'} notifier.` : (email?.reason ?? 'No e-mail notifier is available.')}
                                />
                                <SwitchField
                                    checked={value.channels.webhook}
                                    onChange={(on) => setChannel('webhook', on)}
                                    label="Webhook"
                                    disabled={!webhook?.available}
                                    hint={webhook?.available ? 'Digests are posted to the operator webhook, with retries.' : (webhook?.reason ?? 'No webhook is configured.')}
                                />
                            </section>
                        </div>

                        <section className="grid gap-3">
                            <h3 className="text-sm font-semibold">Quiet hours</h3>
                            <SwitchField checked={value.quietHours.enabled} onChange={(on) => setQuiet({ enabled: on })} label="Hold external deliveries" hint="In-app notifications are always kept; e-mail and webhook send later." />
                            <div className="grid gap-3 sm:grid-cols-3">
                                <TextField label="From" value={value.quietHours.start} onChange={(start) => setQuiet({ start })} placeholder="22:00" disabled={!value.quietHours.enabled} />
                                <TextField label="Until" value={value.quietHours.end} onChange={(end) => setQuiet({ end })} placeholder="07:00" disabled={!value.quietHours.enabled} />
                                <TextField
                                    label="Time zone"
                                    value={value.quietHours.timezone}
                                    onChange={(timezone) => setQuiet({ timezone })}
                                    placeholder="Europe/Paris"
                                    disabled={!value.quietHours.enabled}
                                    hint="An IANA name. Times are local to it."
                                />
                            </div>
                        </section>

                        <section className="grid gap-3">
                            <h3 className="text-sm font-semibold">Digest</h3>
                            <SwitchField checked={value.digest.enabled} onChange={(on) => setDigest({ enabled: on })} label="Send a recurring digest" hint="A summary of everything in the events above, on your own schedule." />
                            <div className="grid gap-3 sm:grid-cols-2">
                                <SelectField
                                    label="How often"
                                    value={value.digest.frequency}
                                    options={[
                                        { value: 'daily', label: 'Every day' },
                                        { value: 'weekly', label: 'Every Monday' },
                                    ]}
                                    onChange={(frequency) => frequency && setDigest({ frequency: frequency as Preferences['digest']['frequency'] })}
                                    disabled={!value.digest.enabled}
                                />
                                <SelectField label="At" value={value.digest.hourUtc} options={HOURS} onChange={(hour) => hour !== '' && setDigest({ hourUtc: Number(hour) })} disabled={!value.digest.enabled} />
                            </div>
                        </section>

                        {previewOpen ? (
                            <section className="grid gap-2 rounded-md border p-3">
                                <div className="flex flex-wrap items-center gap-2">
                                    <h3 className="text-sm font-semibold">Digest preview</h3>
                                    {preview.data ? (
                                        <>
                                            <Badge variant="outline">{preview.data.content.counts.approvals} approvals</Badge>
                                            <Badge variant="outline">{preview.data.content.counts.failures} failures</Badge>
                                            <Badge variant="outline">{preview.data.content.counts.reviews} reviews</Badge>
                                            <Badge variant="outline">{preview.data.content.counts.schedules} overdue</Badge>
                                        </>
                                    ) : null}
                                </div>
                                {preview.isLoading ? (
                                    <p className="text-sm text-muted-foreground">Building the digest…</p>
                                ) : preview.isError ? (
                                    <p className="text-sm text-destructive">{preview.error.message}</p>
                                ) : preview.data ? (
                                    <pre className="max-h-80 overflow-auto whitespace-pre-wrap rounded bg-muted/40 p-3 text-xs">{preview.data.content.text}</pre>
                                ) : null}
                            </section>
                        ) : null}

                        <div className="flex flex-wrap items-center gap-2">
                            <LoadingButton loading={save.isPending} size="sm" onClick={() => value && save.mutate(value)}>
                                Save preferences
                            </LoadingButton>
                            <span className="text-xs text-muted-foreground">Digest times are UTC; quiet hours use the time zone above.</span>
                        </div>
                    </>
                )}
            </CardContent>
        </Card>
    );
}
