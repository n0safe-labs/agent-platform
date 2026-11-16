/**
 * A job package: what the run was, its transcript, what failed, the diff stats and the pinned annotations, as one
 * Markdown file or as a ZIP of small files. Pure, including the ZIP writer (stored entries, no compression), so the
 * exact bytes a person downloads are testable without a browser.
 */

import { duration, FAILURE_LABEL } from './format';
import type { EventPin } from './job-event-notes';
import type { Session } from './session';
import { sessionToMarkdown } from './session-export';

export type BundleJob = {
    id: string;
    sourceRef: string;
    issueTitle: string | null;
    state: string;
    repositoryFullName: string;
    role?: string | null;
    agentProvider?: string | null;
    agentModel?: string | null;
    branchName?: string | null;
    pullRequestUrl?: string | null;
    failureKind?: string | null;
    failureMessage?: string | null;
    attempts?: number;
    maxAttempts?: number;
    createdAt?: string | null;
    startedAt?: string | null;
    finishedAt?: string | null;
    durationMs?: number | null;
};

export type BundleInput = {
    job: BundleJob;
    session: Session;
    annotations?: readonly EventPin[];
    origin?: string;
    exportedAt?: string;
};

export type BundleFile = { name: string; content: string };

const slug = (job: Pick<BundleJob, 'sourceRef'>): string =>
    job.sourceRef.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'job';

export const bundleBaseName = slug;

const oneLine = (value: string): string => value.replace(/\s+/g, ' ').trim();

function jobFile(input: BundleInput): string {
    const { job, session } = input;
    const lines = [`# ${job.sourceRef}${job.issueTitle ? `: ${oneLine(job.issueTitle)}` : ''}`, ''];
    const facts = [
        `State: ${job.state.toLowerCase().replace(/_/g, ' ')}`,
        `Repository: ${job.repositoryFullName}`,
        job.role ? `Role: ${job.role}` : '',
        job.agentProvider ? `Provider: ${job.agentProvider}${job.agentModel ? ` (${job.agentModel})` : ''}` : '',
        `Attempts: ${job.attempts ?? 0} of ${job.maxAttempts ?? '—'}`,
        job.createdAt ? `Created: ${job.createdAt}` : '',
        job.startedAt ? `Started: ${job.startedAt}` : '',
        job.finishedAt ? `Finished: ${job.finishedAt}` : '',
        typeof job.durationMs === 'number' ? `Took: ${duration(job.durationMs)}` : '',
        `Tool calls: ${session.toolCount}${session.toolErrors ? ` (${session.toolErrors} failed)` : ''}`,
        job.branchName ? `Branch: \`${job.branchName}\`` : '',
        job.pullRequestUrl ? `Pull request: ${job.pullRequestUrl}` : '',
        input.origin ? `Link: ${input.origin.replace(/\/$/, '')}/jobs/${job.id}` : '',
        input.exportedAt ? `Exported: ${input.exportedAt}` : '',
    ].filter(Boolean);
    lines.push(facts.map((fact) => `- ${fact}`).join('\n'), '');
    return lines.join('\n').trimEnd() + '\n';
}

function failureFile(input: BundleInput): string {
    const { job } = input;
    const lines = ['# Failure', '', `State: ${job.state}`, `Kind: ${FAILURE_LABEL[job.failureKind ?? ''] ?? job.failureKind ?? 'none recorded'}`];
    lines.push('', job.failureMessage?.trim() || 'No failure message was recorded.', '');
    return lines.join('\n');
}

function changesFile(input: BundleInput): string {
    const { session } = input;
    const lines = ['# Diff stats', ''];
    if (!session.changes.length) {
        lines.push('No changed files were recorded.', '');
        return lines.join('\n');
    }
    let files = 0;
    let additions = 0;
    let deletions = 0;
    for (const change of session.changes) {
        lines.push(`## ${change.repository}${change.codePlatform ? ` (${change.codePlatform})` : ''}`, '');
        for (const file of change.files) {
            files += 1;
            additions += file.additions;
            deletions += file.deletions;
            lines.push(`- \`${file.path}\` ${file.status} (+${file.additions} −${file.deletions})`);
        }
        lines.push('');
    }
    lines.push(`Total: ${files} file${files === 1 ? '' : 's'}, +${additions} −${deletions}`, '');
    return lines.join('\n');
}

function annotationsFile(input: BundleInput): string {
    const pins = input.annotations ?? [];
    const lines = ['# Pinned events and annotations', ''];
    if (!pins.length) {
        lines.push('No events were pinned for this job.', '');
        return lines.join('\n');
    }
    for (const pin of pins) {
        lines.push(`## #${pin.seq} · ${pin.type} · ${pin.at}`, '');
        if (pin.message) lines.push(`> ${oneLine(pin.message).slice(0, 600)}`, '');
        lines.push(pin.note.trim() ? `Note: ${pin.note.trim()}` : 'No note.', '');
    }
    return lines.join('\n');
}

