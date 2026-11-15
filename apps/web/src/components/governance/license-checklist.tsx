import { useEffect, useState } from 'react';
import { PackageCheckIcon } from 'lucide-react';
import { Checkbox } from '@n0safe-labs/ui/components/shadcn/checkbox';
import { Label } from '@n0safe-labs/ui/components/shadcn/label';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@n0safe-labs/ui/components/shadcn/card';
import { StatusBadge } from '@/components/app/kit';
import { LICENSE_CHECKS, activeLicenceGaps, licenceProgress } from '@/lib/governance';

const STORAGE_KEY = 'governance.license-checklist.v1';
const CATEGORY_LABEL: Record<string, string> = {
    inventory: 'Inventory',
    policy: 'Licence policy',
    security: 'Security',
    distribution: 'Distribution',
};
const CATEGORIES = ['inventory', 'policy', 'security', 'distribution'] as const;

function readChecked(): Record<string, boolean> {
    if (typeof window === 'undefined') return {};
    try {
        const parsed = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}') as unknown;
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
        return Object.fromEntries(Object.entries(parsed).filter(([, value]) => typeof value === 'boolean')) as Record<string, boolean>;
    } catch {
        return {};
    }
}

/** A local, personal checklist. It records a review; it does not scan the dependency tree or enforce a licence policy. */
export function LicenseChecklist() {
    const [checked, setChecked] = useState<Record<string, boolean>>({});
    const [hydrated, setHydrated] = useState(false);
    const progress = licenceProgress(checked);
    const gaps = activeLicenceGaps(checked);

    // Read after hydration so the server markup and the first client render agree.
    useEffect(() => {
        setChecked(readChecked());
        setHydrated(true);
    }, []);

    useEffect(() => {
        if (!hydrated) return;
        try {
            window.localStorage.setItem(STORAGE_KEY, JSON.stringify(checked));
        } catch {
            // Private mode or a full quota: the checklist still works for this tab.
        }
    }, [checked, hydrated]);

    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2"><PackageCheckIcon className="size-4" /> Licence &amp; dependency checklist</CardTitle>
                <CardDescription>
                    A manual review aid stored only in this browser. It does not read the lockfile, call a registry or enforce a licence policy; pair it with
                    your dependency tooling.
                </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4">
                <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge tone={progress.done === progress.total ? 'ok' : progress.done ? 'warn' : 'plain'}>{progress.done} / {progress.total} done</StatusBadge>
                    {gaps.length ? <span className="text-xs text-muted-foreground">Next: {gaps[0]!.label}</span> : <span className="text-xs text-success">Checklist complete for this review.</span>}
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done}>
                    <div className="h-full bg-primary transition-[width]" style={{ width: `${Math.round(progress.ratio * 100)}%` }} />
                </div>

                <div className="grid gap-5 md:grid-cols-2">
                    {CATEGORIES.map((category) => (
                        <div key={category} className="grid content-start gap-2">
                            <h3 className="text-sm font-medium">{CATEGORY_LABEL[category]}</h3>
                            {LICENSE_CHECKS.filter((check) => check.category === category).map((check) => (
                                <Label key={check.id} className="flex items-start gap-2 rounded-md border p-2 font-normal">
                                    <Checkbox
                                        checked={Boolean(checked[check.id])}
                                        onCheckedChange={(value) => setChecked((current) => ({ ...current, [check.id]: value === true }))}
                                        className="mt-0.5"
                                    />
                                    <span className="grid gap-0.5">
                                        <span className="text-sm">{check.label}</span>
                                        <span className="text-xs text-muted-foreground">{check.detail}</span>
                                    </span>
                                </Label>
                            ))}
                        </div>
                    ))}
                </div>
                <p className="text-xs text-muted-foreground">Stored under <code className="font-mono">{STORAGE_KEY}</code> in this browser. Clearing site data resets it.</p>
            </CardContent>
        </Card>
    );
}
