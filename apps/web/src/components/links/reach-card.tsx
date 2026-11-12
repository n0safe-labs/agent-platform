import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { SelectField, Notice, ListSkeleton } from '@/components/app/kit';
import { CAPABILITIES, ReachableList, useReachable, type Capability, type Reachable } from '@/components/links/shared';
import { orpc } from '@/lib/api';

const ANY = 'any';

/** "What can a project reach?": the same answer the pickers and the agent get, for debugging rules. */
export function ReachCard() {
    const scopes = useQuery(orpc.codeHost.scopes.queryOptions({ input: {} }));
    const [key, setKey] = useState('');
    const [capability, setCapability] = useState<Capability | typeof ANY>(ANY);
    const list = scopes.data?.scopes ?? [];
    const chosen = list.find((scope) => `${scope.platform}\u0000${scope.id}` === key);
    const reach = useReachable(chosen?.platform ?? '', chosen?.id ?? '', capability === ANY ? undefined : capability);
    const byPlatform = new Map<string, Reachable[]>();
    for (const target of reach.targets) byPlatform.set(target.platformName, [...(byPlatform.get(target.platformName) ?? []), target]);

    return (
        <Card>
            <CardHeader>
                <CardTitle>What can a project reach?</CardTitle>
                <CardDescription>Pick a project or repository and see everything the links give it, and which link grants it.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4">
                <div className="grid gap-4 sm:grid-cols-2">
                    <SelectField
                        label="Project"
                        value={key}
                        placeholder={scopes.isLoading ? 'Loading…' : 'Choose a project or repository'}
                        options={list.map((scope) => ({ value: `${scope.platform}\u0000${scope.id}`, label: `${scope.platformName} · ${scope.label}` }))}
                        onChange={setKey}
                    />
                    <SelectField label="Capability" value={capability} options={[{ value: ANY, label: 'Any' }, ...CAPABILITIES.map((cap) => ({ value: cap.id as string, label: cap.label }))]} onChange={(value) => setCapability((value || ANY) as Capability | typeof ANY)} />
                </div>
                {!chosen ? null : reach.isLoading ? (
                    <ListSkeleton rows={2} />
                ) : reach.isError ? (
                    <Notice tone="err" title="Could not compute what it reaches">{reach.error.message}</Notice>
                ) : !reach.targets.length ? (
                    <Notice title="Nothing through links">This project can only use itself and the repositories listed in its Workspace tab. Anything else is a request an administrator must approve.</Notice>
                ) : (
                    [...byPlatform].map(([platform, targets]) => (
                        <div key={platform} className="grid gap-2">
                            <h4 className="text-sm font-semibold">{platform}</h4>
                            <ReachableList targets={targets} showCapabilities />
                        </div>
                    ))
                )}
            </CardContent>
        </Card>
    );
}
