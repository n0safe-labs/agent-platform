/**
 * Validation for the structured result a sub-agent hands back to its parent.
 *
 * Agents are untrusted: everything is bounded, paths must stay relative, artifacts must have a locator and unknown fields are
 * rejected instead of silently ignored. Invalid input is reported, never thrown from validateHandoff.
 */
import { z } from 'zod';

export const HANDOFF_LIMITS = {
    summary: 4_000,
    files: 200,
    fileSummary: 2_000,
    tests: 100,
    blockers: 50,
    artifacts: 50,
} as const;

const relativePath = z
    .string()
    .trim()
    .min(1)
    .max(1_024)
    .refine(
        (value) =>
            !value.startsWith('/') &&
            !value.startsWith('\\') &&
            !/^[A-Za-z]:[\\/]/.test(value) &&
            !value.split(/[\\/]/).includes('..'),
        { message: 'path must be relative and cannot contain ".."' },
    );

const fileSchema = z
    .object({
        path: relativePath,
        change: z.enum(['added', 'modified', 'deleted', 'renamed']).default('modified'),
        summary: z.string().trim().max(HANDOFF_LIMITS.fileSummary).default(''),
    })
    .strict();

const testSchema = z
    .object({
        name: z.string().trim().min(1).max(300),
        status: z.enum(['passed', 'failed', 'skipped', 'unknown']).default('unknown'),
        command: z.string().max(1_000).optional(),
        durationMs: z.number().min(0).optional(),
    })
    .strict();

const blockerSchema = z
    .object({
        summary: z.string().trim().min(1).max(1_000),
        severity: z.enum(['low', 'medium', 'high', 'critical']).default('medium'),
        needs: z.string().trim().max(1_000).optional(),
    })
    .strict();

const artifactSchema = z
    .object({
        name: z.string().trim().min(1).max(300),
        kind: z.enum(['patch', 'log', 'screenshot', 'report', 'other']).default('other'),
        path: relativePath.optional(),
        url: z
            .string()
            .trim()
            .max(2_048)
            .refine((value) => /^https?:\/\//i.test(value), { message: 'url must be http(s)' })
            .optional(),
    })
    .strict()
    .refine((artifact) => artifact.path !== undefined || artifact.url !== undefined, {
        message: 'artifact needs a path or a url',
    });

export const handoffSchema = z
    .object({
        summary: z.string().trim().min(1).max(HANDOFF_LIMITS.summary),
        status: z.enum(['success', 'partial', 'blocked', 'failed']).default('success'),
        files: z.array(fileSchema).max(HANDOFF_LIMITS.files).default([]),
        tests: z.array(testSchema).max(HANDOFF_LIMITS.tests).default([]),
        blockers: z.array(blockerSchema).max(HANDOFF_LIMITS.blockers).default([]),
        artifacts: z.array(artifactSchema).max(HANDOFF_LIMITS.artifacts).default([]),
    })
    .strict();

export type Handoff = z.infer<typeof handoffSchema>;

export interface HandoffIssue {
    path: string;
    message: string;
}

export type HandoffValidation = { ok: true; value: Handoff } | { ok: false; issues: HandoffIssue[] };

const toIssues = (error: z.ZodError): HandoffIssue[] =>
    error.issues.map((issue) => ({ path: issue.path.map(String).join('.'), message: issue.message }));

export function validateHandoff(input: unknown): HandoffValidation {
    const parsed = handoffSchema.safeParse(input);
    return parsed.success ? { ok: true, value: parsed.data } : { ok: false, issues: toIssues(parsed.error) };
}

export function parseHandoffJson(text: string): HandoffValidation {
    if (typeof text !== 'string') return { ok: false, issues: [{ path: '', message: 'handoff must be a JSON string' }] };
    try {
        return validateHandoff(JSON.parse(text));
    } catch {
        return { ok: false, issues: [{ path: '', message: 'handoff is not valid JSON' }] };
    }
}

export function formatHandoffIssues(issues: readonly HandoffIssue[]): string {
    return issues.map((issue) => (issue.path ? `${issue.path}: ${issue.message}` : issue.message)).join('; ');
}

export class HandoffError extends Error {
    constructor(readonly issues: HandoffIssue[]) {
        super(`invalid handoff: ${formatHandoffIssues(issues)}`);
        this.name = 'HandoffError';
    }
}

export function assertHandoff(input: unknown): Handoff {
    const result = validateHandoff(input);
    if (!result.ok) throw new HandoffError(result.issues);
    return result.value;
}
