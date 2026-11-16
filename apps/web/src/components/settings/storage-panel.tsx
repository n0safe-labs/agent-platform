import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ContractRouterClient } from '@orpc/contract';
import { createTanstackQueryUtils } from '@orpc/tanstack-query';
import { DatabaseIcon, DownloadIcon, HardDriveIcon, Trash2Icon, UploadIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { ConfirmDialog, Field, ListSkeleton, LoadingButton, Notice, SwitchField, toast } from '@/components/app/kit';
import type { retentionContract } from '@agent-platform/api-contracts/modules/retention';
import type { ConfigurationDocument, platformExportContract } from '@agent-platform/api-contracts/modules/platform-export';
import { client, invalidateRouters } from '@/lib/api';
import { relativeTime } from '@/lib/format';
import { downloadText } from '@/lib/studio';

/**
 * The two contracts are registered on the API by the app shell; typing them from their own modules keeps this feature
 * compiling before that barrel change lands. Calls use the same oRPC link as the rest of the dashboard.
 */
const retentionApi = createTanstackQueryUtils((client as unknown as ContractRouterClient<{ retention: typeof retentionContract }>).retention);
const configurationApi = createTanstackQueryUtils((client as unknown as ContractRouterClient<{ platformExport: typeof platformExportContract }>).platformExport);

const bytesLabel = (value: number | null): string => {
    if (value === null) return '—';
    if (value < 1024) return `${value} B`;
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
    return `${(value / 1024 / 1024).toFixed(1)} MB`;
};

const show = (value: unknown): string => {
    if (value === undefined) return '(absent)';
    const text = JSON.stringify(value);
    return text.length > 60 ? `${text.slice(0, 60)}…` : text;
};

/** Storage: retention policies, honest usage counts, a dry-run-first cleanup, and the configuration export/import. */
export function StoragePanel({ canWrite }: { canWrite: boolean }) {
    const queryClient = useQueryClient();
    const overview = useQuery({ ...retentionApi.overview.queryOptions({ input: {} }), refetchOnWindowFocus: true });
    const [draft, setDraft] = useState<Record<string, { days: number; minKeep: number }>>({});
    const [savingKind, setSavingKind] = useState<string | null>(null);
    const [dryRun, setDryRun] = useState(true);

    useEffect(() => {
        if (!overview.data) return;
        // Fill rows once; a background refetch must not overwrite what someone is typing.
        setDraft((current) => Object.fromEntries(overview.data.policies.map((policy) => [policy.kind, current[policy.kind] ?? { days: policy.days, minKeep: policy.minKeep }])));
    }, [overview.data]);

    const save = useMutation(
        retentionApi.setPolicy.mutationOptions({
            onMutate: (input) => setSavingKind(input.kind),
            onSuccess: (result) => {
                toast.success(`${result.policy.label} kept for ${result.policy.days} days`);
                setDraft((current) => ({ ...current, [result.policy.kind]: { days: result.policy.days, minKeep: result.policy.minKeep } }));
                void queryClient.invalidateQueries({ queryKey: retentionApi.overview.queryKey({ input: {} }) });
            },
            onError: (error) => toast.error(error.message),
            onSettled: () => setSavingKind(null),
        }),
    );
    const cleanup = useMutation(
        retentionApi.cleanup.mutationOptions({
            onSuccess: (result) => {
                toast.success(result.result.dryRun ? 'Dry run finished: nothing was removed' : `Removed ${result.result.totals.deleted} item(s)`);
                void queryClient.invalidateQueries({ queryKey: retentionApi.overview.queryKey({ input: {} }) });
            },
            onError: (error) => toast.error(error.message),
        }),
    );

    const download = useMutation({
        mutationFn: () => configurationApi.document.call({}),
        onSuccess: (result) => {
            const { document } = result;
            downloadText(`agent-platform-configuration-${document.generatedAt.slice(0, 10)}.json`, JSON.stringify(document, null, 2), 'application/json;charset=utf-8');
            toast.success(`Configuration exported: ${document.sections.reduce((sum, section) => sum + section.count, 0)} items, ${document.redaction.redacted.length} secret field(s) withheld`);
        },
        onError: (error) => toast.error(error instanceof Error ? error.message : 'Could not export the configuration'),
    });

    const usage = new Map((overview.data?.usage ?? []).map((entry) => [entry.kind, entry]));
    const result = cleanup.data?.result ?? overview.data?.lastRun ?? null;

    const patch = (kind: string, values: Partial<{ days: number; minKeep: number }>) =>
        setDraft((current) => ({ ...current, [kind]: { ...(current[kind] ?? { days: 0, minKeep: 0 }), ...values } }));

    return (
        <div className="grid gap-6">
            <Card>
                <CardHeader>
                    <CardTitle className="flex items-center gap-2"><HardDriveIcon className="size-4" /> Retention</CardTitle>
                    <CardDescription>
                        How long each kind of data is kept. Policies live with the platform settings, so nothing here needs a migration. Failures are
                        kept 30 days longer than other finished jobs, the audit trail never drops inside its floor, and an active job is never removed.
                    </CardDescription>
                </CardHeader>
                <CardContent className="grid gap-4">
                    {overview.isLoading ? <ListSkeleton rows={4} /> : overview.isError || !overview.data ? (
                        <Notice tone="err" title="Could not load the retention state">{overview.error instanceof Error ? overview.error.message : 'Try again in a moment.'}</Notice>
                    ) : (
                        <div className="overflow-x-auto">
                            <table className="w-full min-w-[52rem] border-separate border-spacing-y-1 text-sm">
                                <thead>
                                    <tr className="text-left text-xs text-muted-foreground">
                                        <th scope="col" className="px-2 font-medium">Data</th>
                                        <th scope="col" className="px-2 font-medium">Keep (days)</th>
                                        <th scope="col" className="px-2 font-medium">Min-keep (rows)</th>
                                        <th scope="col" className="px-2 font-medium">Total</th>
                                        <th scope="col" className="px-2 font-medium">Eligible</th>
                                        <th scope="col" className="px-2 font-medium">Protected</th>
                                        <th scope="col" className="px-2 font-medium">Next pass</th>
                                        <th scope="col" className="px-2 font-medium">Size</th>
                                        <th scope="col" className="px-2" />
                                    </tr>
                                </thead>
                                <tbody>
                                    {overview.data.policies.map((policy) => {
                                        const measured = usage.get(policy.kind);
                                        const current = draft[policy.kind] ?? { days: policy.days, minKeep: policy.minKeep };
                                        const changed = current.days !== policy.days || current.minKeep !== policy.minKeep;
                                        return (
                                            <tr key={policy.kind} className="rounded-md bg-muted/30 align-top">
                                                <td className="px-2 py-2">
                                                    <span className="font-medium">{policy.label}</span>
                                                    <p className="max-w-[26ch] text-xs text-muted-foreground">{policy.description}</p>
                                                    {policy.floorDays ? <p className="text-xs text-amber-600 dark:text-amber-400">Never below {policy.floorDays} days.</p> : null}
                                                </td>
                                                <td className="px-2 py-2">
                                                    <Input
                                                        type="number"
                                                        aria-label={`${policy.label}: days to keep`}
                                                        min={policy.minDays}
                                                        max={policy.maxDays}
                                                        value={current.days}
                                                        disabled={!canWrite}
                                                        className="w-24"
                                                        onChange={(event) => patch(policy.kind, { days: Number(event.target.value) })}
                                                    />
                                                    <p className="text-xs text-muted-foreground">default {policy.defaultDays}</p>
                                                </td>
                                                <td className="px-2 py-2">
                                                    <Input
                                                        type="number"
                                                        aria-label={`${policy.label}: newest rows to always keep`}
                                                        min={0}
                                                        max={policy.maxMinKeep}
                                                        value={current.minKeep}
                                                        disabled={!canWrite}
                                                        className="w-28"
                                                        onChange={(event) => patch(policy.kind, { minKeep: Number(event.target.value) })}
                                                    />
                                                    <p className="text-xs text-muted-foreground">default {policy.defaultMinKeep}</p>
                                                </td>
                                                <td className="px-2 py-2 tabular-nums">{measured?.total ?? '—'}</td>
                                                <td className="px-2 py-2 tabular-nums">{measured?.eligible ?? '—'}</td>
                                                <td className="px-2 py-2 tabular-nums">{measured?.protectedByMinKeep ?? '—'}</td>
                                                <td className="px-2 py-2 tabular-nums">{measured?.deletable ?? '—'}</td>
                                                <td className="px-2 py-2 tabular-nums" title={measured?.note ?? undefined}>{bytesLabel(measured?.bytes ?? null)}</td>
                                                <td className="px-2 py-2">
                                                    <LoadingButton
                                                        size="sm"
                                                        variant="outline"
                                                        loading={savingKind === policy.kind}
                                                        disabled={!canWrite || !changed}
                                                        onClick={() => save.mutate({ kind: policy.kind, days: current.days, minKeep: current.minKeep })}
                                                    >
                                                        Save
                                                    </LoadingButton>
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                            <p className="mt-2 text-xs text-muted-foreground">
                                Counts are exact. Sizes are only measured on disk for artifacts (next batch); the other kinds have no byte count here. A cleanup
                                removes one batch of {overview.data.batchSize} per kind, so run it again for more.
                            </p>
                        </div>
                    )}
                </CardContent>
            </Card>

            <Card>
                <CardHeader>
                    <CardTitle className="flex items-center gap-2"><Trash2Icon className="size-4" /> Clean up</CardTitle>
                    <CardDescription>
                        Run the retention pass now. It is a dry run unless you turn that off, and even then it only removes what is past its window.
                        There is no background schedule: nothing is deleted until someone runs it.
                    </CardDescription>
                </CardHeader>
                <CardContent className="grid gap-4">
                    <SwitchField checked={dryRun} onChange={setDryRun} label="Dry run" hint="Report what would be removed without deleting anything." disabled={!canWrite} />
                    <div className="flex flex-wrap items-center gap-2">
                        {dryRun ? (
                            <LoadingButton loading={cleanup.isPending} disabled={!canWrite} onClick={() => cleanup.mutate({ dryRun: true })}>
                                Preview the cleanup
                            </LoadingButton>
                        ) : (
                            <ConfirmDialog
                                title="Delete data past its retention?"
                                description="Finished jobs, their events and artifact files may be removed. Active jobs, pending approvals and the audit floor are always protected. This cannot be undone."
                                confirmLabel="Delete now"
                                destructive
                                onConfirm={() => cleanup.mutate({ dryRun: false })}
                            >
                                <Button variant="destructive" disabled={!canWrite || cleanup.isPending}>Clean up now</Button>
                            </ConfirmDialog>
                        )}
                        {result ? <span className="text-xs text-muted-foreground">Last: {relativeTime(result.finishedAt)}</span> : null}
                    </div>
                    {result ? (
                        <Notice tone={result.dryRun ? 'info' : 'warn'} title={result.summary}>
                            <ul className="grid gap-1">
                                {result.kinds.map((entry) => (
                                    <li key={entry.kind} className="flex flex-wrap items-baseline gap-2">
                                        <span className="font-medium">{entry.label}</span>
                                        <span className="text-muted-foreground">
                                            {result.dryRun ? `${entry.eligible} eligible, ${entry.protectedByMinKeep} protected` : `${entry.deleted} removed of ${entry.eligible} eligible`}
                                            {entry.bytesFreed ? ` · ${bytesLabel(entry.bytesFreed)}` : ''}
                                        </span>
                                        {entry.note ? <span className="text-xs text-muted-foreground">{entry.note}</span> : null}
                                    </li>
                                ))}
                            </ul>
                        </Notice>
                    ) : null}
                </CardContent>
            </Card>

            <Card>
                <CardHeader>
                    <CardTitle className="flex items-center gap-2"><DatabaseIcon className="size-4" /> Configuration export &amp; import</CardTitle>
                    <CardDescription>
                        A versioned JSON snapshot of projects, bindings, policies, schedules, automations, actions, knowledge metadata and effective settings.
                        Secret-looking fields are removed before the file is written. Import previews every change first; only bindings, schedules, actions,
                        knowledge sources and stored settings are ever written.
                    </CardDescription>
                </CardHeader>
                <CardContent className="flex flex-wrap items-center gap-2">
                    <LoadingButton variant="outline" loading={download.isPending} onClick={() => download.mutate()}>
                        <DownloadIcon /> Download configuration
                    </LoadingButton>
                    <ImportDialog canWrite={canWrite} onApplied={() => void invalidateRouters(queryClient, 'settings', 'retention', 'platformExport')} />
                </CardContent>
            </Card>
        </div>
    );
}

function ImportDialog({ canWrite, onApplied }: { canWrite: boolean; onApplied: () => void }) {
    const [open, setOpen] = useState(false);
    const [document, setDocument] = useState<ConfigurationDocument | null>(null);
    const [fileName, setFileName] = useState<string | null>(null);
    const [problem, setProblem] = useState<string | null>(null);
    const [confirmed, setConfirmed] = useState(false);

    const preview = useMutation(configurationApi.preview.mutationOptions({ onError: (error) => setProblem(error.message) }));
    const apply = useMutation(
        configurationApi.apply.mutationOptions({
            onSuccess: (outcome) => {
                toast.success(`Import applied: ${outcome.applied.created} created, ${outcome.applied.updated} updated, ${outcome.applied.skipped} skipped`);
                onApplied();
                setOpen(false);
                setDocument(null);
                setFileName(null);
                setConfirmed(false);
            },
            onError: (error) => setProblem(error.message),
        }),
    );

    const reset = () => {
        setDocument(null);
        setFileName(null);
        setProblem(null);
        setConfirmed(false);
        preview.reset();
        apply.reset();
    };

    const onFile = async (file: File | undefined) => {
        if (!file) return;
        setProblem(null);
        preview.reset();
        apply.reset();
        try {
            const parsed = JSON.parse(await file.text()) as ConfigurationDocument;
            if (!parsed || typeof parsed.schemaVersion !== 'number' || !Array.isArray(parsed.sections)) throw new Error('This file is not a configuration export.');
            setDocument(parsed);
            setFileName(file.name);
        } catch (error) {
            setDocument(null);
            setFileName(null);
            setProblem(error instanceof Error ? error.message : 'Could not read that file.');
        }
    };

    const plan = preview.data?.plan ?? null;
    const importable = plan?.sections.filter((section) => section.importable) ?? [];

    return (
        <Dialog
            open={open}
            onOpenChange={(next) => {
                setOpen(next);
                if (!next) reset();
            }}
        >
            <Button variant="outline" onClick={() => setOpen(true)}>
                <UploadIcon /> Import configuration
            </Button>
            <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>Import configuration</DialogTitle>
                    <DialogDescription>
                        Pick a file exported by this server (or a compatible one), preview every change, then confirm. Unknown schema versions are refused and
                        secrets are never imported.
                    </DialogDescription>
                </DialogHeader>

                <div className="grid gap-4">
                    <Field label="Configuration file" hint="JSON, as downloaded from this panel.">
                        <Input type="file" accept="application/json,.json" onChange={(event) => void onFile(event.target.files?.[0])} />
                    </Field>
                    {fileName ? <p className="text-xs text-muted-foreground">Reading {fileName}</p> : null}
                    {problem ? <Notice tone="err" title="That import cannot run">{problem}</Notice> : null}
                    {document ? <p className="text-xs text-muted-foreground">Schema version {document.schemaVersion} · exported {relativeTime(document.generatedAt)}</p> : null}

                    {document ? (
                        <div className="flex flex-wrap items-center gap-2">
                            <LoadingButton variant="outline" loading={preview.isPending} onClick={() => preview.mutate({ document })}>
                                Preview changes
                            </LoadingButton>
                            {plan ? (
                                <span className="text-xs text-muted-foreground">
                                    {plan.totals.create} to create · {plan.totals.update} to update · {plan.totals.skip} to skip
                                </span>
                            ) : null}
                        </div>
                    ) : null}

                    {plan ? (
                        <div className="grid gap-3">
                            {plan.redaction.redacted.length ? (
                                <Notice tone="warn" title={`${plan.redaction.redacted.length} secret field(s) withheld`}>
                                    <p className="break-all text-xs">{plan.redaction.redacted.slice(0, 20).join(', ')}{plan.redaction.redacted.length > 20 ? '…' : ''}</p>
                                </Notice>
                            ) : null}
                            {plan.sections.map((section) => (
                                <div key={section.name} className="rounded-md border p-3">
                                    <div className="flex flex-wrap items-baseline gap-2">
                                        <span className="font-medium">{section.label}</span>
                                        {section.importable ? (
                                            <span className="text-xs text-muted-foreground">
                                                {section.counts.create} create · {section.counts.update} update · {section.counts.skip} skip
                                            </span>
                                        ) : <Badge variant="secondary">review only</Badge>}
                                    </div>
                                    {section.note ? <p className="mt-1 text-xs text-muted-foreground">{section.note}</p> : null}
                                    <ul className="mt-2 grid gap-1">
                                        {section.items.slice(0, 8).map((entry) => (
                                            <li key={`${section.name}:${entry.key}`} className="text-xs">
                                                <span className="mr-2 font-mono">{entry.key}</span>
                                                <Badge variant={entry.action === 'create' ? 'default' : entry.action === 'update' ? 'secondary' : 'outline'}>{entry.action}</Badge>
                                                {entry.reason ? <span className="ml-2 text-muted-foreground">{entry.reason}</span> : null}
                                                {entry.changes.length ? (
                                                    <span className="ml-2 text-muted-foreground">
                                                        {entry.changes.map((change) => `${change.field}: ${show(change.from)} → ${show(change.to)}`).join('; ')}
                                                    </span>
                                                ) : null}
                                            </li>
                                        ))}
                                        {section.items.length > 8 ? <li className="text-xs text-muted-foreground">and {section.items.length - 8} more…</li> : null}
                                    </ul>
                                </div>
                            ))}
                        </div>
                    ) : null}

                    {plan ? (
                        <SwitchField
                            checked={confirmed}
                            onChange={setConfirmed}
                            label="I reviewed the preview"
                            hint={importable.some((section) => section.counts.create + section.counts.update > 0) ? 'Only the changes above are written.' : 'Nothing here would change.'}
                            disabled={!canWrite}
                        />
                    ) : null}
                </div>

                <DialogFooter>
                    <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
                    {canWrite && document && plan ? (
                        <ConfirmDialog
                            title="Apply this import?"
                            description="New records are created and changed fields overwritten. Exported secrets are not part of the document, so they keep their current values."
                            confirmLabel="Apply import"
                            onConfirm={() => apply.mutate({ document, confirm: true })}
                        >
                            <Button disabled={!confirmed || apply.isPending} loading={apply.isPending}>Apply import</Button>
                        </ConfirmDialog>
                    ) : null}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
