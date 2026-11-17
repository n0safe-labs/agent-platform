import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { GaugeIcon, TriangleAlertIcon } from 'lucide-react';
import { formatCost, priceFor } from '@agent-platform/api-contracts';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Input } from '@n0safe-labs/ui/components/shadcn/input';
import { Popover, PopoverContent, PopoverTrigger } from '@n0safe-labs/ui/components/shadcn/popover';
import { Progress } from '@n0safe-labs/ui/components/shadcn/progress';
import { DataSourceBadge } from '@/components/app/data-source';
import { orpc } from '@/lib/api';
import type { SubAgent } from '@/lib/assistant-agent';
import { budgetPressure, compactTokens, conversationUsageSummary, readUsageCap, writeUsageCap } from '@/lib/assistant-usage';
import { useAuth } from '@/lib/auth';
import type { AssistantMessage } from './cards/types';

const PRESSURE_TONE = {
    ok: 'text-muted-foreground',
    warn: 'text-warning',
    over: 'text-destructive',
} as const;

/**
 * Tokens, calls and estimated cost for this conversation, with each sub-agent's share and a budget warning.
 * Assistant tokens are estimated from the visible thread; sub-agent tokens are what the sub-agent reported, or unreported.
 */
export function UsageMeter({ conversationId, messages, agents, model }: { conversationId: string | null; messages: AssistantMessage[]; agents: SubAgent[]; model: string | null }) {
    const { isMember } = useAuth();
    const key = conversationId ?? 'new';
    const [cap, setCap] = useState(() => readUsageCap(key));
    const prices = useQuery({ ...orpc.agentJobs.pricing.queryOptions({ input: {} }), enabled: isMember, staleTime: 60_000 });
    const budgets = useQuery({ ...orpc.costs.budgets.queryOptions({ input: { scope: 'global' } }), enabled: isMember, staleTime: 60_000, retry: false });

    const price = priceFor(prices.data?.prices ?? [], model);
    const summary = useMemo(
        () => conversationUsageSummary(messages.map((message) => ({ role: message.role, content: message.content })), agents, price),
        [messages, agents, price],
    );
    const pressure = budgetPressure(summary.totalCostUsd ?? 0, cap);
    const month = budgets.data?.views.find((view) => view.scope === 'global') ?? null;
    const monthPressure = month?.percent !== null && month?.percent !== undefined && month.percent >= 80;
    const unreportedAgents = summary.agents.filter((share) => share.source === 'unreported').length;
    const hasUsage = summary.assistant.calls > 0 || summary.agents.length > 0;

    const saveCap = (value: string) => {
        const parsed = Number(value);
        const next = Number.isFinite(parsed) && parsed > 0 ? parsed : readUsageCap(key);
        setCap(next);
        writeUsageCap(key, next);
    };

    return (
        <Popover>
            <PopoverTrigger asChild>
                <Button type="button" size="xs" variant="ghost" className="gap-1 text-muted-foreground" title="Model calls, tokens and estimated cost" aria-label="Usage and budget">
                    <GaugeIcon />
                    <span className="tabular-nums">{!hasUsage ? 'No usage yet' : summary.totalCostUsd === null ? `${compactTokens(summary.totalTokens)} tok` : formatCost(summary.totalCostUsd, 'USD')}</span>
                    {pressure.state !== 'ok' || monthPressure ? <TriangleAlertIcon className={pressure.state === 'over' ? 'text-destructive' : 'text-warning'} aria-label="Budget pressure" /> : null}
                </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="grid w-80 gap-2.5 p-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                    <p className="font-medium text-foreground">Usage in this conversation</p>
                    <span className={PRESSURE_TONE[pressure.state]}>{pressure.state === 'ok' ? 'Within budget' : pressure.state === 'warn' ? 'Budget warning' : 'Over budget'}</span>
                </div>
                <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-1">
                    <dt className="text-muted-foreground">Model calls</dt>
                    <dd className="tabular-nums">{summary.assistant.calls || 'No model calls yet'}</dd>
                    <dt className="text-muted-foreground">Assistant tokens</dt>
                    <dd className="flex flex-wrap items-center gap-1 tabular-nums">
                        {summary.assistantSource === 'estimated' ? (
                            <>
                                {compactTokens(summary.assistant.totalTokens)}
                                <span className="text-muted-foreground">({compactTokens(summary.assistant.inputTokens)} in · {compactTokens(summary.assistant.outputTokens)} out)</span>
                                <DataSourceBadge source="estimated" detail="Counted from the visible message text (four characters per token)." />
                            </>
                        ) : (
                            'Not reported'
                        )}
                    </dd>
                    <dt className="text-muted-foreground">Sub-agent tokens</dt>
                    <dd className="flex flex-wrap items-center gap-1 tabular-nums">
                        {!summary.agents.length ? (
                            <span className="text-muted-foreground">No sub-agent yet</span>
                        ) : summary.agentTokensSource === 'measured' ? (
                            <>
                                {compactTokens(summary.agentTokens)}
                                <DataSourceBadge source="measured" detail="Reported by each sub-agent's own runtime." />
                            </>
                        ) : (
                            <>
                                {summary.agentTokens ? <span className="text-muted-foreground">{compactTokens(summary.agentTokens)} reported</span> : null}
                                <DataSourceBadge
                                    source="unreported"
                                    detail={unreportedAgents === summary.agents.length ? 'No sub-agent reported usage; this is not zero.' : `${unreportedAgents} of ${summary.agents.length} sub-agents reported no usage; the total counts only what they reported.`}
                                />
                            </>
                        )}
                    </dd>
                    <dt className="text-muted-foreground">Estimated cost</dt>
                    <dd className="tabular-nums">{summary.totalCostUsd === null ? 'No price for this model' : formatCost(summary.totalCostUsd, 'USD')}</dd>
                </dl>
                <div className="grid gap-1">
                    <div className="flex items-center justify-between gap-2">
                        <span className="text-muted-foreground">Conversation cap</span>
                        <span className="flex items-center gap-1">
                            <span className="text-muted-foreground">$</span>
                            <Input defaultValue={String(cap)} aria-label="Conversation budget in USD" className="h-6 w-16 text-xs tabular-nums" inputMode="decimal" onBlur={(event) => saveCap(event.target.value)} />
                        </span>
                    </div>
                    <Progress value={pressure.percent === null ? 0 : Math.min(100, pressure.percent)} aria-label={pressure.percent === null ? 'No cap' : `${pressure.percent}% of the conversation cap`} />
                    <p className={cnPressure(pressure.state)}>{pressure.percent === null ? 'No cap set.' : `${pressure.percent}% of the $${cap} cap.`}{pressure.state === 'over' ? ' The next run still works, but check the cost before continuing.' : ''}</p>
                </div>
                {month ? (
                    <p className={monthPressure ? 'text-warning' : 'text-muted-foreground'}>
                        Monthly budget: {month.percent === null ? 'no limit' : `${month.percent}% used (${formatCost(month.spentUsd, month.currency)} of ${formatCost(month.monthlyUsd ?? 0, month.currency)})`}. This includes jobs; the assistant is not billed here.
                    </p>
                ) : null}
                {summary.agents.length ? (
                    <div className="grid gap-1 border-t pt-2">
                        <p className="font-medium text-foreground">Per sub-agent</p>
                        <ul className="grid gap-1">
                            {summary.agents.map((share) => (
                                <li key={share.id} className="flex items-center justify-between gap-2">
                                    <span className="min-w-0 flex-1 truncate" title={share.title}>{share.title}</span>
                                    {share.source === 'measured' ? (
                                        <span className="flex shrink-0 items-center gap-1 tabular-nums text-muted-foreground">
                                            {compactTokens(share.tokens)} · {share.percent}%{share.costUsd === null ? '' : ` · ${formatCost(share.costUsd, 'USD')}`}
                                            <DataSourceBadge source="measured" />
                                        </span>
                                    ) : (
                                        <DataSourceBadge source="unreported" detail="This sub-agent reported no usage; this is not zero." />
                                    )}
                                </li>
                            ))}
                        </ul>
                    </div>
                ) : null}
                <p className="border-t pt-2 text-[11px] text-muted-foreground">
                    Assistant tokens are estimated from the message text (four characters per token); sub-agent tokens are what the sub-agent itself reported, and an unreported agent is never counted as zero. Costs use the prices your operator configured; a model without one shows no estimate.
                </p>
            </PopoverContent>
        </Popover>
    );
}

const cnPressure = (state: 'ok' | 'warn' | 'over'): string => (state === 'over' ? 'text-destructive' : state === 'warn' ? 'text-warning' : 'text-muted-foreground');
