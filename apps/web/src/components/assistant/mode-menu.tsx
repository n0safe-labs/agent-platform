import { CheckIcon, ListChecksIcon, ShieldCheckIcon, SparklesIcon, TriangleAlertIcon, ZapIcon } from 'lucide-react';
import { Link } from '@tanstack/react-router';
import { Popover, PopoverContent, PopoverTrigger } from '@n0safe-labs/ui/components/shadcn/popover';
import { MODE_OPTIONS, modeDescription, modeLabel, toggleMode, type AgentModes } from '@/lib/assistant-modes';
import type { ToolPermissionRow } from '@/lib/assistant-permissions';
import { cn } from '@/lib/utils';

const MODE_ICON = { planMode: ListChecksIcon, autoAgents: SparklesIcon } as const;

export interface ModeMenuProps {
    modes: AgentModes;
    onChange: (next: AgentModes) => void;
    disabled?: boolean;
    /** The calls this conversation could not run; the menu explains them without a permanent trigger. */
    blocked?: ReadonlyArray<ToolPermissionRow>;
    /** Tools seen here, blocked or not: says whether permissions are worth opening at all. */
    toolsSeen?: number;
}

/** One control for both switches, plus the tool permissions they bound. The trigger names the current mode. */
export function ModeMenu({ modes, onChange, disabled, blocked = [], toolsSeen = 0 }: ModeMenuProps) {
    const TriggerIcon = modes.planMode ? ListChecksIcon : modes.autoAgents ? SparklesIcon : ZapIcon;
    return (
        <Popover>
            <PopoverTrigger asChild>
                <button
                    type="button"
                    className={cn('inline-flex min-w-0 max-w-44 shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs whitespace-nowrap transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50', modes.planMode || !modes.autoAgents ? 'border-primary/40 bg-primary/5 text-foreground' : 'text-muted-foreground', blocked.length && 'border-warning/50')}
                    aria-label={`Assistant mode: ${modeLabel(modes)}. ${modeDescription(modes)}`}
                    title={modeDescription(modes)}
                    disabled={disabled}
                >
                    <TriggerIcon className="size-3.5 shrink-0" aria-hidden="true" />
                    <span className="min-w-0 truncate">{modeLabel(modes)}</span>
                    {blocked.length ? <TriangleAlertIcon className="size-3 shrink-0 text-warning" aria-label={`${blocked.length} blocked`} /> : null}
                </button>
            </PopoverTrigger>
            <PopoverContent align="start" className="grid w-72 max-w-[calc(100vw-2rem)] gap-2 p-2">
                <div className="grid gap-0.5" role="group" aria-label="How the assistant works">
                    <p className="px-1 pb-0.5 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">How it works</p>
                    {MODE_OPTIONS.map((option) => {
                        const Icon = MODE_ICON[option.key];
                        const on = modes[option.key];
                        return (
                            <button
                                key={option.key}
                                type="button"
                                aria-pressed={on}
                                disabled={disabled}
                                className="flex w-full items-start gap-2 rounded-md px-1.5 py-1.5 text-left hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
                                onClick={() => onChange(toggleMode(modes, option.key))}
                            >
                                <Icon className={cn('mt-0.5 size-3.5 shrink-0', on ? 'text-primary' : 'text-muted-foreground')} aria-hidden="true" />
                                <span className="min-w-0 flex-1">
                                    <span className="block text-xs font-medium text-foreground">{option.label}</span>
                                    <span className="block text-[11px] text-muted-foreground">{on ? option.on : option.off}</span>
                                </span>
                                {on ? <CheckIcon className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden="true" /> : null}
                            </button>
                        );
                    })}
                </div>
                <div className="grid gap-1 border-t pt-2">
                    <p className="flex items-center gap-1.5 px-1 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                        <ShieldCheckIcon className="size-3.5 shrink-0" aria-hidden="true" />
                        Tool permissions
                    </p>
                    {blocked.length ? (
                        <>
                            <p className="px-1 text-[11px] text-warning">{blocked.length} tool{blocked.length === 1 ? '' : 's'} blocked here.</p>
                            <ul className="grid gap-1">
                                {blocked.slice(0, 3).map((row) => (
                                    <li key={row.name} className="rounded-md border border-warning/30 bg-warning/5 px-1.5 py-1">
                                        <code className="block truncate font-mono text-[11px]" title={row.name}>{row.name}</code>
                                        {row.reason ? <p className="text-[11px] text-muted-foreground">{row.reason}</p> : null}
                                        {row.requestHref && row.requestLabel ? <Link to={row.requestHref} className="text-[11px] text-primary underline underline-offset-4">{row.requestLabel}</Link> : null}
                                    </li>
                                ))}
                            </ul>
                        </>
                    ) : (
                        <p className="px-1 text-[11px] text-muted-foreground">
                            {toolsSeen ? 'Every tool here ran with your rights; nothing was blocked.' : 'No tool has run in this conversation yet.'} A blocked call is never retried silently.
                        </p>
                    )}
                </div>
            </PopoverContent>
        </Popover>
    );
}
