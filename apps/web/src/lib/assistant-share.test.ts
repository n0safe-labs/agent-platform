import { describe, expect, it } from 'vitest';
import { MAX_SNAPSHOT_MESSAGES, buildSnapshot, decodeSnapshot, encodeSnapshot, expiryLabel, shareUrl } from './assistant-share';
import { shareTranscript } from './share';

const now = new Date('2026-11-16T10:00:00Z');
const input = {
    title: 'Deploy check contact sam@example.com',
    scope: 'github:N0SAFE/deployer',
    messages: [
        { id: 'm1', role: 'user', createdAt: now.toISOString(), content: 'Send this to sam@example.com with token ghp_abcdefghijklmnop1234' },
        { id: 'm2', role: 'tool', createdAt: now.toISOString(), content: 'secret tool output' },
        { id: 'm3', role: 'assistant', createdAt: now.toISOString(), content: 'The file is at /home/sam/deployer/app.ts\n\n```ts\nconst x = 1;\n```' },
    ],
};

describe('conversation snapshots', () => {
    it('keeps only what the people wrote, redacted, without code or tool steps', () => {
        const snapshot = buildSnapshot(input, { now, ttl: '1h' });
        expect(snapshot.messages).toHaveLength(2);
        expect(snapshot.messages.map((message) => message.role)).toEqual(['user', 'assistant']);
        const text = JSON.stringify(snapshot);
        expect(text).not.toContain('sam@example.com');
        expect(text).not.toContain('ghp_abcdefghijklmnop1234');
        expect(text).not.toContain('/home/sam');
        expect(text).not.toContain('const x = 1');
        expect(snapshot.title).not.toContain('sam@example.com');
        expect(snapshot.expiresAt).toBe('2026-11-16T11:00:00.000Z');
    });

    it('redacts the markdown export too, with artifacts left out when asked', () => {
        const markdown = shareTranscript(input, { includeToolSteps: false, includeArtifacts: false }, now);
        expect(markdown).not.toContain('sam@example.com');
        expect(markdown).not.toContain('ghp_abcdefghijklmnop1234');
        expect(markdown).not.toContain('/home/sam');
        expect(markdown).not.toContain('const x = 1');
        expect(markdown).toContain('[email]');
    });

    it('round-trips through the address and refuses an expired or damaged token', () => {        const token = encodeSnapshot(buildSnapshot(input, { now, ttl: '24h' }));
        const opened = decodeSnapshot(token, new Date('2026-11-16T12:00:00Z'));
        expect(opened.ok).toBe(true);
        if (opened.ok) expect(opened.snapshot.messages).toHaveLength(2);

        expect(decodeSnapshot(token, new Date('2026-11-18T00:00:00Z'))).toMatchObject({ ok: false });
        expect(decodeSnapshot('not-base64-json')).toMatchObject({ ok: false });
        expect(decodeSnapshot('')).toMatchObject({ ok: false });
    });

    it('bounds the number of messages so the link stays a link', () => {
        const many = Array.from({ length: MAX_SNAPSHOT_MESSAGES + 20 }, (_, index) => ({ role: index % 2 ? 'assistant' : 'user', content: `message ${index}` }));
        expect(buildSnapshot({ title: 't', messages: many }, { now }).messages).toHaveLength(MAX_SNAPSHOT_MESSAGES);
    });

    it('builds the read-only address and says when it expires', () => {
        const snapshot = buildSnapshot(input, { now, ttl: '7d' });
        expect(shareUrl('abc', 'https://dashboard.example')).toBe('https://dashboard.example/chat?s=abc');
        expect(expiryLabel(snapshot, now)).toBe('Expires in 7 days');
        expect(expiryLabel(snapshot, new Date('2026-11-30T00:00:00Z'))).toBe('Expired');
    });
});
