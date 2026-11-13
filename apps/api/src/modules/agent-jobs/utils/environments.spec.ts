import { describe, expect, it } from 'vitest';
import { cleanUrl, countChecks, effectiveWrites, environmentInputSchema, isProtected, linkedHits, normalizeKind, parseTestReport, renderEnvironmentContext, renderEnvironments, renderTestReport, toolEnvironments } from './environments';

const row = (over: Partial<Parameters<typeof toolEnvironments>[0][number]> = {}) => ({ scope: 'github:acme/app', name: 'staging', kind: 'staging', baseUrl: 'https://staging.acme.test', apiUrl: null, notes: '', allowWrites: true, status: 'confirmed', ...over });

describe('environments', () => {
    it('keeps only plain http(s) addresses without credentials', () => {
        expect(cleanUrl('https://staging.acme.test/?a=1#x')).toBe('https://staging.acme.test');
        expect(cleanUrl('https://user:pw@acme.test')).toBeNull();
        expect(cleanUrl('ftp://acme.test')).toBeNull();
        expect(cleanUrl('javascript:alert(1)')).toBeNull();
    });

    it('validates a registration', () => {
        expect(environmentInputSchema.safeParse({ name: 'Staging', kind: 'staging', baseUrl: 'https://s.test' }).success).toBe(true);
        expect(environmentInputSchema.safeParse({ name: 'bad name', baseUrl: 'https://s.test' }).success).toBe(false);
        expect(environmentInputSchema.safeParse({ name: 'x', baseUrl: 'file:///etc/passwd' }).success).toBe(false);
    });

    it('never lets production be written to, nor an unconfirmed environment', () => {
        expect(effectiveWrites(row())).toBe(true);
        expect(effectiveWrites(row({ kind: 'production' }))).toBe(false);
        expect(effectiveWrites(row({ status: 'proposed' }))).toBe(false);
        expect(toolEnvironments([row({ kind: 'production' }), row({ name: 'old', status: 'retired' })])).toEqual([{ name: 'staging', kind: 'production', baseUrl: 'https://staging.acme.test', protected: true, writes: false }]);
    });

    it('describes environments for the prompt, and says nothing when there are none', () => {
        expect(renderEnvironments([])).toBe('');
        const text = renderEnvironments([row({ kind: 'production', name: 'prod', baseUrl: 'https://acme.test', notes: 'SSO login, use the qa account' })]);
        expect(text).toContain('read-only (GET/HEAD)');
        expect(text).toContain('SSO login');
    });

    it('parses a test report and keeps what is valid', () => {
        const output = 'Done.\n```agent-test-report\n{"environment":"staging","summary":"ok","checks":[{"name":"home loads","status":"pass","detail":"200"},{"name":"x","status":"nope"},{"name":"checkout","status":"fail","detail":"500 on POST"}]}\n```';
        const report = parseTestReport(output)!;
        expect(report.checks).toHaveLength(2);
        expect(report.problems).toHaveLength(1);
        expect(countChecks(report.checks)).toEqual({ passed: 1, failed: 1, skipped: 0 });
        expect(renderTestReport(report)).toContain('1 passed, 1 failed');
        expect(parseTestReport('no block')).toBeNull();
    });
});

