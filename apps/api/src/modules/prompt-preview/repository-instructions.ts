/**
 * Repository instructions, discovered at the API layer: the files a repository keeps for coding agents and contributors.
 *
 * The native agent runtime reads these files itself, so for it the platform only says they exist (no duplicated tokens).
 * Every other runtime gets the text, bounded: a big AGENTS.md can never crowd out the ticket.
 */
import type { WorkerRuntime } from '@/core/agent-runtime/worker/worker-runtime.interface';

/** In precedence order: the first is the project's own agent guide, then the other conventions agents look for. */
export const REPOSITORY_INSTRUCTION_FILES = ['AGENTS.md', 'CLAUDE.md', '.github/copilot-instructions.md', 'CONTRIBUTING.md', '.cursorrules'] as const;

export const MAX_REPOSITORY_INSTRUCTIONS_CHARS = 6000;
const PER_FILE_STDOUT = 48_000;

export interface InstructionFile {
    path: string;
    text: string;
}

export interface RepositoryInstructions {
    /** The bounded prompt block (a pointer for a runtime that reads the files itself, empty when there are none). */
    text: string;
    files: string[];
    /** Files found but left out because the block is bounded. */
    omitted: string[];
}

/**
 * Render the discovered files. Identical content is only rendered once (a root AGENTS.md and a copy under `.github` are
 * the same instruction). A file that is a short pointer to another candidate ("see CONTRIBUTING.md") is left to the file
 * it names, so the agent does not read a stub twice.
 */
export function renderRepositoryInstructions(files: readonly InstructionFile[], options: { nativeReads?: boolean; maxChars?: number } = {}): RepositoryInstructions {
    const maxChars = Math.max(200, options.maxChars ?? MAX_REPOSITORY_INSTRUCTIONS_CHARS);
    const ordered = REPOSITORY_INSTRUCTION_FILES.flatMap((path) => files.filter((file) => file.path === path));
    const unique: InstructionFile[] = [];
    const seen = new Set<string>();
    for (const file of ordered) {
        const text = file.text.trim();
        if (!text) continue;
        const normalized = text.replace(/\s+/g, ' ');
        if (seen.has(normalized)) continue;
        seen.add(normalized);
        unique.push({ path: file.path, text });
    }
    const meaningful = unique.filter((file) => !(unique.length > 1 && file.text.length < 200 && REPOSITORY_INSTRUCTION_FILES.some((path) => path !== file.path && file.text.includes(path))));
    if (!meaningful.length) return { text: '', files: [], omitted: [] };
    if (options.nativeReads) {
        return {
            text: `This checkout carries repository instructions at ${meaningful.map((file) => `\`${file.path}\``).join(', ')}. Read them from the workspace before you start; they win over your general habits.
Do not change them unless the task itself is about them.`,
            files: meaningful.map((file) => file.path),
            omitted: [],
        };
    }
    const parts: string[] = ['These are the repository\'s own instructions for people and agents changing it. Follow them for this task.'];
    const used: string[] = [];
    const omitted: string[] = [];
    let budget = maxChars;
    for (const file of meaningful) {
        const heading = `### ${file.path}`;
        const room = budget - heading.length - 2;
        if (room <= 0) {
            omitted.push(file.path);
            continue;
        }
        const body = file.text.length > room ? `${file.text.slice(0, room).trimEnd()}\n\n[… ${file.path} cut at ${room} characters …]` : file.text;
        parts.push(heading, body);
        used.push(file.path);
        budget -= heading.length + body.length + 2;
    }
    if (omitted.length) parts.push(`_Also present but left out to keep the prompt bounded: ${omitted.map((path) => `\`${path}\``).join(', ')}._`);
    return { text: parts.join('\n\n'), files: used, omitted };
}

/** Parse the marker/cat stream of {@link readRepositoryInstructions}. */
export function parseInstructionStream(stream: string): InstructionFile[] {
    const files: InstructionFile[] = [];
    let current: { path: string; lines: string[] } | null = null;
    for (const line of stream.split('\n')) {
        const marker = /^@@AGENT_INSTRUCTION_FILE:(.+)$/.exec(line);
        if (marker) {
            if (current) files.push({ path: current.path, text: current.lines.join('\n') });
            current = { path: marker[1].trim(), lines: [] };
        } else if (current) current.lines.push(line);
    }
    if (current) files.push({ path: current.path, text: current.lines.join('\n') });
    return files;
}

/**
 * Read the candidate files from a seeded worker checkout. One bounded command; a missing file, a broken worker or an
 * oversized read yields no instructions rather than failing the run.
 */
export async function readRepositoryInstructions(runtime: WorkerRuntime, workerId: string, options: { nativeReads?: boolean; maxChars?: number; dir?: string } = {}): Promise<RepositoryInstructions> {
    const dir = options.dir ?? '/workspace';
    const shellQuote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;
    const command = REPOSITORY_INSTRUCTION_FILES.map((path) => `if [ -f ${shellQuote(path)} ]; then printf '\\n@@AGENT_INSTRUCTION_FILE:%s\\n' ${shellQuote(path)}; head -c ${PER_FILE_STDOUT} ${shellQuote(path)}; fi`).join('; ');
    try {
        const result = await runtime.exec(workerId, ['sh', '-c', command], { workingDir: dir, maxStdoutBytes: 400_000, timeoutMs: 5_000 });
        if (result.exitCode !== 0) return { text: '', files: [], omitted: [] };
        return renderRepositoryInstructions(parseInstructionStream(result.stdout.toString('utf8')), options);
    } catch {
        return { text: '', files: [], omitted: [] };
    }
}
