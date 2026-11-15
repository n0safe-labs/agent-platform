import { oc } from '@orpc/contract';
import { z } from 'zod';

export const saveReportInput = z.object({
    jobId: z.string().uuid(),
    /** Page title in the project's notes; defaults to the job's title. */
    title: z.string().trim().max(120).optional(),
});

export const saveReportOutput = z.object({
    docId: z.string(),
    title: z.string(),
    /** What the write became: `created`, `appended to`, `added an Agent note to`... */
    action: z.string(),
});

export const saveReportContract = oc
    .route({
        method: 'POST',
        path: '/save-report',
        summary: "Keep a succeeded job's result in the project's Project notes",
    })
    .input(saveReportInput)
    .output(saveReportOutput);

export const investigateFailureInput = z.object({
    jobId: z.string().uuid(),
});

export const investigateFailureOutput = z.object({
    jobId: z.string(),
    /** False when the investigation was already started: the same failed job always maps to one investigator. */
    created: z.boolean(),
});

export const investigateFailureContract = oc
    .route({
        method: 'POST',
        path: '/investigate-failure',
        summary: 'Start an investigator task for a failed job',
    })
    .input(investigateFailureInput)
    .output(investigateFailureOutput);

/** Actions a person takes on one finished job: keep its report, investigate its failure. Routes: /job-actions/* */
export const jobActionsContract = oc.tag('Job actions').prefix('/job-actions').router({
    saveReport: saveReportContract,
    investigateFailure: investigateFailureContract,
});
