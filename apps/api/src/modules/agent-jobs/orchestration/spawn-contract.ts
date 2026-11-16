/**
 * The contract for handing work to a sub-agent.
 *
 * A parent agent asks for a child by describing the task, the role and the artifacts the child starts with. The child
 * answers with a handoff (`handoff.ts`): a summary, the files it touched, tests it ran, blockers and artifacts. Both
 * sides are untrusted input, so every field is bounded, paths stay relative and unknown fields are refused instead of
 * being silently dropped.
 *
 * Pure: this file never starts a job. `AgentSpawnService` validates a request here before it reserves capacity or
 * writes anything, so a refused contract leaves no orphan issue behind.
 */
import { z } from 'zod';
import { HANDOFF_LIMITS, handoffSchema, type Handoff } from './handoff';

export const SPAWN_LIMITS = {
    title: 200,
    task: 8_000,
    artifacts: 50,
    artifactName: 300,
    summary: HANDOFF_LIMITS.summary,
} as const;

const relativePath = z
    .string()
    .trim()
    .min(1)
    .max(1_024)
    .refine((value) => !value.startsWith('/') && !value.startsWith('\\') && !/^[A-Za-z]:[\\/]/.test(value) && !value.split(/[\\/]/).includes('..'), {
        message: 'path must be relative and cannot contain ".."',
    });

/** An artifact a parent passes down: a locator plus what it is, never a credential or an inline blob. */
export const spawnArtifactSchema = z
    .object({
        name: z.string().trim().min(1).max(SPAWN_LIMITS.artifactName),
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
    .refine((artifact) => artifact.path !== undefined || artifact.url !== undefined, { message: 'artifact needs a path or a url' });

export const spawnRoleSchema = z.enum(['issue_solver', 'code_reviewer', 'issue_triage', 'qa_tester', 'investigator']);

export const spawnInputSchema = z
    .object({
        parentJobId: z.string().trim().min(1).max(80),
        title: z.string().trim().min(3).max(SPAWN_LIMITS.title),
        task: z.string().trim().min(1).max(SPAWN_LIMITS.task),
        role: spawnRoleSchema.default('issue_solver'),
        /** Where the child works; omitted means the parent's own scope. */
        repository: z.string().trim().min(1).max(260).optional(),
        platform: z
            .string()
            .trim()
            .max(64)
            .regex(/^[a-z][a-z0-9-]*$/)
            .optional(),
        /** What the parent already knows; the child may read them but they are not re-uploaded. */
        artifacts: z.array(spawnArtifactSchema).max(SPAWN_LIMITS.artifacts).default([]),
    })
    .strict();

export type SpawnInput = z.infer<typeof spawnInputSchema>;
export type SpawnArtifact = z.infer<typeof spawnArtifactSchema>;

export interface SpawnIssue {
    path: string;
    message: string;
}

export type SpawnValidation = { ok: true; value: SpawnInput } | { ok: false; issues: SpawnIssue[] };

const toIssues = (error: z.ZodError): SpawnIssue[] => error.issues.map((issue) => ({ path: issue.path.map(String).join('.'), message: issue.message }));

/** Validate a spawn request as it arrived. Invalid input is reported, never thrown. */
export function validateSpawn(input: unknown): SpawnValidation {
    const parsed = spawnInputSchema.safeParse(input);
    if (!parsed.success) return { ok: false, issues: toIssues(parsed.error) };
    const names = parsed.data.artifacts.map((artifact) => artifact.name.toLowerCase());
    const duplicate = names.find((name, index) => names.indexOf(name) !== index);
    if (duplicate) return { ok: false, issues: [{ path: 'artifacts', message: `duplicate artifact name: ${duplicate}` }] };
    return { ok: true, value: parsed.data };
}

export function assertSpawn(input: unknown): SpawnInput {
    const result = validateSpawn(input);
    if (!result.ok) throw new Error(`invalid spawn contract: ${formatSpawnIssues(result.issues)}`);
    return result.value;
}

export function formatSpawnIssues(issues: readonly SpawnIssue[]): string {
    return issues.map((issue) => (issue.path ? `${issue.path}: ${issue.message}` : issue.message)).join('; ');
}

/** The output contract a child must answer with. Same shape as a normal handoff, so one validator serves both. */
export const spawnOutputSchema = handoffSchema;
export type SpawnOutput = Handoff;

/** Validate a child's answer before its artifacts are attached to the parent. */
export function validateSpawnOutput(input: unknown): { ok: true; value: SpawnOutput } | { ok: false; issues: SpawnIssue[] } {
    const parsed = spawnOutputSchema.safeParse(input);
    return parsed.success ? { ok: true, value: parsed.data } : { ok: false, issues: toIssues(parsed.error) };
}

export interface PreparedSpawn {
    contract: SpawnInput;
    output: { schema: 'handoff'; limits: typeof HANDOFF_LIMITS };
    artifacts: SpawnArtifact[];
    /** One line a parent may show the child in its prompt. */
    note: string;
}

/**
 * Everything a caller needs before starting the child: the sanitized contract, the output it must return, the artifact
 * locators to copy and a line describing both. Throws only when the contract is invalid.
 */
export function prepareSpawn(input: unknown): PreparedSpawn {
    const contract = assertSpawn(input);
    const artifacts = contract.artifacts.map((artifact) => ({ ...artifact }));
    const where = contract.repository ? ` in ${contract.platform ? `${contract.platform}:` : ''}${contract.repository}` : '';
    const carried = artifacts.length ? ` It starts with ${artifacts.length} artifact${artifacts.length === 1 ? '' : 's'}: ${artifacts.map((artifact) => artifact.name).join(', ')}.` : '';
    return {
        contract,
        output: { schema: 'handoff', limits: HANDOFF_LIMITS },
        artifacts,
        note: `Delegated to a ${contract.role}${where}: ${contract.title}.${carried} Answer with a handoff: summary, status, files, tests, blockers and artifacts.`,
    };
}
