import { useMemo } from 'react';
import { Link } from '@tanstack/react-router';
import { GitForkIcon, ShieldCheckIcon, TriangleAlertIcon } from 'lucide-react';
import { Button } from '@n0safe-labs/ui/components/shadcn/button';
import { Popover, PopoverContent, PopoverTrigger } from '@n0safe-labs/ui/components/shadcn/popover';
import { StatusBadge } from '@/components/app/kit';
import { ACCESS_META, SUB_AGENT_PERMISSION, assistantToolNames, permissionCounts, permissionRows, type ObservedToolCall } from '@/lib/assistant-permissions';
import type { AssistantMessage } from './cards/types';

/**
 * The tools this conversation actually called, as observed: what each one touched, what was refused by a role or policy,
 * and what merely errored. This is not the effective policy; that lives in Settings.
 */
export function PermissionDashboard({ messages, isAdmin, subAgents }: { messages: AssistantMessage[]; isAdmin: boolean; subAgents: number }) {
    const calls = useMemo<ObservedToolCall[]>(
        () =>
            messages.flatMap((message) => {
                if (message.role !== 'tool' || !message.tool) return [];
                const card = message.tool.card;
                return [{
                    name: message.tool.name,
                    status: message.tool.status,
                    args: message.tool.args,
                    error: message.tool.error,
                    card: card && card.type === 'refused' ? { type: card.type, reason: card.reason } : card ? { type: card.type } : null,
                }];
            }),
        [messages],
    );
    const rows = useMemo(() => permissionRows(calls, { isAdmin }), [calls, isAdmin]);
    const counts = permissionCounts(rows);
    const catalog = useMemo(() => assistantToolNames(), []);
    const catalogCounts = useMemo(() => permissionCounts(catalog), [catalog]);
    const blocked = rows.filter((row) => row.blocked);
    const failed = rows.filter((row) => row.failed);

    return (
        <Popover>
            <PopoverTrigger asChild>
                <Button type="button" size="xs" variant="ghost" className="gap-1 text-muted-foreground" title="Tools this conversation actually called" aria-label="Tools seen in this conversation">
                    <ShieldCheckIcon />
                    <span>Tools seen</span>
                    {blocked.length ? <TriangleAlertIcon className="text-warning" aria-label={`${blocked.length} blocked`} /> : null}
                </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="grid w-96 gap-2.5 p-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                    <p className="font-medium text-foreground">Tools seen in this conversation</p>
                    {rows.length ? (
                        <span className="flex items-center gap-1">
                            <StatusBadge tone="plain" className="text-[10px]">{counts.read} read</StatusBadge>
                            <StatusBadge tone="warn" className="text-[10px]">{counts.write} write</StatusBadge>
                            <StatusBadge tone="err" className="text-[10px]">{counts.admin} admin</StatusBadge>
                        </span>
                    ) : null}
                </div>
                <p className="text-muted-foreground">
                    {rows.length
                        ? `${rows.length} tool${rows.length === 1 ? '' : 's'} called here, and every call runs with your rights. This lists what was observed, not the effective policy.`
                        : `No tool call has been observed in this conversation yet. The assistant knows ${catalogCounts.read} read-only tools, ${catalogCounts.write} that start work and ${catalogCounts.admin} reserved for administrators.`}
                </p>
                <p className="text-muted-foreground">
                    Policy and project rules live in <Link to="/settings" className="text-primary underline underline-offset-4">Settings</Link>; this popover only reports what happened here.
                </p>
                {!isAdmin ? (
                    <div className="rounded-lg border border-warning/30 bg-warning/5 px-2 py-1.5">
                        <p className="font-medium text-warning">Administrator tools are blocked for your role</p>
                        <p className="mt-0.5 text-[11px] text-muted-foreground">
                            {catalog.filter((entry) => entry.access === 'admin').map((entry) => entry.name).join(', ')}. The assistant explains the block and cannot retry it silently.
                        </p>
                        <Link to="/requests" className="text-[11px] text-primary underline underline-offset-4">Request access</Link>
                    </div>
                ) : null}
                {rows.length ? (
                    <ul className="grid max-h-72 gap-1 overflow-y-auto pr-1 scrollbar-thin">
                        {rows.map((row) => (
                            <li key={row.name} className="grid gap-0.5 rounded-lg border px-2 py-1.5">
                                <div className="flex min-w-0 items-center gap-1.5">
                                    <code className="min-w-0 flex-1 truncate font-mono text-[11px]" title={row.name}>{row.name}</code>
                                    <StatusBadge tone={ACCESS_META[row.access].tone} className="shrink-0 text-[10px]">{ACCESS_META[row.access].label}</StatusBadge>
                                </div>
                                <p className="text-[11px] text-muted-foreground">{row.label}</p>
                                {row.blocked ? <p className="text-[11px] text-warning">Blocked by role or policy: {row.reason}</p> : null}
                                {row.failed ? <p className="text-[11px] text-destructive">The call failed: {row.failed}</p> : null}
                                {row.requestHref && row.requestLabel ? (
                                    <Link to={row.requestHref} className="justify-self-start text-[11px] text-primary underline underline-offset-4">{row.requestLabel}</Link>
                                ) : null}
                            </li>
                        ))}
                    </ul>
                ) : null}
                <div className="grid gap-0.5 border-t pt-2">
                    <p className="flex items-center gap-1.5 font-medium text-foreground"><GitForkIcon className="size-3.5" aria-hidden="true" />{SUB_AGENT_PERMISSION.title}{subAgents ? ` · ${subAgents} here` : ''}</p>
                    <p className="text-[11px] text-muted-foreground">{SUB_AGENT_PERMISSION.body}</p>
                    <Link to={SUB_AGENT_PERMISSION.requestHref} className="justify-self-start text-[11px] text-primary underline underline-offset-4">{SUB_AGENT_PERMISSION.requestLabel}</Link>
                </div>
                <p className="border-t pt-2 text-[11px] text-muted-foreground">
                    {failed.length ? `${failed.length} observed call${failed.length === 1 ? '' : 's'} failed for its own reason; a failure is not a permissions decision. ` : ''}
                    A blocked call is not retried silently: ask an administrator or send the request above, then ask again.
                </p>
            </PopoverContent>
        </Popover>
    );
}
