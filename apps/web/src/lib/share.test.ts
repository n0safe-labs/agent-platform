import { describe, expect, it } from 'vitest';
import { redactText, shareTranscript, withoutArtifacts, type ShareMessage } from './share';

const message = (id: string, role: string, content: string, extra: Partial<ShareMessage> = {}): ShareMessage => ({ id, role, content, createdAt: '2026-01-01T00:00:00Z', ...extra });

describe('redactText', () => {
    it('masks emails, credentials and home paths', () => {
        expect(redactText('write to me@example.com')).toBe('write to [email]');
        expect(redactText('Authorization: Bearer abcdefgh12345')).toContain('Bearer [redacted]');
        expect(redactText('api_key = "s3cr3t"')).toBe('api_key = [redacted]');
        expect(redactText('token: abc123')).toBe('token: [redacted]');
        expect(redactText('see /home/alice/project/file.ts')).toBe('see [path]');
        expect(redactText('key sk-abcdefghijklmnop')).toBe('key [redacted]');
    });
    it('leaves ordinary prose, code and urls alone', () => {
        const text = 'const url = "https://github.com/owner/repo";';
        expect(redactText(text)).toBe(text);
    });
});

describe('withoutArtifacts', () => {
    it('drops fenced code and keeps the prose', () => {
        expect(withoutArtifacts('Here:\n\n```ts\nconst x = 1;\n```\n\nDone.')).toBe('Here:\n\n_[artifact omitted]_\n\nDone.');
        expect(withoutArtifacts('```\nonly code\n```')).toBe('_[artifact omitted]_');
    });
});

describe('shareTranscript', () => {
    const messages = [
        message('u1', 'user', '[Context: I am looking at job 1.]\n\nWhy did it fail?'),
        message('t1', 'tool', '', { toolName: 'list_jobs', tool: { label: 'Looked at jobs', status: 'ok', error: null } }),
        message('a1', 'assistant', 'Because of a timeout.\n\n```ts\nconst x = 1;\n```'),
    ];

    it('is labelled as a file export, not a public link, and redacts', () => {
        const text = shareTranscript({ title: 'Nightly failure', scope: 'github:shop', messages });
        expect(text.startsWith('# Nightly failure')).toBe(true);
        expect(text).toContain('not a public link');
        expect(text).toContain('Redacted');
        expect(text).toContain('## You');
        expect(text).toContain('Why did it fail?');
        expect(text).not.toContain('[Context:');
    });
    it('leaves tool steps out unless asked, and keeps or drops artifacts on demand', () => {
        const plain = shareTranscript({ title: 't', messages });
        expect(plain).toContain('Tool calls are left out.');
        expect(plain).not.toContain('Looked at jobs');
        expect(plain).toContain('const x = 1;');

        const withTools = shareTranscript({ title: 't', messages }, { includeToolSteps: true, includeArtifacts: false });
        expect(withTools).toContain('Looked at jobs');
        expect(withTools).toContain('[artifact omitted]');
        expect(withTools).not.toContain('const x = 1;');
        expect(withTools).toContain('Code and artifacts are left out.');
    });
    it('handles an empty conversation', () => {
        expect(shareTranscript({ title: ' ', messages: [] })).toContain('# Conversation');
    });
});
