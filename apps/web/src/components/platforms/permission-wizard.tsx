import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { KeyRoundIcon } from 'lucide-react';
import { Badge } from '@n0safe-labs/ui/components/shadcn/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Skeleton } from '@n0safe-labs/ui/components/shadcn/skeleton';
import { Field, Notice } from '@/components/app/kit';
import { orpc } from '@/lib/api';

/** What each platform is still missing for a repository, and the steps that grant it. */
export function PermissionWizard() {
    const [repository, setRepository] = useState('');
    const scope = repository.trim();
    const wizard = useQuery({
        ...orpc.codeHost.permissionWizard.queryOptions({ input: scope ? { repositoryFullName: scope } : {} }),
        staleTime: 60_000,
        retry: false,
    });
    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><KeyRoundIcon className="size-4" />Permission requests</CardTitle>
                <CardDescription>What each integration is missing for one repository or project, and how to grant it on the platform.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-3">
                <Field label="Repository or project (optional)" htmlFor="permission-scope" hint="Leave empty for account-level permissions.">
                    <Input id="permission-scope" value={repository} onChange={(event) => setRepository(event.target.value)} placeholder="acme/app or PORTAL" />
                </Field>
                {wizard.isLoading ? <Skeleton className="h-24" /> : wizard.isError ? (
                    <Notice tone="warn" title="Could not read the permission state">{wizard.error.message}</Notice>
                ) : (
                    <div className="grid gap-3 lg:grid-cols-2">
                        {(wizard.data?.platforms ?? []).map((entry) => (
                            <section key={entry.platform} className="grid gap-2 rounded-md border p-2.5">
                                <div className="flex flex-wrap items-center gap-2">
                                    <h3 className="text-sm font-medium">{entry.platformName}</h3>
                                    {entry.scope ? <Badge variant="outline" className="font-normal">{entry.scope}</Badge> : null}
                                    {entry.gaps.length === 0 ? <Badge variant="secondary" className="font-normal">nothing missing</Badge> : <Badge variant="destructive" className="font-normal">{entry.gaps.length} missing</Badge>}
                                </div>
                                {entry.gaps.length ? (
                                    <ul className="grid gap-1 text-xs">
                                        {entry.gaps.map((gap) => (
                                            <li key={gap.permission}><span className="font-mono">{gap.permission}</span> <span className="text-muted-foreground">— {gap.effect}</span></li>
                                        ))}
                                    </ul>
                                ) : null}
                                {entry.steps.length ? (
                                    <ol className="grid gap-1 text-xs">
                                        {entry.steps.map((step, index) => (
                                            <li key={`${step.title}-${index}`}>
                                                <span className="font-medium">{index + 1}. {step.title}</span>
                                                {step.url ? <a href={step.url} target="_blank" rel="noreferrer" className="ms-1 underline underline-offset-4">Open</a> : null}
                                                <p className="text-muted-foreground">{step.detail}</p>
                                            </li>
                                        ))}
                                    </ol>
                                ) : null}
                                {entry.notes.length ? <ul className="grid gap-0.5 text-xs text-muted-foreground">{entry.notes.map((note) => <li key={note}>{note}</li>)}</ul> : null}
                            </section>
                        ))}
                    </div>
                )}
            </CardContent>
        </Card>
    );
}
