import { oc } from '@orpc/contract';
import { agentJobListContract } from './list';
import { agentJobChildrenContract, agentJobGetContract } from './get';
import { agentJobCreateContract } from './create';
import { agentJobCancelContract, agentJobRetryContract, agentJobAnswerContract } from './actions';
import { agentJobEventsContract } from './events';
import {
    agentJobCheckpointsContract,
    agentJobPauseContract,
    agentJobReplayContract,
    agentJobResumeContract,
    agentJobSetPriorityContract,
    agentJobSteerContract,
} from './control';
import { agentJobSpawnContract } from './subagents';
import { agentJobHandoffContract } from './handoff';
import { agentSimilarIssuesContract } from './similar';
import { assignItemsContract, assignOptionsContract } from './assign';
import { jobSavedViewCreateContract, jobSavedViewRemoveContract, jobSavedViewsListContract, jobSavedViewUpdateContract } from './saved-views';
import {
    agentRepositoryConfigListContract,
    agentRepositoryConfigUpsertContract,
    agentRuntimeHealthContract,
    agentRuntimeCapabilitiesContract,
    agentPricingContract,
} from './platform';

/**
 * Agent Jobs Contract - Self-hosted coding-agent orchestration.
 *
 * Live updates are delivered over SSE (`/agent-jobs/events/stream` and
 * `/agent-events/stream`), not through this contract.
 *
 * Routes: /agent-jobs/*
 */
export const agentJobsContract = oc.tag('Agent Jobs').prefix('/agent-jobs').router({
    list: agentJobListContract,
    get: agentJobGetContract,
    children: agentJobChildrenContract,
    create: agentJobCreateContract,
    cancel: agentJobCancelContract,
    retry: agentJobRetryContract,
    answer: agentJobAnswerContract,
    setPriority: agentJobSetPriorityContract,
    pause: agentJobPauseContract,
    resume: agentJobResumeContract,
    steer: agentJobSteerContract,
    replay: agentJobReplayContract,
    checkpoints: agentJobCheckpointsContract,
    events: agentJobEventsContract,
    spawn: agentJobSpawnContract,
    handoff: agentJobHandoffContract,
    similar: agentSimilarIssuesContract,
    listSavedViews: jobSavedViewsListContract,
    createSavedView: jobSavedViewCreateContract,
    updateSavedView: jobSavedViewUpdateContract,
    removeSavedView: jobSavedViewRemoveContract,
    assignOptions: assignOptionsContract,
    assignItems: assignItemsContract,
    runtimeHealth: agentRuntimeHealthContract,
    runtimeCapabilities: agentRuntimeCapabilitiesContract,
    pricing: agentPricingContract,
    listRepositories: agentRepositoryConfigListContract,
    upsertRepository: agentRepositoryConfigUpsertContract,
});

export type AgentJobsContract = typeof agentJobsContract;

export * from './schemas';
export * from './list';
export * from './get';
export * from './create';
export * from './actions';
export * from './control';
export * from './events';
export * from './subagents';
export * from './handoff';
export * from './similar';
export * from './saved-views';
export * from './assign';
export * from './platform';
export * from './questions';
export * from './present';
export * from './pricing';
export * from './side-channel';
