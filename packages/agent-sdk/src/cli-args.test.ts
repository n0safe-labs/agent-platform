import { describe, expect, test } from 'bun:test';
import { parseCli, UsageError } from './cli-args';

describe('parseCli', () => {
    test('help on no arguments and on --help', () => {
        expect(parseCli([]).command).toEqual({ group: 'help' });
        expect(parseCli(['jobs', 'list', '--help']).command).toEqual({ group: 'help' });
    });

    test('reads env defaults and global flags anywhere', () => {
        const parsed = parseCli(['jobs', 'list', '--state', 'RUNNING', '--limit', '5', '--json'], {
            AGENT_API_URL: 'http://api:9005',
            AGENT_API_TOKEN: 'env-token',
        });
        expect(parsed.global).toEqual({ baseUrl: 'http://api:9005', token: 'env-token', json: true });
        expect(parsed.command).toEqual({ group: 'jobs', action: 'list', state: 'RUNNING', repository: undefined, query: undefined, limit: 5, offset: undefined });
    });

    test('accepts --flag=value and falls back to the local API', () => {
        const parsed = parseCli(['jobs', 'get', 'job-1', '--base=http://x:1', '--token=t']);
        expect(parsed.global).toEqual({ baseUrl: 'http://x:1', token: 't', json: false });
        expect(parsed.command).toEqual({ group: 'jobs', action: 'get', jobId: 'job-1', afterSeq: undefined });
    });

    test('parses jobs commands', () => {
        expect(parseCli(['jobs', 'create', '--file', 'job.json']).command).toEqual({ group: 'jobs', action: 'create', file: 'job.json' });
        expect(parseCli(['jobs', 'steer', 'job-1', 'use', 'the', 'other', 'API']).command).toEqual({
            group: 'jobs',
            action: 'steer',
            jobId: 'job-1',
            text: 'use the other API',
        });
        expect(parseCli(['jobs', 'steer', 'job-1', '--text', 'stop']).command).toEqual({ group: 'jobs', action: 'steer', jobId: 'job-1', text: 'stop' });
        expect(parseCli(['jobs', 'pause', 'job-1', '--reason', 'maintenance']).command).toEqual({
            group: 'jobs',
            action: 'pause',
            jobId: 'job-1',
            reason: 'maintenance',
        });
        expect(parseCli(['jobs', 'priority', 'job-1', '42']).command).toEqual({ group: 'jobs', action: 'priority', jobId: 'job-1', priority: 42 });
        expect(parseCli(['jobs', 'priority', 'job-1', '--priority', '-5']).command).toEqual({ group: 'jobs', action: 'priority', jobId: 'job-1', priority: -5 });
        expect(parseCli(['jobs', 'watch', 'job-1', '--after', '12']).command).toEqual({
            group: 'jobs',
            action: 'watch',
            jobId: 'job-1',
            afterSeq: 12,
        });
    });

    test('parses docs commands', () => {
        expect(parseCli(['docs', 'list', '--kind', 'harness']).command).toEqual({ group: 'docs', action: 'list', kind: 'harness', scope: undefined });
        expect(parseCli(['docs', 'get', '--kind', 'harness', '--key', 'a.b', '--version', '3']).command).toEqual({
            group: 'docs',
            action: 'get',
            kind: 'harness',
            key: 'a.b',
            scope: undefined,
            version: 3,
        });
        expect(parseCli(['docs', 'put', '--kind', 'skill', '--key', 'k', '--file', 'doc.json', '--scope', 'global']).command).toEqual({
            group: 'docs',
            action: 'put',
            kind: 'skill',
            key: 'k',
            scope: 'global',
            file: 'doc.json',
        });
        expect(parseCli(['docs', 'remove', '--kind', 'skill', '--key', 'k']).command).toEqual({
            group: 'docs',
            action: 'remove',
            kind: 'skill',
            key: 'k',
            scope: undefined,
        });
    });

    test('parses assistant commands', () => {
        expect(parseCli(['assistant', 'send', 'review', 'the', 'PR']).command).toEqual({
            group: 'assistant',
            action: 'send',
            text: 'review the PR',
            conversationId: undefined,
            scope: undefined,
        });
        expect(parseCli(['assistant', 'send', '--text', 'hello', '--conversation', 'c1']).command).toEqual({
            group: 'assistant',
            action: 'send',
            text: 'hello',
            conversationId: 'c1',
            scope: undefined,
        });
        expect(parseCli(['assistant', 'watch', 'c1', '--interval', '250']).command).toEqual({ group: 'assistant', action: 'watch', conversationId: 'c1', intervalMs: 250 });
        expect(parseCli(['assistant', 'branch', 'm1', '--title', 'side quest']).command).toEqual({
            group: 'assistant',
            action: 'branch',
            messageId: 'm1',
            title: 'side quest',
        });
    });

    test('reports helpful usage errors', () => {
        expect(() => parseCli(['jobs'])).toThrow('Missing action');
        expect(() => parseCli(['jobs', 'list', '--nope'])).toThrow('Unknown option');
        expect(() => parseCli(['jobs', 'create'])).toThrow('--file is required');
        expect(() => parseCli(['jobs', 'get'])).toThrow('jobId is required');
        expect(() => parseCli(['jobs', 'priority', 'job-1', '9999'])).toThrow('between -1000 and 1000');
        expect(() => parseCli(['docs', 'get', '--kind', 'x'])).toThrow('--key is required');
        expect(() => parseCli(['assistant', 'send'])).toThrow('a message is required');
        expect(() => parseCli(['wat', 'list'])).toThrow('Unknown group');
        expect(() => parseCli(['jobs', 'list', '--limit'])).toThrow('--limit needs a value');
        expect(new UsageError('x').name).toBe('UsageError');
    });
});
