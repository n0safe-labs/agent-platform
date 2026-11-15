/**
 * Dry-run previews for write and shell calls.
 *
 * Pure functions: nothing here touches the filesystem or spawns a process.
 * Write previews normalize the path and produce a bounded unified diff against
 * the previous content. Shell previews normalize whitespace and flag known
 * destructive command shapes.
 */

export interface WritePreviewInput {
    path: string;
    content: string;
    /** `undefined`/`null` means the file is new; a string is the prior content. */
    previousContent?: string | null;
}

export interface ShellPreviewInput {
    command: string;
    cwd?: string;
}

export type PreviewInput =
    | ({ kind: 'write' } & WritePreviewInput)
    | ({ kind: 'shell' } & ShellPreviewInput);

export interface DryRunPreview {
    kind: 'write' | 'shell';
    /** Human-readable, normalized one-line summary. */
    summary: string;
    destructive: boolean;
    /** Stable reason codes; no command or secret values beyond the preview itself. */
    reasons: string[];
    /** Always false: a preview never executes the call. */
    executes: false;
    path?: string;
    command?: string;
    cwd?: string;
    bytes?: number;
    diff?: string;
    truncated?: boolean;
}

export interface PreviewOptions {
    /** Maximum diff body lines before truncation. Defaults to 200. */
    maxDiffLines?: number;
}

const DEFAULT_MAX_DIFF_LINES = 200;
const MAX_PREVIEW_LINE_CHARS = 500;

interface DestructivePattern {
    reason: string;
    pattern: RegExp;
}

