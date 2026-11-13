import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ExternalLinkIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@n0safe-labs/ui/components/shadcn/sheet';
import { ConfirmDialog, LoadingButton, Notice, StatusBadge, SwitchField, toast } from '@/components/app/kit';
import { emptyValue, PluginFields, type ConfigValue, type FormValues } from './plugin-fields';
import type { CheckResult, Platform, Plugin, Readiness } from './plugin-card';
import { agentCapabilities, missingSettings, statusOf, whatItGives } from '@/lib/integrations';
import { invalidateRouters, orpc } from '@/lib/api';

function initialValues(plugin: Plugin): FormValues {
    const values: FormValues = {};
    for (const field of plugin.fields) {
        if (field.type === 'secret') continue;
        values[field.key] = (plugin.values[field.key] as ConfigValue | undefined) ?? emptyValue(field);
    }
    return values;
}

const ACCESS_TONE = { read: 'info', write: 'warn', run: 'plain' } as const;

/** Configuration of one integration, in a side sheet: what it gives agents, its settings by group, a health check, removal. */
export function IntegrationSheet({ plugin, open, onOpenChange, platform, readiness, check, onChecked, installEnabled }: {
    plugin: Plugin;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    platform?: Platform;
    readiness?: Readiness;
    check?: CheckResult;
    onChecked: (result: CheckResult) => void;
    installEnabled: boolean;
}) {
    return (
        <Sheet open={open} onOpenChange={onOpenChange}>
            <SheetContent side="right" className="w-full gap-0 overflow-y-auto sm:max-w-xl">
                {open ? <SheetBody plugin={plugin} platform={platform} readiness={readiness} check={check} onChecked={onChecked} installEnabled={installEnabled} onClose={() => onOpenChange(false)} /> : null}
            </SheetContent>
        </Sheet>
    );
}

