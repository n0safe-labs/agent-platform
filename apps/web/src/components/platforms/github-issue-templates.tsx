import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import type { InferContractRouterOutputs } from '@orpc/contract';
import type { AppContract } from '@agent-platform/api-contracts';
import { FileTextIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Textarea } from '@n0safe-labs/ui/components/shadcn/textarea';
import { EmptyState, Field, LoadingButton, Notice, SelectField, toast } from '@/components/app/kit';
import { DataSourceBadge } from '@/components/app/data-source';
import { orpc } from '@/lib/api';
import type { HostStatus } from './types';

type Template = NonNullable<InferContractRouterOutputs<AppContract>['codeHost']['issueTemplates']>['templates'][number];
type TemplateField = Template['fields'][number];

/** One template field: a picker for a dropdown, a textarea for long text, an input otherwise. */
function TemplateFieldInput({ field, value, onChange }: { field: TemplateField; value: string; onChange: (value: string) => void }) {
    const id = `gh-template-${field.id}`;
    if (field.type === 'dropdown' && field.options.length) {
        return (
            <SelectField
                label={`${field.label}${field.required ? ' *' : ''}`}
                hint={field.description ?? undefined}
                value={value}
                options={field.options.map((option) => ({ value: option, label: option }))}
                onChange={(next) => onChange(String(next))}
                clearLabel="Choose…"
            />
        );
    }
    return (
        <Field label={`${field.label}${field.required ? ' *' : ''}`} htmlFor={id} hint={field.description ?? undefined}>
            {field.type === 'textarea' ? <Textarea id={id} rows={3} value={value} onChange={(event) => onChange(event.target.value)} /> : <Input id={id} value={value} onChange={(event) => onChange(event.target.value)} />}
        </Field>
    );
}

/** Repository issue templates: list them, then open an issue with the form fields the template asks for. */
export function GithubIssueTemplates({ status }: { status: HostStatus }) {
    const [repository, setRepository] = useState(status.repositories[0]?.fullName ?? '');
    const [chosen, setChosen] = useState<Template | null>(null);
    const [title, setTitle] = useState('');
    const [values, setValues] = useState<Record<string, string>>({});
    const templates = useQuery({
        ...orpc.codeHost.issueTemplates.queryOptions({ input: { platform: 'github', repositoryFullName: repository } }),
        enabled: Boolean(repository),
        staleTime: 60_000,
        retry: false,
    });
    const create = useMutation(
        orpc.codeHost.createIssueFromTemplate.mutationOptions({
            onSuccess: (result) => {
                if (!result.ok) toast.error(result.message ?? 'GitHub refused the issue');
                else {
                    toast.success(`Issue #${result.number} created`);
                    setChosen(null);
                    setValues({});
                    setTitle('');
                }
            },
            onError: (error) => toast.error(error.message),
        }),
    );
    if (!status.repositories.length) return null;
    const open = (template: Template) => {
        setChosen(template);
        setTitle(template.title ?? '');
        setValues(Object.fromEntries(template.fields.map((field) => [field.id, ''])));
    };
    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><FileTextIcon className="size-4" />Issue templates{templates.data ? <DataSourceBadge source={templates.data.templates.length ? 'measured' : 'unreported'} detail={templates.data.templates.length ? `${templates.data.templates.length} template(s) read from .github/ISSUE_TEMPLATE.` : 'GitHub returned no template. An empty answer cannot be told apart from a missing contents read.'} /> : null}</CardTitle>
                <CardDescription>Open an issue from the repository&apos;s own template, filling in the fields it asks for. Templates are read from <code>.github/ISSUE_TEMPLATE</code> on the default branch.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
                <SelectField label="Repository" value={repository} options={status.repositories.map((entry) => ({ value: entry.fullName, label: entry.fullName }))} onChange={(value) => setRepository(String(value))} />
                {templates.isLoading ? <p className="text-sm text-muted-foreground">Reading the templates…</p> : templates.isError ? (
                    <Notice tone="warn" title="Could not read the templates">{templates.error.message}</Notice>
                ) : templates.data?.templates.length ? (
                    <ul className="grid gap-1">
                        {templates.data.templates.map((template) => (
                            <li key={template.id} className="flex flex-wrap items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm">
                                <span className="min-w-0 flex-1 truncate">{template.name}</span>
                                {template.fields.length ? <Badge variant="secondary" className="font-normal">{template.fields.length} fields</Badge> : <Badge variant="outline" className="font-normal">markdown</Badge>}
                                {template.labels.map((label) => <Badge key={label} variant="outline" className="font-normal">{label}</Badge>)}
                                <Button size="sm" variant="outline" onClick={() => open(template)}>Open an issue</Button>
                            </li>
                        ))}
                    </ul>
                ) : (
                    <EmptyState title="No issue template returned">GitHub returned nothing from <code>.github/ISSUE_TEMPLATE</code>. That can also mean the App cannot read the directory; it is not proof that no template exists.</EmptyState>
                )}
                <Dialog open={Boolean(chosen)} onOpenChange={(isOpen) => { if (!isOpen) setChosen(null); }}>
                    <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
                        <DialogHeader>
                            <DialogTitle>{chosen?.name}</DialogTitle>
                            <DialogDescription>{chosen?.description ?? 'The issue will be created with the fields you fill in.'}</DialogDescription>
                        </DialogHeader>
                        {chosen ? (
                            <div className="grid gap-3">
                                <Field label="Title" htmlFor="gh-template-title">
                                    <Input id="gh-template-title" value={title} onChange={(event) => setTitle(event.target.value)} placeholder={chosen.name} />
                                </Field>
                                {chosen.fields.map((field) => (
                                    <TemplateFieldInput key={field.id} field={field} value={values[field.id] ?? ''} onChange={(value) => setValues((current) => ({ ...current, [field.id]: value }))} />
                                ))}
                            </div>
                        ) : null}
                        <DialogFooter>
                            <Button variant="outline" onClick={() => setChosen(null)}>Cancel</Button>
                            <LoadingButton
                                loading={create.isPending}
                                disabled={!chosen || !repository}
                                onClick={() => chosen && create.mutate({ platform: 'github', repositoryFullName: repository, templateId: chosen.id, ...(title.trim() ? { title: title.trim() } : {}), fields: values })}
                            >
                                Create issue
                            </LoadingButton>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
            </CardContent>
        </Card>
    );
}