const SHELL_PATTERNS: readonly DestructivePattern[] = [
    { reason: 'recursive-delete', pattern: /\brm\b/ },
    { reason: 'git-reset-hard', pattern: /\bgit\s+reset\s+--hard\b/ },
    { reason: 'git-clean-force', pattern: /\bgit\s+clean\s+-[a-z]*f/ },
    { reason: 'git-force-push', pattern: /\bgit\s+push\b[^&|;]*--force\b/ },
    { reason: 'git-checkout-discard', pattern: /\bgit\s+checkout\s+--\s+\./ },
    { reason: 'disk-format', pattern: /\b(?:mkfs|fdisk|parted)\b/ },
    { reason: 'system-power', pattern: /\b(?:shutdown|reboot|halt)\b/ },
    { reason: 'raw-disk-write', pattern: /\bdd\b[^&|;]*\bof=/ },
    { reason: 'raw-device-write', pattern: />\s*\/dev\/(?:sd|nvme|hd)/ },
    { reason: 'open-permissions', pattern: /\bchmod\s+-R\s+777\s+\// },
    { reason: 'pipes-to-shell', pattern: /\b(?:curl|wget)\b[^|]*\|\s*(?:sudo\s+)?(?:ba)?sh\b/ },
    { reason: 'privilege-escalation', pattern: /\bsudo\b/ },
    { reason: 'database-destructive', pattern: /\b(?:drop|truncate)\s+(?:table|database)\b/ },
    { reason: 'package-publish', pattern: /\b(?:npm|yarn|pnpm)\s+publish\b/ },
    { reason: 'truncate-file', pattern: /\btruncate\s+-s\s*0\b/ },
    { reason: 'shred', pattern: /\bshred\b/ },
    { reason: 'find-delete', pattern: /\bfind\b[^&|;]*\s-delete\b/ },
    { reason: 'xargs-delete', pattern: /\bxargs\b[^&|;]*\brm\b/ },
    { reason: 'fork-bomb', pattern: /:\(\)\s*\{\s*:\|:&\s*\};:/ },
];

export function previewToolCall(input: PreviewInput, options: PreviewOptions = {}): DryRunPreview {
    if (input.kind === 'write') return previewWrite(input, options);
    if (input.kind === 'shell') return previewShell(input);
    throw new TypeError(`unsupported preview kind: ${String((input as { kind?: string }).kind)}`);
}

export function previewWrite(input: WritePreviewInput, options: PreviewOptions = {}): DryRunPreview {
    if (typeof input.path !== 'string') throw new TypeError('write preview needs a string path');
    if (typeof input.content !== 'string') throw new TypeError('write preview needs string content');
    if (input.previousContent !== undefined && input.previousContent !== null && typeof input.previousContent !== 'string') {
        throw new TypeError('write preview previousContent must be a string, null or undefined');
    }

    const normalized = normalizePreviewPath(input.path);
    const reasons: string[] = [];
    if (normalized.path.length === 0) reasons.push('empty-path');
    if (normalized.absolute) reasons.push('absolute-path');
    if (normalized.traversal) reasons.push('path-traversal');

    const previous = input.previousContent ?? null;
    if (previous !== null && previous !== input.content) {
        reasons.push(input.content.length === 0 ? 'deletes-content' : 'overwrites-content');
    }

    const diff = buildDiff(previous, input.content, normalized.path, options.maxDiffLines ?? DEFAULT_MAX_DIFF_LINES);
    const bytes = Buffer.byteLength(input.content, 'utf8');

    return {
        kind: 'write',
        summary: `write ${normalized.path || '(empty path)'} (${bytes} bytes${reasons.length > 0 ? ', destructive' : ''})`,
        destructive: reasons.length > 0,
        reasons,
        executes: false,
        path: normalized.path,
        bytes,
        diff: diff.text,
        truncated: diff.truncated,
    };
}

export function previewShell(input: ShellPreviewInput): DryRunPreview {
    if (typeof input.command !== 'string') throw new TypeError('shell preview needs a string command');
    const normalized = normalizeShellCommand(input.command);
    const reasons: string[] = [];
    if (normalized.length === 0) reasons.push('empty-command');

    for (const candidate of SHELL_PATTERNS) {
        if (candidate.pattern.test(normalized)) reasons.push(candidate.reason);
    }

    return {
        kind: 'shell',
        summary: `shell ${normalized || '(empty command)'}${reasons.length > 0 ? ' (destructive)' : ''}`,
        destructive: reasons.length > 0,
        reasons: [...new Set(reasons)],
        executes: false,
        command: normalized,
        cwd: typeof input.cwd === 'string' && input.cwd.trim().length > 0 ? input.cwd : undefined,
    };
}

export function normalizePreviewPath(raw: string): { path: string; absolute: boolean; traversal: boolean } {
    const replaced = raw.trim().replace(/\\/g, '/');
    if (replaced.length === 0) return { path: '', absolute: false, traversal: false };

    const absolute = replaced.startsWith('/') || /^[a-zA-Z]:\//.test(replaced);
    const stack: string[] = [];
    let traversal = false;

    for (const segment of replaced.split('/')) {
        if (segment.length === 0 || segment === '.') continue;
        if (segment === '..') {
            if (stack.length === 0) traversal = true;
            else stack.pop();
            continue;
        }
        stack.push(segment);
    }

    return { path: stack.join('/'), absolute, traversal };
}

export function normalizeShellCommand(command: string): string {
    return command.trim().replace(/\s+/g, ' ');
}

interface DiffResult {
    text: string;
    truncated: boolean;
}

function buildDiff(previous: string | null, next: string, path: string, maxLines: number): DiffResult {
    const previousLines = splitLines(previous ?? '');
    const nextLines = splitLines(next);

    let prefix = 0;
    while (prefix < previousLines.length && prefix < nextLines.length && previousLines[prefix] === nextLines[prefix]) {
        prefix += 1;
    }

    let suffix = 0;
    while (
        suffix < previousLines.length - prefix &&
        suffix < nextLines.length - prefix &&
        previousLines[previousLines.length - 1 - suffix] === nextLines[nextLines.length - 1 - suffix]
    ) {
        suffix += 1;
    }

    const removed = previousLines.slice(prefix, previousLines.length - suffix);
    const added = nextLines.slice(prefix, nextLines.length - suffix);
    if (removed.length === 0 && added.length === 0) return { text: '', truncated: false };

    const header = [
        `--- ${previous === null ? '/dev/null' : `a/${path}`}`,
        `+++ b/${path}`,
        `@@ -${prefix + 1},${removed.length} +${prefix + 1},${added.length} @@`,
    ];

    const body: string[] = [];
    for (const line of removed) body.push(`-${boundedLine(line)}`);
    for (const line of added) body.push(`+${boundedLine(line)}`);

    const truncated = body.length > maxLines;
    const visible = truncated ? body.slice(0, maxLines) : body;
    if (truncated) visible.push(`... (${body.length - maxLines} more diff lines)`);

    return { text: [...header, ...visible].join('\n'), truncated };
}

function splitLines(content: string): string[] {
    if (content.length === 0) return [];
    const normalized = content.replace(/\r\n/g, '\n');
    return normalized.endsWith('\n') ? normalized.slice(0, -1).split('\n') : normalized.split('\n');
}

function boundedLine(line: string): string {
    return line.length > MAX_PREVIEW_LINE_CHARS ? `${line.slice(0, MAX_PREVIEW_LINE_CHARS)}…` : line;
}
