import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CheckIcon, ExternalLinkIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@n0safe-labs/ui/components/shadcn/collapsible';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Field, LoadingButton, Notice, toast } from '@/components/app/kit';
import { invalidateRouters, orpc } from '@/lib/api';
import { ConfigFieldInput, isMissing } from './config-fields';
import type { HostStatus } from './types';

type Connect = NonNullable<HostStatus['connect']>;

/**
 * Connect a bot that already exists, as a short path. The platform plugin says what the steps are; the dashboard
 * only renders them, so any platform gets the same clear flow.
 */
export function ConnectForm({ platform, connect, pluginName, disabled, onConnected }: { platform: string; connect: Connect; pluginName: string; disabled?: boolean; onConnected: (warnings: string[]) => void }) {
    const queryClient = useQueryClient();
    const [values, setValues] = useState<Record<string, string>>({});
    const [open, setOpen] = useState<Record<number, boolean>>({});
    const set = (key: string) => (value: string) => setValues((current) => ({ ...current, [key]: value }));
    const submit = useMutation(
        orpc.codeHost.connectExisting.mutationOptions({
            onSuccess: ({ bot, warnings }) => {
                toast.success(`${bot.name} connected`);
                setValues({});
                void invalidateRouters(queryClient, 'codeHost');
                onConnected(warnings);
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    const missing = isMissing(connect.fields, values);

    // "Find my App": from a name or a link, pre-fill what is public (the id) and point at where the rest is done.
    const [ref, setRef] = useState('');
    const lookup = useMutation(
        orpc.codeHost.lookupExisting.mutationOptions({
            onSuccess: (found) => setValues((current) => ({ ...current, ...found.values })),
            onError: (error) => toast.error(error.message),
        }),
    );
    const find = () => ref.trim() && lookup.mutate({ platform, ref });

    // Steps as the platform declares them; fields in no step follow the last one.
    const declared = connect.groups.length ? connect.groups : [{ title: 'Details', keys: connect.fields.map((field) => field.key), optional: false, description: undefined }];
    const placed = new Set(declared.flatMap((step) => step.keys));
    const strays = connect.fields.filter((field) => !placed.has(field.key));
    const steps = strays.length ? [...declared, { title: 'More', keys: strays.map((field) => field.key), optional: true, description: undefined }] : declared;
    const filled = (keys: string[]) => !isMissing(connect.fields.filter((field) => keys.includes(field.key)), values);

    return (
        <div className="mx-auto grid w-full max-w-3xl gap-4">
            <div className="space-y-1">
                <h2 className="text-lg font-semibold">Use a bot that already exists</h2>
                <p className="text-sm text-muted-foreground">Give this platform access to a {pluginName} bot you (or someone else) already created, or one you are reconnecting after a reset. Nothing is created on {pluginName}.</p>
            </div>

            {steps.map((step, index) => {
                const expanded = !step.optional || Boolean(open[index]);
                const done = filled(step.keys) && !step.optional;
                return (
                    <Collapsible key={step.title} open={expanded} onOpenChange={(next) => setOpen((current) => ({ ...current, [index]: next }))} asChild>
                        <Card>
                            <CardHeader>
                                <div className="flex items-start gap-3">
                                    <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold">{done ? <CheckIcon className="size-3.5" /> : index + 1}</span>
                                    <div className="min-w-0 flex-1">
                                        <CardTitle className="flex items-center gap-2">
                                            {step.title}
                                            {step.optional ? <Badge variant="secondary">Optional</Badge> : null}
                                        </CardTitle>
                                        {step.description ? <CardDescription className="mt-1">{step.description}</CardDescription> : null}
                                    </div>
                                    {step.optional ? (
                                        <CollapsibleTrigger asChild>
                                            <Button type="button" size="sm" variant="ghost">{expanded ? 'Hide' : 'Show'}</Button>
                                        </CollapsibleTrigger>
                                    ) : null}
                                </div>
                            </CardHeader>
                            <CollapsibleContent>
                                <CardContent className="grid gap-4">
                                    {index === 0 && connect.links.length ? (
                                        <div className="flex flex-wrap gap-2">
                                            {connect.links.map((link) => (
                                                <Button key={link.url} asChild>
                                                    <a href={link.url} target="_blank" rel="noreferrer">{link.label}<ExternalLinkIcon /></a>
                                                </Button>
                                            ))}
                                        </div>
                                    ) : null}
                                    {index === 0 && connect.canLookup ? (
                                        <Field label="Find the App (optional shortcut)">
                                            <div className="flex gap-2">
                                                <Input
                                                    value={ref}
                                                    disabled={disabled}
                                                    placeholder="its name, or the address of its GitHub page"
                                                    spellCheck={false}
                                                    aria-label="Find the App"
                                                    onChange={(event) => setRef(event.target.value)}
                                                    onKeyDown={(event) => { if (event.key === 'Enter') find(); }}
                                                />
                                                <LoadingButton type="button" variant="outline" disabled={disabled || !ref.trim()} loading={lookup.isPending} onClick={find}>Find</LoadingButton>
                                            </div>
                                            {lookup.data ? (
                                                <Notice tone={Object.keys(lookup.data.values).length ? 'ok' : 'info'}>
                                                    <span className="block">{lookup.data.summary}</span>
                                                    <span className="mt-1.5 flex flex-wrap gap-x-4">
                                                        {lookup.data.links.map((link) => <a key={link.url} className="underline" href={link.url} target="_blank" rel="noreferrer">{link.label}</a>)}
                                                    </span>
                                                </Notice>
                                            ) : null}
                                        </Field>
                                    ) : null}
                                    {step.keys.map((key) => {
                                        const field = connect.fields.find((entry) => entry.key === key);
                                        return field ? <ConfigFieldInput key={key} field={field} value={values[key] ?? ''} disabled={disabled} onChange={set(key)} /> : null;
                                    })}
                                </CardContent>
                            </CollapsibleContent>
                        </Card>
                    </Collapsible>
                );
            })}

            <Collapsible>
                <CollapsibleTrigger className="text-sm text-muted-foreground underline-offset-4 hover:underline">What the {pluginName} account must be set up with</CollapsibleTrigger>
                <CollapsibleContent>
                    <ol className="mt-2 grid list-decimal gap-1.5 pl-5 text-sm">
                        {connect.instructions.map((step) => <li key={step}>{step}</li>)}
                    </ol>
                </CollapsibleContent>
            </Collapsible>

            {submit.isError ? <Notice tone="err" title={`${pluginName} refused the connection`}>{submit.error.message}</Notice> : null}

            <div className="flex flex-wrap items-center gap-3">
                <LoadingButton size="lg" disabled={disabled || missing} loading={submit.isPending} onClick={() => submit.mutate({ platform, values })}>Connect bot</LoadingButton>
                {missing ? <span className="text-sm text-muted-foreground">Fill in the steps above that are not ticked yet.</span> : null}
            </div>
            <p className="text-xs text-muted-foreground">The credentials are checked with {pluginName} first, then stored encrypted. They are never shown again.</p>
        </div>
    );
}
