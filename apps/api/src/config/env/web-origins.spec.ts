import { describe, expect, it } from 'vitest';
import { allowedWebOrigins } from './web-origins';

describe('allowedWebOrigins', () => {
    it('keeps the configured dashboard and the listed extras, trimmed and without trailing slashes', () => {
        expect(allowedWebOrigins({ webUrl: 'http://localhost:3000/', corsOrigins: ' https://a.example.com/ , ,https://b.example.com' })).toEqual(['http://localhost:3000', 'https://a.example.com', 'https://b.example.com']);
    });

    it('adds this machine under both names on the published port, once', () => {
        expect(allowedWebOrigins({ webUrl: 'http://localhost:9000', corsOrigins: '', localWebPort: 9000 })).toEqual(['http://localhost:9000', 'http://127.0.0.1:9000']);
    });

    it('allows the local port even when the dashboard is served from a domain, and never any other local port', () => {
        const origins = allowedWebOrigins({ webUrl: 'https://agent.sebille.dev', corsOrigins: '', localWebPort: 9000 });
        expect(origins).toContain('http://localhost:9000');
        expect(origins).not.toContain('http://localhost:3000');
    });
});