function SheetBody({ plugin, platform, readiness, check, onChecked, installEnabled, onClose }: { plugin: Plugin; platform?: Platform; readiness?: Readiness; check?: CheckResult; onChecked: (result: CheckResult) => void; installEnabled: boolean; onClose: () => void }) {
    const queryClient = useQueryClient();
    const [values, setValues] = useState<FormValues>(() => initialValues(plugin));
    const [secrets, setSecrets] = useState<Record<string, string>>({});
    const [replacing, setReplacing] = useState<Record<string, boolean>>({});
    const saved = JSON.stringify(plugin.values);
    useEffect(() => setValues(initialValues(plugin)), [saved]); // eslint-disable-line react-hooks/exhaustive-deps

    const isPlatform = plugin.kind === 'platform';
    const refresh = () => {
        void invalidateRouters(queryClient, 'plugins');
        if (isPlatform) void invalidateRouters(queryClient, 'codeHost');
    };
    const fail = (error: Error) => toast.error(error.message);
    const configure = useMutation(orpc.plugins.configure.mutationOptions({ onSuccess: () => { toast.success(`${plugin.name} saved`); setSecrets({}); setReplacing({}); refresh(); }, onError: fail }));
    const setEnabled = useMutation(orpc.plugins.setEnabled.mutationOptions({ onSuccess: refresh, onError: fail }));
    const clearSecret = useMutation(orpc.plugins.clearSecret.mutationOptions({ onSuccess: refresh, onError: fail }));
    const runCheck = useMutation(orpc.plugins.check.mutationOptions({ onSuccess: onChecked, onError: fail }));
    const uninstall = useMutation(orpc.plugins.uninstall.mutationOptions({ onSuccess: () => { toast.success(`${plugin.name} removed`); refresh(); onClose(); }, onError: fail }));
    const platformStatus = useQuery({ ...orpc.codeHost.platforms.queryOptions({ input: {} }), enabled: false });
    const testable = plugin.kind === 'agent-provider' || plugin.kind === 'notifier';

    const dirty = JSON.stringify(values) !== JSON.stringify(initialValues(plugin)) || Object.values(secrets).some(Boolean);
    const stillMissing = plugin.fields.some((field) => field.type !== 'toggle' && 'required' in field && field.required && (field.type === 'secret' ? !plugin.secrets[field.key]?.set && !secrets[field.key] : (() => { const v = values[field.key]; return v === null || v === undefined || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.length === 0); })()));
    const status = statusOf(plugin, { platform, readiness, check });
    const gives = agentCapabilities(plugin);
    const removable = plugin.source === 'external' && installEnabled;
    const set = (key: string, value: ConfigValue | null) => setValues((current) => ({ ...current, [key]: value }));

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
    // The server's own rules, asked while the operator edits, so a value is refused here the way it will be on save.
    const [asked, setAsked] = useState(body);
    useEffect(() => {
        const timer = setTimeout(() => setAsked(body), 350);
        return () => clearTimeout(timer);
    }, [body]);
    const form = plugin.fields.length > 0;
    const validation = useQuery({ ...orpc.plugins.validate.queryOptions({ input: { pluginId: plugin.id, values: asked } }), enabled: form && dirty, placeholderData: (previous) => previous });
    const secretKeys = new Set(plugin.fields.filter((field) => field.type === 'secret').map((field) => field.key));
    const errors: Record<string, string> = {};
    for (const issue of validation.data?.issues ?? []) if (!secretKeys.has(issue.key)) errors[issue.key] = issue.message;
    const invalid = Object.keys(errors).length > 0;

    const [platformChecked, setPlatformChecked] = useState(false);
    const missingNow = missingSettings(plugin);

    return (
        <>
            <SheetHeader className="border-b">
                <SheetTitle className="flex flex-wrap items-center gap-2">
                    {plugin.name}
                    <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
                </SheetTitle>
                <SheetDescription>{plugin.description || whatItGives(plugin)}</SheetDescription>
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <Badge variant="outline">v{plugin.version}</Badge>
                    {plugin.source === 'external' ? <StatusBadge tone="warn">External plugin</StatusBadge> : <span>Built in</span>}
                    {plugin.homepage ? <a className="inline-flex items-center gap-1 underline-offset-4 hover:underline" href={plugin.homepage} target="_blank" rel="noreferrer">Documentation<ExternalLinkIcon className="size-3" /></a> : null}
                </div>
            </SheetHeader>

            <div className="grid gap-6 p-4">
                <SwitchField checked={plugin.enabled} onChange={(enabled) => setEnabled.mutate({ pluginId: plugin.id, enabled })} disabled={setEnabled.isPending} label={plugin.enabled ? 'On' : 'Off'} hint={plugin.enabled ? 'Turn off to stop using it. Settings are kept.' : 'Nothing uses it until it is turned on.'} />

                {plugin.source === 'external' && !plugin.enabled ? <Notice tone="warn" title="Installed, not running">This plugin is code you added. Review its settings, then turn it on.</Notice> : null}

                <section className="grid gap-2">
                    <h3 className="text-sm font-medium">What it gives agents</h3>
                    <p className="text-sm text-muted-foreground">{whatItGives(plugin)}</p>
                    <div className="flex flex-wrap gap-1.5">
                        {gives.map((capability) => <StatusBadge key={capability.label} tone={ACCESS_TONE[capability.access]}>{capability.label}</StatusBadge>)}
                    </div>
                    {isPlatform && plugin.dimensions.length ? (
                        <p className="text-xs text-muted-foreground">Work can be grouped by {plugin.dimensions.map((dimension) => dimension.label.toLowerCase()).join(', ')}; scope settings to any of them under <Link to="/scopes" className="underline underline-offset-4">Project rules</Link>.</p>
                    ) : null}
                </section>

                {isPlatform && plugin.enabled ? (
                    <section className="grid gap-2">
                        <h3 className="text-sm font-medium">Bot account</h3>
                        {platform?.warnings.length ? <Notice tone="warn" title="Needs your attention">{platform.warnings.map((warning) => <span key={warning} className="block">{warning}</span>)}</Notice> : null}
                        <div><Button asChild><Link to="/bot" search={{ platform: plugin.id } as never}>{platform?.configured ? 'Manage the bot' : 'Set up the bot'}</Link></Button></div>
                    </section>
                ) : null}

                {form ? (
                    <section className="grid gap-2">
                        <h3 className="text-sm font-medium">Settings</h3>
                        <PluginFields plugin={plugin} values={values} set={set} errors={errors} secrets={secrets} setSecrets={setSecrets} replacing={replacing} setReplacing={setReplacing} onClearSecret={(key) => clearSecret.mutate({ pluginId: plugin.id, key })} clearing={clearSecret.isPending} />
                        {configure.isError ? <Notice tone="err" title="Could not save">{configure.error.message}</Notice> : null}
                    </section>
                ) : (
                    <p className="text-sm text-muted-foreground">There is nothing to configure: turning it on is enough.</p>
                )}

                <section className="grid gap-2">
                    <h3 className="text-sm font-medium">Health check</h3>
                    <div className="flex flex-wrap items-center gap-2">
                        {testable ? (
                            <LoadingButton variant="outline" loading={runCheck.isPending} disabled={!plugin.enabled || dirty} onClick={() => runCheck.mutate({ pluginId: plugin.id })}>
                                {plugin.kind === 'notifier' ? 'Send a test message' : 'Test connection'}
                            </LoadingButton>
                        ) : (
                            <LoadingButton variant="outline" loading={platformStatus.isFetching} disabled={!plugin.enabled || dirty} onClick={() => { setPlatformChecked(true); void platformStatus.refetch(); refresh(); }}>
                                Check configuration
                            </LoadingButton>
                        )}
                        {dirty && testable ? <span className="text-xs text-muted-foreground">Save first: the test uses saved settings.</span> : null}
                        {!plugin.enabled ? <span className="text-xs text-muted-foreground">Turn it on to check it.</span> : null}
                    </div>
                    {runCheck.isError ? <Notice tone="err" title="The test failed">{runCheck.error.message}</Notice> : null}
                    {testable && check ? (
                        <Notice tone={check.ready ? 'ok' : 'err'} title={check.ready ? 'Healthy' : 'Not ready'}>
                            {check.detail}
                            {check.models.length ? <span className="mt-1.5 block text-muted-foreground">Models: {check.models.slice(0, 12).map((model) => model.label).join(', ')}{check.models.length > 12 ? `, +${check.models.length - 12} more` : ''}</span> : null}
                        </Notice>
                    ) : null}
                    {!testable && platformChecked ? (
                        <Notice tone={status.tone === 'ok' ? 'ok' : 'warn'} title={status.state === 'healthy' ? 'Healthy' : 'Needs attention'}>
                            {status.state === 'healthy' ? (status.detail ?? 'All required settings are filled and the connection is configured.') : missingNow.length ? `Missing: ${missingNow.join(', ')}.` : status.label}
                        </Notice>
                    ) : null}
                </section>

                {removable ? (
                    <section className="grid gap-2 border-t pt-4">
                        <h3 className="text-sm font-medium">Remove</h3>
                        <p className="text-sm text-muted-foreground">Deletes the plugin's files. Saved settings stay, so reinstalling keeps your configuration.</p>
                        <div>
                            <ConfirmDialog destructive title={`Remove ${plugin.name}?`} description="Anything already using it stops working until it is installed again." confirmLabel="Remove plugin" onConfirm={() => uninstall.mutate({ pluginId: plugin.id })}>
                                <Button variant="destructive" disabled={uninstall.isPending}>Remove plugin</Button>
                            </ConfirmDialog>
                        </div>
                    </section>
                ) : null}
            </div>

            {form ? (
                <SheetFooter className="sticky bottom-0 border-t bg-background">
                    <LoadingButton
                        disabled={!dirty || stillMissing || invalid}
                        loading={configure.isPending}
                        onClick={() => {
                            const out: Record<string, ConfigValue | null> = { ...body };
                            for (const [key, value] of Object.entries(secrets)) if (value) out[key] = value;
                            configure.mutate({ pluginId: plugin.id, values: out });
                        }}
                    >
                        Save settings
                    </LoadingButton>
                </SheetFooter>
            ) : null}
        </>
    );
}
