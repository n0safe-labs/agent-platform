import { useQuery } from '@tanstack/react-query';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@n0safe-labs/ui/components/shadcn/dialog';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { ListSkeleton, Notice, StatusBadge } from '@/components/app/kit';
import { orpc } from '@/lib/api';

export interface SuiteValidation {
    suiteKey: string;
    ok: boolean;
    missingCases: string[];
    duplicateCases: string[];
    invalidChecks: Array<{ caseKey: string; problem: string }>;
    warnings: Array<{ caseKey: string; warning: string }>;
}

const Group = ({ title, tone, entries }: { title: string; tone: 'ok' | 'err' | 'warn'; entries: string[] }) =>
    entries.length ? (
        <section className="grid gap-1">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>
            {entries.map((entry) => (
                <p key={entry} className="flex items-start gap-2 text-sm">
                    <StatusBadge tone={tone}>{tone === 'ok' ? 'ok' : tone === 'err' ? 'error' : 'warn'}</StatusBadge>
                    <span className="min-w-0 break-words">{entry}</span>
                </p>
            ))}
        </section>
    ) : null;

/** Read-only audit of one suite: broken references, duplicates, malformed checks and per-case warnings. */
export function SuiteValidationDialog({ scope, suiteKey, onClose }: { scope: string; suiteKey: string; onClose: () => void }) {
    const query = useQuery({ ...orpc.evals.validateSuite.queryOptions({ input: { scope: scope === 'global' ? undefined : scope, key: suiteKey } }), retry: false });
    const validation = query.data?.validation as unknown as SuiteValidation | undefined;

    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
            <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>Validate {suiteKey}</DialogTitle>
                    <DialogDescription>A missing case or malformed check stops scoring; warnings do not.</DialogDescription>
                </DialogHeader>
                {query.isLoading ? <ListSkeleton rows={2} /> : query.isError ? (
                    <Notice tone="err" title="Could not validate the suite">{query.error.message}</Notice>
                ) : validation ? (
                    <div className="grid gap-4">
                        <Notice tone={validation.ok ? 'ok' : 'err'} title={validation.ok ? 'Suite is valid' : 'Suite has errors'}>
                            {validation.missingCases.length} missing · {validation.duplicateCases.length} duplicate · {validation.invalidChecks.length} invalid check{validation.invalidChecks.length === 1 ? '' : 's'} · {validation.warnings.length} warning{validation.warnings.length === 1 ? '' : 's'}
                        </Notice>
                        <Group title="Missing cases" tone="err" entries={validation.missingCases} />
                        <Group title="Duplicate case references" tone="err" entries={validation.duplicateCases} />
                        <Group title="Invalid checks" tone="err" entries={validation.invalidChecks.map((entry) => `${entry.caseKey}: ${entry.problem}`)} />
                        <Group title="Warnings" tone="warn" entries={validation.warnings.map((entry) => `${entry.caseKey}: ${entry.warning}`)} />
                    </div>
                ) : null}
                <DialogFooter>
                    <Button variant="ghost" onClick={onClose}>Close</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
