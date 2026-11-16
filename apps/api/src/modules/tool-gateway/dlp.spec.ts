import { describe, expect, it } from 'vitest';
import { scanOutbound } from './dlp';

describe('scanOutbound', () => {
    it('allows clean content', () => {
        expect(scanOutbound({ path: 'src/index.ts', body: 'hello' }, { action: 'block' })).toEqual({ action: 'allow', findings: [], value: { path: 'src/index.ts', body: 'hello' } });
    });

    it('blocks a GitHub token and never reveals it', () => {
        const token = `ghp_${'a'.repeat(36)}`;
        const scan = scanOutbound({ body: `token=${token}` }, { action: 'block' });
        expect(scan.action).toBe('block');
        expect(scan.findings[0]).toMatchObject({ detector: 'github-token', severity: 'high', count: 1 });
        expect(JSON.stringify(scan.findings)).not.toContain(token);
    });

    it('redacts emails and payment cards recursively', () => {
        const scan = scanOutbound({ to: ['alice@example.com'], card: '4111 1111 1111 1111' }, { action: 'redact' });
        expect(scan.action).toBe('redact');
        expect(scan.findings.map((finding) => finding.detector).sort()).toEqual(['credit-card', 'email']);
        expect(JSON.stringify(scan.value)).toContain('[redacted:email]');
        expect(JSON.stringify(scan.value)).toContain('[redacted:credit-card]');
        expect(JSON.stringify(scan.value)).not.toContain('alice@example.com');
        expect(JSON.stringify(scan.value)).not.toContain('4111 1111 1111 1111');
    });

    it('respects the detector allow-list and skips non-Luhn digit runs', () => {
        const ignored = scanOutbound({ note: 'alice@example.com', count: 42 }, { action: 'block', allow: ['email'] });
        expect(ignored.findings).toEqual([]);
        expect(ignored.action).toBe('allow');

        const card = scanOutbound({ order: '1234 5678 9012 3456' }, { action: 'block', allow: ['phone'] });
        expect(card.findings).toEqual([]);
        expect(card.action).toBe('allow');
    });

    it('runs only the chosen detectors', () => {
        const scan = scanOutbound({ token: `ghp_${'b'.repeat(36)}`, email: 'bob@example.com' }, { action: 'redact', detectors: ['github-token'] });
        expect(scan.findings.map((finding) => finding.detector)).toEqual(['github-token']);
        expect(JSON.stringify(scan.value)).toContain('bob@example.com');
    });
});
