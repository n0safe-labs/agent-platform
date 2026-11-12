import { CheckCircle2Icon, CheckIcon, CircleDotIcon, CircleXIcon, ExternalLinkIcon, InfoIcon, SquareIcon, TriangleAlertIcon } from 'lucide-react';
import type { PresentCard as Card, PresentTone } from '@agent-platform/api-contracts';
import { Progress } from '@n0safe-labs/ui/components/shadcn/progress';
import { RichText } from '@/components/rich-text';
import { cn } from '@/lib/utils';
import { HtmlFrame } from './html-frame';

const TONE: Record<PresentTone, { box: string; icon: string; Icon: typeof InfoIcon }> = {
    info: { box: 'border-info/40 bg-info/5', icon: 'text-info', Icon: InfoIcon },
    success: { box: 'border-success/40 bg-success/5', icon: 'text-success', Icon: CheckCircle2Icon },
    warning: { box: 'border-warning/50 bg-warning/5', icon: 'text-warning', Icon: TriangleAlertIcon },
    danger: { box: 'border-destructive/40 bg-destructive/5', icon: 'text-destructive', Icon: CircleXIcon },
};

/** Something the agent chose to show: status, findings, a table, a checklist, progress, a small HTML explanation. */
export function PresentCard({ card }: { card: Card }) {
    const tone = TONE[card.tone];
    return (
        <section className={cn('ml-10 grid min-w-0 gap-3 rounded-lg border p-3 text-sm', tone.box)} aria-label={card.title || 'Agent update'}>
            {card.title ? (
                <h3 className="flex items-start gap-2 font-medium">
                    <tone.Icon className={cn('mt-0.5 size-4 shrink-0', tone.icon)} aria-hidden="true" />
                    <span className="min-w-0 break-words">{card.title}</span>
                </h3>
            ) : null}
            {card.body ? <RichText markdown={card.body} /> : null}
            {card.progress ? (
                <div className="grid gap-1">
                    <p className="flex justify-between text-xs text-muted-foreground">
                        <span>{card.progress.label ?? 'Progress'}</span>
                        <span>{card.progress.done} / {card.progress.total}</span>
                    </p>
                    <Progress value={(card.progress.done / card.progress.total) * 100} aria-label={card.progress.label ?? 'Progress'} />
                </div>
            ) : null}
            {card.facts ? (
                <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[auto_minmax(0,1fr)]">
                    {card.facts.map((fact) => (
                        <div key={fact.label} className="contents">
                            <dt className="text-xs text-muted-foreground">{fact.label}</dt>
                            <dd className="min-w-0 break-words">{fact.value}</dd>
                        </div>
                    ))}
                </dl>
            ) : null}
            {card.checklist ? (
                <ul className="grid gap-1">
                    {card.checklist.map((entry, index) => (
                        <li key={index} className="flex items-start gap-2">
                            {entry.done ? <CheckIcon className="mt-0.5 size-4 shrink-0 text-success" aria-label="Done" /> : entry.active ? <CircleDotIcon className="mt-0.5 size-4 shrink-0 text-info" aria-label="In progress" /> : <SquareIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-label="Open" />}
                            <span className={cn('min-w-0 break-words', entry.done && 'text-muted-foreground line-through', entry.active && 'font-medium')}>{entry.text}</span>
                        </li>
                    ))}
                </ul>
            ) : null}
            {card.table ? (
                <div className="max-w-full overflow-x-auto rounded-md border bg-background">
                    <table className="w-full border-collapse text-[13px]">
                        <thead>
                            <tr>{card.table.columns.map((column) => <th key={column} className="border-b px-2.5 py-1.5 text-left text-xs font-medium text-muted-foreground">{column}</th>)}</tr>
                        </thead>
                        <tbody>
                            {card.table.rows.map((row, index) => (
                                <tr key={index}>{card.table!.columns.map((column, cell) => <td key={column} className="border-b px-2.5 py-1.5 align-top last:border-0">{row[cell] ?? ''}</td>)}</tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            ) : null}
            {card.html ? <HtmlFrame html={card.html} title={card.title || 'Agent illustration'} /> : null}
            {card.links ? (
                <p className="flex flex-wrap gap-x-4 gap-y-1">
                    {card.links.map((link) => (
                        <a key={link.url} href={link.url} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-primary underline underline-offset-4">
                            {link.label}<ExternalLinkIcon className="size-3" aria-hidden="true" />
                        </a>
                    ))}
                </p>
            ) : null}
        </section>
    );
}
