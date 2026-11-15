import { useMemo } from 'react';
import type { TranscriptController } from '@/components/session/transcript-controller';
import type { JobDetail } from '@/components/session/use-job-session';
import { transcriptCheckpoints } from '@/lib/job-cockpit';
import type { JobEvent, Session } from '@/lib/session';
import { AnnotationsPanel } from './annotations';
import { CheckpointPanel, StoredCheckpoints } from './checkpoints';
import { TelemetryPanel } from './telemetry-summary';
import { WaterfallPanel } from './waterfall';

/** The run's shape: a waterfall of turns and calls, telemetry, the step scrubber, and the notes kept on this session. */
export function FlowPanel({ job, session, live, now, controller, events }: { job: JobDetail; session: Session; live: boolean; now: number; controller: TranscriptController; events: readonly JobEvent[] }) {
    const checkpoints = useMemo(() => transcriptCheckpoints(session), [session]);
    return (
        <div className="grid gap-5">
            <WaterfallPanel session={session} live={live} now={now} controller={controller} />
            <TelemetryPanel events={events} />
            <CheckpointPanel session={session} controller={controller} />
            <StoredCheckpoints job={job} />
            <AnnotationsPanel jobId={job.id} checkpoints={checkpoints} controller={controller} />
        </div>
    );
}