describe('open-ended environments', () => {
    it('accepts any label as the kind and normalises it', () => {
        expect(environmentInputSchema.parse({ name: 'x', kind: 'QA EU', baseUrl: 'https://qa.test' }).kind).toBe('qa-eu');
        expect(environmentInputSchema.parse({ name: 'x', kind: 'customer-demo', baseUrl: 'https://qa.test' }).kind).toBe('customer-demo');
        expect(environmentInputSchema.parse({ name: 'x', kind: '!!!', baseUrl: 'https://qa.test' }).kind).toBe('other');
        expect(environmentInputSchema.parse({ name: 'x', baseUrl: 'https://qa.test' }).kind).toBe('staging');
        expect(normalizeKind(undefined)).toBe('other');
    });

    it('validates endpoints, facts and scopes it also serves', () => {
        const ok = environmentInputSchema.parse({ name: 'x', baseUrl: 'https://qa.test', endpoints: [{ name: 'admin', url: 'https://admin.qa.test/?x=1' }], facts: { region: 'eu-west' }, appliesTo: ['github:acme/web'], protected: true });
        expect(ok.endpoints).toEqual([{ name: 'admin', url: 'https://admin.qa.test', type: 'web', notes: '' }]);
        expect(ok.facts).toEqual({ region: 'eu-west' });
        expect(ok.appliesTo).toEqual(['github:acme/web']);
        expect(ok.protected).toBe(true);
        expect(environmentInputSchema.safeParse({ name: 'x', baseUrl: 'https://qa.test', endpoints: [{ name: 'a', url: 'ssh://host' }] }).success).toBe(false);
        expect(environmentInputSchema.safeParse({ name: 'x', baseUrl: 'https://qa.test', endpoints: Array.from({ length: 21 }, (_, i) => ({ name: `e${i}`, url: 'https://e.test' })) }).success).toBe(false);
    });

    it('protects production and anything marked protected, never writing to either', () => {
        expect(isProtected({ kind: 'production' })).toBe(true);
        expect(isProtected({ kind: 'staging', protected: true })).toBe(true);
        expect(isProtected({ kind: 'staging', protected: false })).toBe(false);
        expect(effectiveWrites(row({ kind: 'qa-eu', protected: true }))).toBe(false);
        expect(effectiveWrites(row({ kind: 'qa-eu' }))).toBe(true);
        expect(toolEnvironments([row({ kind: 'qa-eu', protected: true })])[0]).toMatchObject({ protected: true, writes: false });
    });

    it('lets the tools reach every web endpoint, and only those', () => {
        const [env] = toolEnvironments([
            row({ endpoints: [{ name: 'admin', url: 'https://admin.acme.test/console', type: 'admin' }, { name: 'db', url: 'postgres://db.acme.test', type: 'database' }, { name: 'creds', url: 'https://u:p@x.test' }] }),
        ]);
        expect(env.endpoints).toEqual([{ name: 'admin', url: 'https://admin.acme.test/console', type: 'admin' }]);
        expect(toolEnvironments([row()])[0].endpoints).toBeUndefined();
    });

    it('lists endpoints, facts and the protection in the prompt', () => {
        const text = renderEnvironments([row({ kind: 'qa-eu', protected: true, endpoints: [{ name: 'admin', url: 'https://admin.acme.test', type: 'admin', notes: 'SSO' }], facts: { region: 'eu-west', 'data reset': 'nightly' } })]);
        expect(text).toContain('protected');
        expect(text).toContain('admin “admin”: https://admin.acme.test (SSO)');
        expect(text).toContain('region: eu-west');
        expect(text).toContain('data reset: nightly');
    });

    it('renders what was attached, capping notes and hits', () => {
        expect(renderEnvironmentContext({ notes: [], knowledge: [], hits: [], memories: [] })).toBe('');
        const text = renderEnvironmentContext({
            notes: [{ environment: 'qa', title: 'Accounts', body: 'x'.repeat(3000) }],
            knowledge: [{ environment: 'qa', kind: 'source', title: 'Runbooks' }],
            hits: Array.from({ length: 6 }, (_, i) => ({ title: `Page ${i}`, sourceName: 'Wiki', url: null, snippet: 'how to reset' })),
            memories: [{ environment: 'qa', title: 'Reset', body: 'run the seed' }],
        });
        expect(text).toContain('Accounts');
        expect(text).toContain('Runbooks (source, for qa)');
        expect(text).toContain('Page 3');
        expect(text).not.toContain('Page 4');
        expect(text).toContain('run the seed');
        expect(text.length).toBeLessThan(3500);
    });

    it('prefers the hits of what is linked, and falls back to every hit', () => {
        const hit = (sourceId: string, title: string, url: string | null = null) => ({ sourceId, title, url });
        const hits = [hit('a', 'One'), hit('b', 'Two'), hit('c', 'Three', 'https://wiki/three'), hit('d', 'Four'), hit('e', 'Five'), hit('f', 'Six')];
        expect(linkedHits(hits, { sourceIds: new Set(['b']), docs: [{ title: 'Nope', url: 'https://wiki/three' }] }).map((h) => h.title)).toEqual(['Two', 'Three']);
        expect(linkedHits(hits, { sourceIds: new Set(['zzz']), docs: [] }).map((h) => h.title)).toEqual(['One', 'Two', 'Three', 'Four']);
        expect(linkedHits(hits, { sourceIds: new Set(), docs: [] })).toHaveLength(4);
        expect(linkedHits([], { sourceIds: new Set(['a']), docs: [] })).toEqual([]);
    });
});
