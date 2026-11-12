import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { InferContractRouterOutputs } from '@orpc/contract';
import type { AppContract } from '@agent-platform/api-contracts';
import { ExternalLinkIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { LoadingButton, Notice, StatusBadge, SwitchField, ConfirmDialog, type Tone, toast } from '@/components/app/kit';
import { emptyValue, isEmpty, PluginFields, type ConfigValue, type FormValues } from './plugin-fields';
import { invalidateRouters, orpc } from '@/lib/api';

export type Plugin = InferContractRouterOutputs<AppContract>['plugins']['list']['plugins'][number];
export type Platform = InferContractRouterOutputs<AppContract>['codeHost']['platforms']['platforms'][number];
export type Readiness = { ready: boolean; detail?: string };
type Values = FormValues;
type Health = { tone: Tone; label: string };

/** A required setting that has no value yet (a secret counts when one is stored or comes from the environment). */
function needsSetup(plugin: Plugin): boolean {
    return plugin.fields.some((field) => {
        if (field.type === 'toggle' || !field.required) return false;
        if (field.type === 'secret') return !plugin.secrets[field.key]?.set;
        return isEmpty(field, plugin.values[field.key] as ConfigValue | undefined);
    });
}

/** One plain word for "can I use this right now?", the same way for every kind of integration. */
export function healthOf(plugin: Plugin, platform?: Platform, readiness?: Readiness): Health {
    if (!plugin.enabled) return { tone: 'plain', label: 'Off' };
    if (plugin.kind === 'platform') {
        if (!platform?.configured) return { tone: 'warn', label: 'Not connected yet' };
        return { tone: 'ok', label: platform.bot ? `Connected as ${platform.bot.handle}` : 'Connected' };
    }
    if (needsSetup(plugin)) return { tone: 'warn', label: 'Needs setup' };
    if (plugin.kind === 'agent-provider') {
        if (!readiness) return { tone: 'plain', label: 'Not tested' };
        return readiness.ready ? { tone: 'ok', label: 'Ready' } : { tone: 'warn', label: 'Not ready' };
    }
    if (plugin.kind === 'harness') return { tone: 'ok', label: 'Enabled' };
    return { tone: 'ok', label: 'Ready to send' };
}

function initialValues(plugin: Plugin): Values {
    const values: Values = {};
    for (const field of plugin.fields) {
        if (field.type === 'secret') continue;
        values[field.key] = (plugin.values[field.key] as ConfigValue | undefined) ?? emptyValue(field);
    }
    return values;
}

export function PluginCard({ plugin, installEnabled, platform, readiness }: { plugin: Plugin; installEnabled: boolean; platform?: Platform; readiness?: Readiness }) {
    const queryClient = useQueryClient();
    const [values, setValues] = useState<Values>(() => initialValues(plugin));
    const [secrets, setSecrets] = useState<Record<string, string>>({});
    const [replacing, setReplacing] = useState<Record<string, boolean>>({});
    // Re-seed when the saved plugin changes (e.g. after a live update from another tab).
    const saved = JSON.stringify(plugin.values);
    useEffect(() => setValues(initialValues(plugin)), [saved]); // eslint-disable-line react-hooks/exhaustive-deps

    const refresh = () => {
        void invalidateRouters(queryClient, 'plugins');
        if (plugin.kind === 'platform') void invalidateRouters(queryClient, 'codeHost');
    };
    // Third-party calls fail with a readable message (bad token, missing permission): show it as is.
    const fail = (error: Error) => toast.error(error.message);
    const configure = useMutation(orpc.plugins.configure.mutationOptions({ onSuccess: () => { toast.success(`${plugin.name} saved`); setSecrets({}); setReplacing({}); refresh(); }, onError: fail }));
    const setEnabled = useMutation(orpc.plugins.setEnabled.mutationOptions({ onSuccess: refresh, onError: fail }));
    const clearSecret = useMutation(orpc.plugins.clearSecret.mutationOptions({ onSuccess: refresh, onError: fail }));
    const check = useMutation(orpc.plugins.check.mutationOptions({ onError: fail }));
    const uninstall = useMutation(orpc.plugins.uninstall.mutationOptions({ onSuccess: () => { toast.success(`${plugin.name} removed`); refresh(); }, onError: fail }));
    const testable = plugin.kind === 'agent-provider' || plugin.kind === 'notifier';

    const dirty = JSON.stringify(values) !== JSON.stringify(initialValues(plugin)) || Object.values(secrets).some(Boolean);
    const missing = plugin.fields.some((field) => field.type !== 'toggle' && field.required && (field.type === 'secret' ? !plugin.secrets[field.key]?.set && !secrets[field.key] : isEmpty(field, values[field.key])));
    const form = plugin.fields.length > 0;
    const health = healthOf(plugin, platform, readiness);
    const isPlatform = plugin.kind === 'platform';
    const removable = plugin.source === 'external' && installEnabled;
    const set = (key: string, value: ConfigValue | null) => setValues((current) => ({ ...current, [key]: value }));

    // What would be saved: an empty text, an unset number or an emptied list clears the setting back to its default (null).
    const body = useMemo(() => {
        const out: Record<string, ConfigValue | null> = {};
        for (const field of plugin.fields) {
            if (field.type === 'secret') continue;
            const value = values[field.key];
            if (value === undefined) continue;
            out[field.key] = typeof value === 'string' && value.trim() === '' ? null : value;
        }
        return out;
    }, [values, plugin.fields]);
    // The server's own rules, asked while the operator edits (after a short pause), so a value is refused here the way it will be on save.
    const [asked, setAsked] = useState(body);
    useEffect(() => {
        const timer = setTimeout(() => setAsked(body), 350);
        return () => clearTimeout(timer);
    }, [body]);
    const validation = useQuery({ ...orpc.plugins.validate.queryOptions({ input: { pluginId: plugin.id, values: asked } }), enabled: form && dirty, placeholderData: (previous) => previous });
    const secretKeys = new Set(plugin.fields.filter((field) => field.type === 'secret').map((field) => field.key));
    // Secrets are not sent for validation, so what is said about them waits for the save.
    const errors: Record<string, string> = {};
    for (const issue of validation.data?.issues ?? []) if (!secretKeys.has(issue.key)) errors[issue.key] = issue.message;
    const invalid = Object.keys(errors).length > 0;

    return (
        <Card id={`plugin-${plugin.id}`} className="scroll-mt-20">
            <CardHeader>
                <CardTitle className="flex flex-wrap items-center gap-2">
                    {plugin.name}
                    <StatusBadge tone={health.tone}>{health.label}</StatusBadge>
                    <Badge variant="outline">v{plugin.version}</Badge>
                    {isPlatform ? plugin.provides.map((capability) => <Badge key={capability} variant="secondary">{capability === 'work-source' ? 'Source of work' : 'Code host'}</Badge>) : null}
                    {plugin.source === 'external' ? <StatusBadge tone="warn">External</StatusBadge> : null}
                    {plugin.homepage ? <a className="inline-flex items-center gap-1 text-xs font-normal text-muted-foreground underline-offset-4 hover:underline" href={plugin.homepage} target="_blank" rel="noreferrer">Docs<ExternalLinkIcon className="size-3" /></a> : null}
                </CardTitle>
                <CardDescription>{plugin.description}</CardDescription>
                <CardAction>
                    <SwitchField checked={plugin.enabled} onChange={(enabled) => setEnabled.mutate({ pluginId: plugin.id, enabled })} disabled={setEnabled.isPending} label={isPlatform ? 'Use this platform' : 'Enabled'} />
                </CardAction>
            </CardHeader>
            <CardContent className="grid gap-4">
                {isPlatform ? (
                    <div className="grid gap-3 text-sm text-muted-foreground">
                        {plugin.provides.includes('work-source') ? <p><strong className="text-foreground">Source of work:</strong> people mention, label or assign the bot here, and it answers here.</p> : null}
                        {plugin.provides.includes('code-host') ? <p><strong className="text-foreground">Code host:</strong> it clones, pushes branches and opens pull requests here.</p> : null}
                        {plugin.dimensions.length ? (
                            <div className="grid gap-1.5">
                                <p><strong className="text-foreground">Groups work by:</strong> settings can be scoped to any of these, in <a className="underline underline-offset-4" href="/scopes">Scoped settings</a>.</p>
                                <div className="flex flex-wrap gap-1.5">
                                    {plugin.dimensions.map((dimension) => <Badge key={dimension.id} variant="secondary" className="font-normal" title={`${dimension.hint} For example ${dimension.example}.`}>{dimension.label}</Badge>)}
                                </div>
                            </div>
                        ) : null}
                        {platform?.warnings.length ? <Notice tone="warn" title="Needs your attention">{platform.warnings.map((warning) => <span key={warning} className="block">{warning}</span>)}</Notice> : null}
                        {plugin.enabled ? (
                            <div>
                                <Button asChild><a href={`/bot?platform=${plugin.id}`}>{platform?.configured ? 'Manage the bot' : 'Set up the bot'}</a></Button>
                            </div>
                        ) : <p>Off until you need it. Turn it on with the switch, then set up its bot.</p>}
                    </div>
                ) : null}
                {plugin.kind === 'agent-provider' && readiness?.detail ? (
                    <Notice tone={readiness.ready ? 'ok' : 'warn'} title={readiness.ready ? 'Ready' : 'Not ready'}>{readiness.detail}</Notice>
                ) : null}
                {form ? (
                    <PluginFields
                        plugin={plugin}
                        values={values}
                        set={set}
                        errors={errors}
                        secrets={secrets}
                        setSecrets={setSecrets}
                        replacing={replacing}
                        setReplacing={setReplacing}
                        onClearSecret={(key) => clearSecret.mutate({ pluginId: plugin.id, key })}
                        clearing={clearSecret.isPending}
                    />
                ) : isPlatform ? null : (
                    <p className="text-sm text-muted-foreground">Nothing to configure.</p>
                )}

                {configure.isError ? <Notice tone="err" title="Could not save">{configure.error.message}</Notice> : null}
                {check.isError ? <Notice tone="err" title="The test failed">{check.error.message}</Notice> : null}
                {check.data ? (
                    <Notice tone={check.data.ready ? 'ok' : 'warn'} title={check.data.ready ? 'Ready' : 'Not ready'}>
                        {check.data.detail}
                        {check.data.models.length ? <span className="mt-1.5 block text-muted-foreground">Models: {check.data.models.slice(0, 12).map((model) => model.label).join(', ')}{check.data.models.length > 12 ? `, +${check.data.models.length - 12} more` : ''}</span> : null}
                    </Notice>
                ) : null}

                {plugin.source === 'external' && !plugin.enabled ? (
                    <Notice tone="warn" title="Installed, not running">This plugin is code you added. Review its settings, then turn it on with the switch above.</Notice>
                ) : null}
            </CardContent>
            {form || testable || removable ? (
                <CardFooter className="flex-wrap gap-2">
                    {form ? (
                        <LoadingButton
                            disabled={!dirty || missing || invalid}
                            loading={configure.isPending}
                            onClick={() => {
                                const out: Record<string, ConfigValue | null> = { ...body };
                                for (const [key, value] of Object.entries(secrets)) if (value) out[key] = value;
                                configure.mutate({ pluginId: plugin.id, values: out });
                            }}
                        >
                            Save
                        </LoadingButton>
                    ) : null}
                    {testable ? <LoadingButton variant="outline" loading={check.isPending} onClick={() => check.mutate({ pluginId: plugin.id })}>{plugin.kind === 'notifier' ? 'Send a test message' : 'Test connection'}</LoadingButton> : null}
                    {removable ? (
                        <ConfirmDialog destructive title={`Remove ${plugin.name}?`} description="Its files are deleted; its saved settings stay, so reinstalling it keeps your configuration. Anything already using it stops working until it is installed again." confirmLabel="Remove plugin" onConfirm={() => uninstall.mutate({ pluginId: plugin.id })}>
                            <Button variant="destructive" disabled={uninstall.isPending}>Remove</Button>
                        </ConfirmDialog>
                    ) : null}
                </CardFooter>
            ) : null}
        </Card>
    );
}
