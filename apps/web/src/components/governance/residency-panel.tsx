import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DatabaseIcon, SaveIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { CheckboxGroup, Field, ListSkeleton, LoadingButton, Notice, SelectField, toast } from '@/components/app/kit';
import { invalidateRouters, orpc } from '@/lib/api';
import {
    EMPTY_RESIDENCY,
    RESIDENCY_DATA_CLASSES,
    RESIDENCY_KEY,
    RESIDENCY_KIND,
    RESIDENCY_REGIONS,
    RESIDENCY_SCOPE,
    residencyFrom,
    validateResidency,
    type ResidencyDraft,
} from '@/lib/governance';

const UNSUPPORTED = [
    'This is a declaration stored as a versioned document, not a server configuration.',
    'The agent platform does not schedule retention or deletion, and does not pin jobs to a region.',
    'Database backups, object storage replicas and log shipping are outside this console.',
    'Do not present this draft as a compliance control or a service commitment.',
];

export function ResidencyPanel({ canWrite }: { canWrite: boolean }) {
    const queryClient = useQueryClient();
    const documents = useQuery(orpc.documents.list.queryOptions({ input: { kind: RESIDENCY_KIND, scope: RESIDENCY_SCOPE } }));
    const [draft, setDraft] = useState<ResidencyDraft>({ ...EMPTY_RESIDENCY });
    const [loadedVersion, setLoadedVersion] = useState(0);
    const stored = documents.data?.documents.find((document) => document.key === RESIDENCY_KEY) ?? null;

    useEffect(() => {
        if (stored && stored.version !== loadedVersion) {
            setDraft(residencyFrom(stored.data));
            setLoadedVersion(stored.version);
        }
    }, [stored, loadedVersion]);

    const save = useMutation(orpc.documents.put.mutationOptions({
        onSuccess: (result) => {
            toast.success(`Residency draft saved as v${result.document.version}`);
            setLoadedVersion(result.document.version);
            void invalidateRouters(queryClient, 'documents');
        },
        onError: (error) => toast.error(error.message),
    }));

    const problems = useMemo(() => validateResidency(draft), [draft]);
    const patch = (values: Partial<ResidencyDraft>) => setDraft((current) => ({ ...current, ...values }));
    const byField = (field: keyof ResidencyDraft) => problems.find((problem) => problem.field === field)?.message;

    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><DatabaseIcon className="size-4" /> Data residency &amp; retention</CardTitle>
                <CardDescription>
                    A written draft for the deployment. It records intent; the platform does not enforce it. The server has no residency, retention or
                    deletion scheduler today.
                </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-5">
                <Notice tone="warn" title="Unsupported today">
                    <ul className="list-disc pl-4">
                        {UNSUPPORTED.map((line) => <li key={line}>{line}</li>)}
                    </ul>
                </Notice>

                {documents.isLoading ? <ListSkeleton rows={3} /> : null}

                <div className="grid gap-4 md:grid-cols-2">
                    <Field label="Primary region" error={byField('primaryRegion')}>
                        <SelectField value={draft.primaryRegion} options={RESIDENCY_REGIONS} onChange={(value) => patch({ primaryRegion: value || '' })} />
                    </Field>
                    <Field label="Backup region" hint="Leave undecided until a backup location really exists." error={byField('backupRegion')}>
                        <SelectField value={draft.backupRegion} options={RESIDENCY_REGIONS} onChange={(value) => patch({ backupRegion: value || '' })} />
                    </Field>
                </div>

                <Field label="Data covered" hint="What this declaration claims to cover; it does not move any data." error={byField('dataClasses')}>
                    <CheckboxGroup
                        options={RESIDENCY_DATA_CLASSES.map((item) => ({ value: item.id, label: item.label }))}
                        value={draft.dataClasses}
                        onChange={(dataClasses) => patch({ dataClasses })}
                        empty="No data classes available."
                    />
                </Field>

                <div className="grid gap-4 md:grid-cols-2">
                    <Field label="Retention (days)" hint="0 = not decided. Nothing is deleted automatically." error={byField('retentionDays')}>
                        <Input
                            type="number"
                            min={0}
                            max={3650}
                            value={draft.retentionDays}
                            onChange={(event) => patch({ retentionDays: Number(event.target.value) })}
                        />
                    </Field>
                    <Field label="Deletion SLA (days)" hint="0 = not decided. There is no deletion job to meet an SLA." error={byField('deletionSlaDays')}>
                        <Input
                            type="number"
                            min={0}
                            max={365}
                            value={draft.deletionSlaDays}
                            onChange={(event) => patch({ deletionSlaDays: Number(event.target.value) })}
                        />
                    </Field>
                </div>

                <Field label="Notes" hint="Name the storage systems, regions and the person accountable; keep secrets out.">
                    <Textarea rows={4} maxLength={8000} value={draft.notes} onChange={(event) => patch({ notes: event.target.value })} />
                </Field>

                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        {stored ? <Badge variant="secondary">stored v{stored.version}</Badge> : <span>Not saved yet</span>}
                        {stored?.updatedAt ? <span>updated {new Date(stored.updatedAt).toLocaleString()}</span> : null}
                    </div>
                    <LoadingButton
                        disabled={!canWrite || problems.length > 0}
                        loading={save.isPending}
                        onClick={() => save.mutate({ kind: RESIDENCY_KIND, scope: RESIDENCY_SCOPE, key: RESIDENCY_KEY, data: { ...draft } })}
                    >
                        <SaveIcon /> Save draft
                    </LoadingButton>
                </div>

                {!canWrite ? <Notice tone="info">Only an administrator can save the draft. Your edits stay in this tab.</Notice> : null}
                {canWrite && problems.length ? (
                    <Notice tone="warn" title="Complete the draft before saving">
                        <ul className="list-disc pl-4">
                            {problems.map((problem) => <li key={problem.field}>{problem.message}</li>)}
                        </ul>
                    </Notice>
                ) : null}
            </CardContent>
        </Card>
    );
}
