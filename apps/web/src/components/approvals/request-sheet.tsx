/** The "explain this request" side panel: payload, reason, links and a plain-language paragraph. */
import { ExternalLinkIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@n0safe-labs/ui/components/shadcn/sheet';
import { ScrollArea } from '@n0safe-labs/ui/components/shadcn/scroll-area';
import { KeyValue, Notice } from '@/components/app/kit';
import { relativeTime } from '@/lib/format';
import { DecisionBadge, RiskBadge, TypeBadge } from './badges';
import { DecisionControls } from './decision-controls';
import type { EnvironmentOption } from './decision-controls';
import { explain, projectLabel, type QueueItem } from './queue';
import type { Decision } from './use-queue-actions';

function payloadText(value: unknown): string {
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    if (Array.isArray(value)) return value.map(payloadText).join(', ');
    if (value && typeof value === 'object') return JSON.stringify(value);
    return '—';
}

function payloadEntries(item: QueueItem): Array<[string, string]> {
    return Object.entries(item.payload)
        .filter(([, value]) => value !== undefined && value !== null && value !== '')
        .map(([key, value]) => [key, payloadText(value)]);
}

function Section({ title, children }: { title: string; children: ReactNode }) {
    return (
        <section className="grid gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>
            <div className="text-sm">{children}</div>
        </section>
    );
}

function expiryText(expiresAt: string): string {
    const date = new Date(expiresAt);
    return Number.isNaN(date.getTime()) ? expiresAt : `${date.toLocaleString()} (${relativeTime(expiresAt)})`;
}

export function RequestSheet({ item, onClose, canDecide, busy, anyBusy, environments, onDecide }: {
    item: QueueItem | null;
    onClose: () => void;
    canDecide: boolean;
    busy: boolean;
    anyBusy: boolean;
    environments: EnvironmentOption[];
    onDecide: (decision: Decision) => void;
}) {
    if (!item) return null;
    return (
        <Sheet open onOpenChange={(open) => { if (!open) onClose(); }}>
            <SheetContent side="right" className="w-full gap-0 sm:max-w-lg">
                <SheetHeader className="pr-12">
                    <div className="flex flex-wrap items-center gap-2">
                        <TypeBadge type={item.type} />
                        <RiskBadge risk={item.risk} />
                        <DecisionBadge status={item.status} />
                    </div>
                    <SheetTitle className="text-base font-semibold leading-snug">{item.title}</SheetTitle>
                    <SheetDescription className="text-xs">
                        {projectLabel(item.project)} · {item.requester === 'agent' ? 'an agent' : item.requester} · asked <span title={item.createdAt}>{relativeTime(item.createdAt)}</span>
                    </SheetDescription>
                </SheetHeader>
                <ScrollArea className="min-h-0 flex-1">
                    <div className="grid gap-5 px-6 py-4">
                        <Section title="In plain words">
                            <p className="text-muted-foreground">{explain(item)}</p>
                        </Section>

                        {item.risk.reasons.length ? (
                            <Section title="Risk">
                                <ul className="list-disc space-y-0.5 pl-5 text-muted-foreground">
                                    {item.risk.reasons.map((reason) => <li key={reason}>{reason}</li>)}
                                </ul>
                            </Section>
                        ) : null}

                        <Section title="Why it is here">
                            <p className="whitespace-pre-wrap break-words text-muted-foreground">{item.reason.trim() ? item.reason : 'No reason given.'}</p>
                        </Section>

                        <Section title="Request">
                            <KeyValue items={payloadEntries(item)} />
                        </Section>

                        <Section title="Follow-up">
                            <KeyValue
                                items={[
                                    ['Requested', item.requested ?? '—'],
                                    ['Expires', item.expiresAt ? expiryText(item.expiresAt) : item.pending ? 'Not granted yet' : 'No expiry'],
                                    ['Decided by', item.decidedBy ?? '—'],
                                    ['Decided', item.decidedAt ? <span title={item.decidedAt}>{relativeTime(item.decidedAt)}</span> : '—'],
                                    [
                                        'Job',
                                        item.jobId ? (
                                            <Link to="/jobs/$jobId" params={{ jobId: item.jobId }} className="break-all underline underline-offset-4">
                                                {item.jobTitle || item.jobId}
                                            </Link>
                                        ) : '—',
                                    ],
                                    [
                                        'Audit',
                                        <a href={item.auditHref} className="inline-flex items-center gap-1 underline underline-offset-4">
                                            Open the record <ExternalLinkIcon className="size-3" />
                                        </a>,
                                    ],
                                ]}
                            />
                        </Section>

                        <Section title="Raw payload">
                            <details className="rounded-md border">
                                <summary className="cursor-pointer px-3 py-2 text-xs text-muted-foreground">Show the JSON the agent sent</summary>
                                <pre className="overflow-x-auto border-t p-3 text-xs">{JSON.stringify(item.payload, null, 2)}</pre>
                            </details>
                        </Section>
                    </div>
                </ScrollArea>
                <SheetFooter className="border-t">
                    {canDecide && item.pending ? (
                        <DecisionControls item={item} canDecide={canDecide} busy={busy} anyBusy={anyBusy} environments={environments} onDecide={onDecide} />
                    ) : (
                        <Notice tone="info">{item.pending ? 'Only administrators can decide this request.' : 'This request has already been decided.'}</Notice>
                    )}
                </SheetFooter>
            </SheetContent>
        </Sheet>
    );
}
