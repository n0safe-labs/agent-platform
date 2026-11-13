import { Link } from '@tanstack/react-router';
import { ChevronRightIcon, ListChecksIcon } from 'lucide-react';
import { ROLE_LABEL } from '@/lib/format';
import { CardFrame } from './frame';
import { JobStateBadge, useLiveJob, type JobItem } from './job-card';
import type { AssistantCard } from './types';

type JobsCard = Extract<AssistantCard, { type: 'jobs' }>;

function Row({ job }: { job: JobItem }) {
    const live = useLiveJob(job);
    return (
        <li>
            <Link to="/jobs/$jobId" params={{ jobId: job.id }} className="flex items-center gap-3 px-3.5 py-2.5 transition-colors hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none">
                <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">{job.title}</p>
                    <p className="truncate text-xs text-muted-foreground">{[ROLE_LABEL[job.role] ?? job.role, job.repository].filter(Boolean).join(' · ')}</p>
                </div>
                <JobStateBadge state={live.state} waitingFor={live.waitingFor} />
                <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            </Link>
        </li>
    );
}

export function JobsCardView({ card }: { card: JobsCard }) {
    return (
        <CardFrame icon={<ListChecksIcon />} title="Jobs" meta={<span>{card.items.length}</span>}>
            {card.items.length ? <ul className="divide-y">{card.items.map((job) => <Row key={job.id} job={job} />)}</ul> : <p className="px-3.5 py-3 text-muted-foreground">No job found.</p>}
        </CardFrame>
    );
}
