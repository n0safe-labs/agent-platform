import { describe, expect, it } from 'vitest';
import { bundleBaseName, bundleFiles, bundleMarkdown, bundleZip, createZip, crc32 } from './job-bundle';
import type { Session } from './session';

const session: Session = {
    turns: [],
    items: [{ kind: 'text', key: 'm-1', at: '2026-01-01T10:01:00.000Z', text: 'I fixed the retry.' }],
    startedAt: '2026-01-01T10:00:00.000Z',
    endedAt: '2026-01-01T10:02:00.000Z',
    toolCount: 2,
    toolErrors: 1,
    task: 'Fix the checkout retry',
    usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150, requests: 2 },
    changes: [{ repository: 'acme/shop', files: [{ path: 'src/pay.ts', status: 'modified', additions: 4, deletions: 1 }], total: 1 }],
    seeded: [],
    issues: [],
    refused: [],
    spawnedChildIds: [],
};

const job = {
    id: 'job-1',
    sourceRef: 'acme/shop#7',
    issueTitle: 'Checkout crashes',
    state: 'FAILED',
    repositoryFullName: 'acme/shop',
    role: 'issue_solver',
    agentProvider: 'anthropic',
    agentModel: 'claude',
    branchName: 'agent/checkout',
    failureKind: 'timeout',
    failureMessage: 'The suite timed out.',
    attempts: 2,
    maxAttempts: 3,
    durationMs: 120_000,
    createdAt: '2026-01-01T09:59:00.000Z',
};

const pin = {
    eventId: 'e1',
    seq: 12,
    type: 'agent.tool.started',
    level: 'info',
    message: 'ran the tests',
    at: '2026-01-01T10:01:30.000Z',
    note: 'This is where it stalled.',
    pinnedAt: '2026-01-01T10:02:00.000Z',
};

describe('job bundle files', () => {
    it('always writes the same five files with the job facts, failure and diff stats', () => {
        const files = bundleFiles({ job, session, annotations: [pin], origin: 'https://dash.test', exportedAt: '2026-01-01T11:00:00.000Z' });
        expect(files.map((file) => file.name)).toEqual(['job.md', 'transcript.md', 'failure.md', 'changes.md', 'annotations.md']);
        const [summary, transcript, failure, changes, annotations] = files;
        expect(summary?.content).toContain('https://dash.test/jobs/job-1');
        expect(summary?.content).toContain('Attempts: 2 of 3');
        expect(summary?.content).toContain('Tool calls: 2 (1 failed)');
        expect(transcript?.content).toContain('I fixed the retry.');
        expect(failure?.content).toContain('The suite timed out.');
        expect(failure?.content).toContain('Timed out');
        expect(changes?.content).toContain('- `src/pay.ts` modified (+4 −1)');
        expect(changes?.content).toContain('Total: 1 file, +4 −1');
        expect(annotations?.content).toContain('This is where it stalled.');
        expect(bundleBaseName(job)).toBe('acme-shop-7');
    });

    it('keeps an empty bundle honest instead of inventing content', () => {
        const empty: Session = { ...session, items: [], changes: [], toolCount: 0, toolErrors: 0, usage: null, task: null };
        const files = bundleFiles({ job: { ...job, state: 'SUCCEEDED', failureKind: null, failureMessage: null }, session: empty, annotations: [] });
        expect(files.find((file) => file.name === 'failure.md')?.content).toContain('No failure message was recorded.');
        expect(files.find((file) => file.name === 'changes.md')?.content).toContain('No changed files were recorded.');
        expect(files.find((file) => file.name === 'annotations.md')?.content).toContain('No events were pinned');
    });

    it('joins the same sections into one Markdown download', () => {
        const markdown = bundleMarkdown({ job, session, annotations: [pin] });
        expect(markdown).toContain('# Job bundle: acme/shop#7');
        expect(markdown).toContain('<!-- transcript.md -->');
        expect(markdown).toContain('# Pinned events and annotations');
    });
});

describe('zip writer', () => {
    it('computes the standard CRC of a known string', () => {
        expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
    });

    it('writes a readable stored archive with a central directory', () => {
        const bytes = createZip([{ name: 'a.txt', content: 'hello' }]);
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        expect(view.getUint32(0, true)).toBe(0x04034b50);
        expect(view.getUint16(6, true) & 0x0800).toBe(0x0800);
        expect(view.getUint32(14, true)).toBe(crc32(new TextEncoder().encode('hello')));
        const eocd = bytes.length - 22;
        expect(view.getUint32(eocd, true)).toBe(0x06054b50);
        expect(view.getUint16(eocd + 10, true)).toBe(1);
        expect(new TextDecoder().decode(bytes.slice(30, 35))).toBe('a.txt');
        const zip = bundleZip({ job, session });
        expect(new TextDecoder().decode(zip).includes('annotations.md')).toBe(true);
    });
});
