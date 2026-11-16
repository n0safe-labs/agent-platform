import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { SendIcon, WebhookIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { Field, LoadingButton, Notice, StatusBadge, toast } from '@/components/app/kit';
import { orpc } from '@/lib/api';
import { relativeTime } from '@/lib/format';

const EVENTS = [
    { value: 'job.failed', label: 'Job failed' },
    { value: 'approval.requested', label: 'Approval requested' },
    { value: 'review.completed', label: 'Review completed' },
] as const;

type OutboundEvent = (typeof EVENTS)[number]['value'];

/** An outbound webhook that posts a templated JSON or Slack message for the selected events, with retries and a log. */
export function OutboundWebhooks() {
    const queryClient = useQueryClient();
    const query = useQuery({ ...orpc.codeHost.outboundWebhook.queryOptions({ input: {} }), staleTime: 15_000, retry: false });
    const config = query.data?.config ?? null;
    const [url, setUrl] = useState('');
    const [template, setTemplate] = useState<'json' | 'slack'>('json');
    const [events, setEvents] = useState<OutboundEvent[]>(['job.failed']);
    const [secret, setSecret] = useState('');
    // Fill the form once from the saved configuration; later edits stay local until save.
    useEffect(() => {
        if (!config) return;
        setUrl(config.url);
        setTemplate(config.template);
        setEvents(config.events.filter((event): event is OutboundEvent => EVENTS.some((entry) => entry.value === event)));
    }, [config]);
    const refresh = () => queryClient.invalidateQueries({ queryKey: orpc.codeHost.outboundWebhook.queryKey({ input: {} }) });
    const save = useMutation(
        orpc.codeHost.saveOutboundWebhook.mutationOptions({
            onSuccess: (result) => {
                if (result.ok) toast.success('Webhook saved');
                else toast.error(result.message ?? 'The webhook could not be saved');
                void refresh();
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const test = useMutation(
        orpc.codeHost.testOutboundWebhook.mutationOptions({
            onSuccess: (result) => {
                if (result.ok) toast.success(`Delivered after ${result.attempts} attempt(s)`);
                else toast.error(result.message ?? `The endpoint did not accept the message (${result.attempts} attempt(s))`);
                void refresh();
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const toggle = (event: OutboundEvent) => setEvents((current) => (current.includes(event) ? current.filter((entry) => entry !== event) : [...current, event]));
    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><WebhookIcon className="size-4" />Outbound webhook</CardTitle>
                <CardDescription>Post a JSON or Slack message to your own endpoint when a job fails, an approval is requested or a review finishes. Failed attempts are retried, and every delivery is logged.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
                <Field label="Endpoint URL" htmlFor="outbound-url" hint="Public https only; the server signs the body when a secret is set.">
                    <Input id="outbound-url" value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://hooks.example.com/agent" />
                </Field>
                <div className="flex flex-wrap items-end gap-2">
                    <Field label="Template" htmlFor="outbound-template">
                        <select id="outbound-template" className="h-9 rounded-md border bg-background px-2 text-sm" value={template} onChange={(event) => setTemplate(event.target.value as 'json' | 'slack')}>
                            <option value="json">JSON</option>
                            <option value="slack">Slack message</option>
                        </select>
                    </Field>
                    <Field label="Signing secret (optional)" htmlFor="outbound-secret" hint={config?.signed ? 'A secret is already stored; leave empty to keep it.' : undefined}>
                        <Input id="outbound-secret" type="password" className="w-64" value={secret} onChange={(event) => setSecret(event.target.value)} placeholder="Leave empty for no signature" />
                    </Field>
                </div>
                <fieldset className="grid gap-1">
                    <legend className="mb-1 text-xs font-medium text-muted-foreground">Events</legend>
                    {EVENTS.map((event) => (
                        <label key={event.value} className="flex items-center gap-2 text-sm">
                            <input type="checkbox" checked={events.includes(event.value)} onChange={() => toggle(event.value)} />
                            {event.label}
                        </label>
                    ))}
                </fieldset>
                <div className="flex flex-wrap gap-2">
                    <LoadingButton size="sm" loading={save.isPending} disabled={!url.trim() || events.length === 0} onClick={() => save.mutate({ url: url.trim(), template, events, ...(secret.trim() ? { secret: secret.trim() } : {}) })}>
                        Save
                    </LoadingButton>
                    {EVENTS.map((event) => (
                        <LoadingButton key={event.value} size="sm" variant="outline" loading={test.isPending} disabled={!config || !config.events.includes(event.value)} onClick={() => test.mutate({ event: event.value })}>
                            <SendIcon />Test {event.label.toLowerCase()}
                        </LoadingButton>
                    ))}
                </div>
                <p className="text-xs text-muted-foreground">Saving or testing needs an administrator: an outbound webhook makes the server post to an address you choose.</p>
                {query.isLoading ? <Skeleton className="h-16" /> : query.isError ? (
                    <Notice tone="warn" title="Could not read the outbound webhook">{query.error.message}</Notice>
                ) : query.data?.deliveries.length ? (
                    <div className="grid gap-1">
                        <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Delivery log</h3>
                        <ul className="grid gap-1">
                            {query.data.deliveries.map((delivery) => (
                                <li key={delivery.id} className="flex flex-wrap items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs">
                                    <StatusBadge tone={delivery.ok ? 'ok' : 'err'}>{delivery.ok ? 'delivered' : 'failed'}</StatusBadge>
                                    <Badge variant="secondary" className="font-normal">{delivery.event}</Badge>
                                    <span className="min-w-0 flex-1 truncate text-muted-foreground">{delivery.error ?? `HTTP ${delivery.status ?? '—'}`}</span>
                                    <span className="text-muted-foreground">{delivery.attempts} attempt(s)</span>
                                    <span className="text-muted-foreground">{relativeTime(delivery.at)}</span>
                                </li>
                            ))}
                        </ul>
                    </div>
                ) : null}
            </CardContent>
        </Card>
    );
}
