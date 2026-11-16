import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { InferContractRouterOutputs } from '@orpc/contract';
import type { AppContract } from '@agent-platform/api-contracts';
import { orpc, coalesce } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { useEventStream } from '@/lib/sse';
import { TERMINAL_STATES } from '@/lib/format';
import { buildSession, type JobEvent } from '@/lib/session';

type Outputs = InferContractRouterOutputs<AppContract>;
export type JobDetail = Outputs['agentJobs']['get']['job'];
export type AccessRequest = Outputs['projects']['jobAccessRequests']['requests'][number];

const NO_EVENTS: JobEvent[] = [];
const NO_REQUESTS: AccessRequest[] = [];
const NO_JOBS: JobDetail[] = [];

/** Ticks once a second while something is live, so elapsed times move without a refetch. */
export function useNow(active: boolean): number {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        if (!active) return;
        const id = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(id);
    }, [active]);
    return now;
}

/** One job's record: the job, its events (live over SSE), access requests, sub-agents, and the folded session. */
export function useJobSession(jobId: string, enabled = true) {
    const queryClient = useQueryClient();
    const { isMember } = useAuth();
    const on = enabled && isMember;
    // SSE carries every change for this job; the interval only covers a dropped stream.
    const jobQuery = useQuery({ ...orpc.agentJobs.get.queryOptions({ input: { jobId } }), enabled: on, refetchInterval: 30_000 });
    const eventsInput = { jobId, limit: 5000, tail: true };
    const eventsQuery = useQuery({ ...orpc.agentJobs.events.queryOptions({ input: eventsInput }), enabled: on, refetchInterval: 30_000 });
    const accessQuery = useQuery({ ...orpc.projects.jobAccessRequests.queryOptions({ input: { jobId } }), enabled: on, refetchInterval: 30_000 });
    const childrenQuery = useQuery({
        ...orpc.agentJobs.children.queryOptions({ input: { jobId } }),
        enabled: on,
        refetchInterval: (query) => (query.state.data?.children.some((child) => !TERMINAL_STATES.includes(child.state)) ? 10_000 : 30_000),
    });

    const refetch = useMemo(
        () =>
            coalesce(() => {
                void queryClient.invalidateQueries({ queryKey: orpc.agentJobs.get.queryKey({ input: { jobId } }) });
                void queryClient.invalidateQueries({ queryKey: orpc.agentJobs.events.queryKey({ input: eventsInput }) });
                void queryClient.invalidateQueries({ queryKey: orpc.projects.jobAccessRequests.queryKey({ input: { jobId } }) });
                void queryClient.invalidateQueries({ queryKey: orpc.agentJobs.children.queryKey({ input: { jobId } }) });
            }),
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [jobId],
    );
    useEventStream(`/agent-jobs/events/stream?jobId=${encodeURIComponent(jobId)}`, refetch, [refetch]);

    const job = jobQuery.data?.job;
    const events = eventsQuery.data?.events ?? NO_EVENTS;
    const live = job ? !TERMINAL_STATES.includes(job.state) : false;
    const session = useMemo(() => buildSession(events, live), [events, live]);
    return {
        jobQuery,
        eventsQuery,
        job,
        events,
        accessRequests: accessQuery.data?.requests ?? NO_REQUESTS,
        children: childrenQuery.data?.children ?? NO_JOBS,
        parent: childrenQuery.data?.parent ?? null,
        session,
        live,
        // The job may still be validating or publishing after the agent's last turn: that is not a live session.
        sessionLive: live && !session.turns.at(-1)?.endedAt,
    };
}

export type JobSessionData = ReturnType<typeof useJobSession>;
