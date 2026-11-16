import { z } from 'zod';
import { HARNESS_HOOK_EVENTS } from './spec';

/** Reusable named hook commands, stored as documents of kind `harness-hook` and attached to a harness phase. */
export const HARNESS_HOOK_LIBRARY_KIND = 'harness-hook';

export const harnessHookLibraryEntrySchema = z.object({
    name: z.string().trim().min(1).max(120),
    command: z.string().trim().min(1).max(500),
    event: z.enum(HARNESS_HOOK_EVENTS).default('after_tool'),
    /** Tool globs; empty means every tool. */
    tools: z.array(z.string().trim().min(1).max(120)).default([]),
    timeoutMs: z.number().int().min(100).max(120_000).default(30_000),
    description: z.string().trim().max(500).default(''),
});
export type HarnessHookLibraryEntry = z.infer<typeof harnessHookLibraryEntrySchema>;
export type HarnessHookLibraryEntryInput = z.input<typeof harnessHookLibraryEntrySchema>;

export const HARNESS_HOOK_SAFETY_CODES = [
    'destructive_rm',
    'pipe_to_shell',
    'privilege_escalation',
    'force_push',
    'disk_write',
    'system_power',
    'fork_bomb',
    'unsafe_permissions',
    'git_reset_hard',
    'data_exfiltration',
    'shell_eval',
] as const;
export type HarnessHookSafetyCode = (typeof HARNESS_HOOK_SAFETY_CODES)[number];

export const harnessHookSafetyIssueSchema = z.object({
    code: z.enum(HARNESS_HOOK_SAFETY_CODES),
    severity: z.enum(['error', 'warning']),
    message: z.string(),
});
export type HarnessHookSafetyIssue = z.infer<typeof harnessHookSafetyIssueSchema>;

export const harnessHookSafetySchema = z.object({
    safe: z.boolean(),
    issues: z.array(harnessHookSafetyIssueSchema),
});
export type HarnessHookSafety = z.infer<typeof harnessHookSafetySchema>;

interface Rule {
    code: HarnessHookSafetyCode;
    severity: 'error' | 'warning';
    pattern: RegExp;
    message: string;
}

const RULES: readonly Rule[] = [
    {
        code: 'destructive_rm',
        severity: 'error',
        pattern: /\brm\s+(?:-[a-zA-Z]*[rf][a-zA-Z]*\s+)*(?:\/|~|\$HOME|\*)(?:\s|$)/i,
        message: 'recursive delete of a root, home or wildcard path',
    },
    {
        code: 'pipe_to_shell',
        severity: 'error',
        pattern: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|ksh|node|python[0-9.]*|ruby|perl)\b/i,
        message: 'downloads a script and pipes it into an interpreter',
    },
    {
        code: 'privilege_escalation',
        severity: 'error',
        pattern: /\b(?:sudo|doas|pkexec)\b/i,
        message: 'requests elevated privileges inside the sandbox',
    },
    {
        code: 'force_push',
        severity: 'error',
        pattern: /\bgit\s+push\b[^\n]*(?:--force\b|(?:^|\s)-f(?:\s|$))/i,
        message: 'force-pushes a branch, rewriting shared history',
    },
    {
        code: 'disk_write',
        severity: 'error',
        pattern: /\b(?:dd\s+if=|mkfs(?:\.\w+)?\b|>\s*\/dev\/(?:sd|nvme|vd))/i,
        message: 'writes directly to a block device',
    },
    {
        code: 'system_power',
        severity: 'error',
        pattern: /\b(?:shutdown|reboot|halt|poweroff|init\s+0)\b/i,
        message: 'powers off or restarts the host',
    },
    {
        code: 'fork_bomb',
        severity: 'error',
        pattern: /:\s*\(\s*\)\s*\{.*\|.*&\s*\}/,
        message: 'looks like a fork bomb',
    },
    {
        code: 'unsafe_permissions',
        severity: 'warning',
        pattern: /\bchmod\s+(?:-[A-Za-z]+\s+)*(?:777|a\+rwx)\b/i,
        message: 'makes files world-writable',
    },
    {
        code: 'git_reset_hard',
        severity: 'warning',
        pattern: /\bgit\s+(?:reset\s+--hard|clean\s+-[a-zA-Z]*f)/i,
        message: 'discards uncommitted work',
    },
    {
        code: 'data_exfiltration',
        severity: 'warning',
        pattern: /\b(?:cat|tar|zip)\b[^\n|]*\|\s*(?:curl|wget|nc|ncat)\b/i,
        message: 'streams local data to the network',
    },
    {
        code: 'shell_eval',
        severity: 'warning',
        pattern: /\beval\b/i,
        message: 'evaluates a dynamically built command',
    },
];

/** Static safety review of one hook command. Errors block attachment; warnings are shown and allowed. */
export function lintHarnessHookCommand(command: string): HarnessHookSafety {
    const issues = RULES.filter((rule) => rule.pattern.test(command)).map((rule) => ({
        code: rule.code,
        severity: rule.severity,
        message: rule.message,
    }));
    return { safe: issues.every((issue) => issue.severity !== 'error'), issues };
}

export const harnessHookLibraryItemSchema = z.object({
    key: z.string(),
    scope: z.string(),
    version: z.number(),
    entry: harnessHookLibraryEntrySchema,
    safety: harnessHookSafetySchema,
});
export type HarnessHookLibraryItem = z.infer<typeof harnessHookLibraryItemSchema>;
