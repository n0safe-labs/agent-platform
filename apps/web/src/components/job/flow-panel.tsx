import { useMemo } from 'react';
import type { TranscriptController } from '@/components/session/transcript-controller';
import { transcriptCheckpoints } from '@/lib/job-cockpit';
import type { Session } from '@/lib/session';
import { AnnotationsPanel } from './annotations';
import { CheckpointPanel } from './checkpoints';
import { WaterfallPanel } from './waterfall';

/** The run's shape: a waterfall of turns and calls, the step scrubber, and the notes kept on this session. */
export function FlowPanel({ jobId, session, live, now, controller }: { jobId: string; session: Session; live: boolean; now: number; controller: TranscriptController }) {
    const checkpoints = useMemo(() => transcriptCheckpoints(session), [session]);
    return (
        <div className="grid gap-5">
            <WaterfallPanel session={session} live={live} now={now} controller={controller} />
            <CheckpointPanel session={session} controller={controller} />
            <AnnotationsPanel jobId={jobId} checkpoints={checkpoints} controller={controller} />
        </div>
    );
}
