import { describe, expect, it } from 'vitest';
import { exportMcpConfig, parseMcpConfig } from './config-transfer';

describe('exportMcpConfig', () => {
    it('writes name, url and enabled only', () => {
        const text = exportMcpConfig([{ name: 'docs', url: 'https://docs.example.com/mcp', enabled: true, token: 'sk-secret' } as never]);
        expect(text).not.toContain('sk-secret');
        expect(text).not.toContain('token');
        expect(JSON.parse(text)).toEqual({ version: 1, servers: [{ name: 'docs', url: 'https://docs.example.com/mcp', enabled: true }] });
    });

    it('round-trips through the parser', () => {
        const servers = [
            { name: 'docs', url: 'https://docs.example.com/mcp', enabled: true },
            { name: 'linear', url: 'http://host.docker.internal:3001/mcp', enabled: false },
        ];
        expect(parseMcpConfig(exportMcpConfig(servers))).toEqual([
            { index: 0, ...servers[0], action: 'create', error: null },
            { index: 1, ...servers[1], action: 'create', error: null },
        ]);
    });
});

describe('parseMcpConfig', () => {
    it('accepts a bare array and marks rows that overwrite an existing name', () => {
        const rows = parseMcpConfig(JSON.stringify([{ name: 'docs', url: 'https://a.example.com', enabled: false }]), ['docs', 'other']);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ name: 'docs', enabled: false, action: 'update', error: null });
    });

    it('defaults enabled to true and trims values', () => {
        expect(parseMcpConfig(JSON.stringify({ servers: [{ name: '  docs  ', url: ' https://a.example.com ' }] }))[0]).toMatchObject({
            name: 'docs',
            url: 'https://a.example.com',
            enabled: true,
            error: null,
        });
    });

    it('reports a problem per row instead of failing the file', () => {
        const text = JSON.stringify({
            servers: [
                { name: 'a', url: 'https://a.example.com' },
                { name: 'ok', url: 'not-a-url' },
                { name: 'bad name', url: 'https://b.example.com' },
                { name: 'ftp', url: 'ftp://c.example.com' },
                { name: 'enabled', url: 'https://d.example.com', enabled: 'yes' },
                null,
            ],
        });
        const rows = parseMcpConfig(text);
        expect(rows.map((row) => row.error !== null)).toEqual([true, true, true, true, true, true]);
        expect(rows[0].error).toMatch(/2-40 characters/);
        expect(rows[1].error).toMatch(/http\(s\) URL/);
        expect(rows[4].error).toMatch(/true or false/);
    });

    it('marks the second row of a duplicated name', () => {
        const rows = parseMcpConfig(JSON.stringify([{ name: 'docs', url: 'https://a.example.com' }, { name: 'docs', url: 'https://b.example.com' }]));
        expect(rows[0].error).toBeNull();
        expect(rows[1].error).toMatch(/Duplicate name/);
    });

    it('rejects a file that is not JSON or has no server list', () => {
        expect(() => parseMcpConfig('{nope')).toThrow(/not valid JSON/);
        expect(() => parseMcpConfig('{"version":1}')).toThrow(/servers/);
        expect(() => parseMcpConfig('"hello"')).toThrow(/servers/);
    });
});