/** The predictable multi-file package. Every file is present, so a reader always finds the same layout. */
export function bundleFiles(input: BundleInput): BundleFile[] {
    return [
        { name: 'job.md', content: jobFile(input) },
        { name: 'transcript.md', content: sessionToMarkdown(input.job, input.session) },
        { name: 'failure.md', content: failureFile(input) },
        { name: 'changes.md', content: changesFile(input) },
        { name: 'annotations.md', content: annotationsFile(input) },
    ];
}

/** The single-file download: the same sections, separated, with the file name over each one. */
export function bundleMarkdown(input: BundleInput): string {
    const body = bundleFiles(input)
        .map((file) => `<!-- ${file.name} -->\n${file.content.trimEnd()}`)
        .join('\n\n---\n\n');
    return `# Job bundle: ${input.job.sourceRef}\n\n${body}\n`;
}

// ------------------------------------------------------------------ ZIP (stored entries)

const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
        let value = n;
        for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
        table[n] = value >>> 0;
    }
    return table;
})();

export function crc32(bytes: Uint8Array): number {
    let value = 0xffffffff;
    for (const byte of bytes) value = CRC_TABLE[(value ^ byte) & 0xff]! ^ (value >>> 8);
    return (value ^ 0xffffffff) >>> 0;
}

const encoder = new TextEncoder();

/** DOS date for 1980-01-01 and time 00:00; a fixed stamp keeps the archive byte-for-byte stable. */
const DOS_DATE = 0x21;
const DOS_TIME = 0;

export function createZip(files: ReadonlyArray<{ name: string; content: string | Uint8Array }>): Uint8Array {
    const entries = files.map((file) => {
        const name = encoder.encode(file.name);
        const data = typeof file.content === 'string' ? encoder.encode(file.content) : file.content;
        return { name, data, crc: crc32(data) };
    });
    const localSize = entries.reduce((sum, entry) => sum + 30 + entry.name.length + entry.data.length, 0);
    const centralSize = entries.reduce((sum, entry) => sum + 46 + entry.name.length, 0);
    const bytes = new Uint8Array(localSize + centralSize + 22);
    const view = new DataView(bytes.buffer);
    let offset = 0;
    const offsets: number[] = [];

    for (const entry of entries) {
        offsets.push(offset);
        view.setUint32(offset, 0x04034b50, true);
        view.setUint16(offset + 4, 20, true);
        view.setUint16(offset + 6, 0x0800, true);
        view.setUint16(offset + 8, 0, true);
        view.setUint16(offset + 10, DOS_TIME, true);
        view.setUint16(offset + 12, DOS_DATE, true);
        view.setUint32(offset + 14, entry.crc, true);
        view.setUint32(offset + 18, entry.data.length, true);
        view.setUint32(offset + 22, entry.data.length, true);
        view.setUint16(offset + 26, entry.name.length, true);
        view.setUint16(offset + 28, 0, true);
        bytes.set(entry.name, offset + 30);
        bytes.set(entry.data, offset + 30 + entry.name.length);
        offset += 30 + entry.name.length + entry.data.length;
    }

    const centralStart = offset;
    entries.forEach((entry, index) => {
        view.setUint32(offset, 0x02014b50, true);
        view.setUint16(offset + 4, 20, true);
        view.setUint16(offset + 6, 20, true);
        view.setUint16(offset + 8, 0x0800, true);
        view.setUint16(offset + 10, 0, true);
        view.setUint16(offset + 12, DOS_TIME, true);
        view.setUint16(offset + 14, DOS_DATE, true);
        view.setUint32(offset + 16, entry.crc, true);
        view.setUint32(offset + 20, entry.data.length, true);
        view.setUint32(offset + 24, entry.data.length, true);
        view.setUint16(offset + 28, entry.name.length, true);
        view.setUint16(offset + 30, 0, true);
        view.setUint16(offset + 32, 0, true);
        view.setUint16(offset + 34, 0, true);
        view.setUint16(offset + 36, 0, true);
        view.setUint32(offset + 38, 0, true);
        view.setUint32(offset + 42, offsets[index]!, true);
        bytes.set(entry.name, offset + 46);
        offset += 46 + entry.name.length;
    });

    view.setUint32(offset, 0x06054b50, true);
    view.setUint16(offset + 4, 0, true);
    view.setUint16(offset + 6, 0, true);
    view.setUint16(offset + 8, entries.length, true);
    view.setUint16(offset + 10, entries.length, true);
    view.setUint32(offset + 12, centralSize, true);
    view.setUint32(offset + 16, centralStart, true);
    view.setUint16(offset + 20, 0, true);
    return bytes;
}

export const bundleZip = (input: BundleInput): Uint8Array => createZip(bundleFiles(input));
