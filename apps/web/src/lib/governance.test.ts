import { describe, expect, it } from 'vitest';
import {
    buildRbacMatrix,
    checkPolicySource,
    diffCounts,
    diffLines,
    parsePolicySource,
    residencyFrom,
    scanSummary,
    scanText,
    validatePolicy,
    validateResidency,
    type RbacInput,
} from './governance';

const VALID_YAML = `version: 1
name: Baseline
rules:
  - id: agents-may-read
    effect: allow
    actions:
      - repo.read
    roles:
      - issue_solver
  - id: no-writes-without-review
    effect: deny
    actions: [repo.write]
`;

const VALID_JSON = JSON.stringify({
    version: 1,
    rules: [{ id: 'read-only', effect: 'allow', actions: ['repo.read'], roles: ['code_reviewer'] }],
});

describe('policy parsing', () => {
    it('parses YAML mappings, lists and inline lists', () => {
        const parsed = parsePolicySource(VALID_YAML);
        expect(parsed.errors).toEqual([]);
        expect(parsed.format).toBe('yaml');
        expect(parsed.value).toMatchObject({ version: 1, name: 'Baseline' });
        expect((parsed.value?.rules as Array<Record<string, unknown>>)[0]).toMatchObject({ id: 'agents-may-read', effect: 'allow', actions: ['repo.read'] });
        expect((parsed.value?.rules as Array<Record<string, unknown>>)[1]).toMatchObject({ actions: ['repo.write'] });
    });

    it('parses JSON and rejects a non-object top level', () => {
        expect(parsePolicySource(VALID_JSON).value).toMatchObject({ version: 1 });
        expect(parsePolicySource('[1, 2]').errors[0]).toContain('object');
    });

    it('reports YAML syntax errors with a line number', () => {
        const parsed = parsePolicySource('version: 1\n  rules: nope');
        expect(parsed.errors[0]).toMatch(/^Line 2:/);
    });
});

describe('policy validation', () => {
    it('accepts a valid policy and warns about unknown actions', () => {
        const check = checkPolicySource(VALID_YAML);
        expect(check.errors).toEqual([]);
        expect(check.warnings).toEqual([]);
        const warned = validatePolicy({ version: 1, rules: [{ id: 'x1', effect: 'allow', actions: ['repo.read', 'custom.action'] }] });
        expect(warned.errors).toEqual([]);
        expect(warned.warnings[0]).toContain('custom.action');
    });

    it('rejects missing version, duplicate ids, bad effects and unknown keys', () => {
        const result = validatePolicy({
            version: 0,
            extra: true,
            rules: [
                { id: 'same', effect: 'sometimes', actions: [] },
                { id: 'same', effect: 'allow', actions: ['repo.read'], unknown: 1 },
            ],
        });
        expect(result.errors).toEqual(expect.arrayContaining([
            '"version" must be a whole number of at least 1',
            'Unknown top-level key "extra"',
            'rules[0].effect must be "allow" or "deny"',
            'rules[0].actions must be a non-empty list',
            'rules[1].id "same" is used more than once',
            'rules[1]: unknown key "unknown"',
        ]));
    });

    it('rejects an empty rule list', () => {
        expect(validatePolicy({ version: 1, rules: [] }).errors).toContain('"rules" must contain at least one rule');
    });
});

describe('policy diff', () => {
    it('marks unchanged, removed and added lines', () => {
        const lines = diffLines('version: 1\neffect: allow\nroles: [a]', 'version: 1\neffect: deny\nroles: [a]');
        expect(lines.map((line) => line.kind)).toEqual(['same', 'remove', 'add', 'same']);
        expect(lines[1]).toMatchObject({ kind: 'remove', leftLine: 2, rightLine: null });
        expect(lines[2]).toMatchObject({ kind: 'add', leftLine: null, rightLine: 2 });
        expect(diffCounts(lines)).toEqual({ added: 1, removed: 1, same: 2 });
    });

    it('treats identical text as fully unchanged', () => {
        expect(diffCounts(diffLines('a\nb', 'a\nb'))).toEqual({ added: 0, removed: 0, same: 2 });
    });

    it('handles additions at the end', () => {
        expect(diffLines('a', 'a\nb').map((line) => line.kind)).toEqual(['same', 'add']);
    });
});

describe('local PII / secret scan', () => {
    it('finds secrets and PII without returning the raw value', () => {
        const findings = scanText([
            'mail me at jane.doe@example.com',
            'AWS key AKIAIOSFODNN7EXAMPLE',
            'token = "ghp_abcdefghijklmnopqrstuvwxyz0123456789"',
            'card 4242 4242 4242 4242',
        ].join('\n'));
        const rules = findings.map((finding) => finding.rule);
        expect(rules).toEqual(expect.arrayContaining(['email', 'aws-access-key', 'github-token', 'card']));
        expect(findings.find((finding) => finding.rule === 'email')?.preview).not.toContain('@example.com');
        expect(scanSummary(findings)).toMatchObject({ secrets: 2, pii: 2 });
    });

    it('does not flag a number that fails the Luhn check', () => {
        expect(scanText('card 4242 4242 4242 4241').some((finding) => finding.rule === 'card')).toBe(false);
    });

    it('flags a private key block and assigned password', () => {
        const findings = scanText('password: "hunter2hunter2hunter2"\n-----BEGIN RSA PRIVATE KEY-----');
        expect(findings.map((finding) => finding.rule)).toEqual(expect.arrayContaining(['assigned-secret', 'private-key']));
    });
});

function input(overrides: Partial<RbacInput> = {}): RbacInput {
    return {
        users: [
            { login: 'ada', role: 'admin', disabled: false },
            { login: 'bob', role: 'viewer', disabled: false },
            { login: 'carl', role: 'admin', disabled: true },
        ],
        tokens: [
            { name: 'deploy', role: 'admin', revokedAt: null, expiresAt: null },
            { name: 'old', role: 'viewer', revokedAt: '2026-01-01T00:00:00.000Z', expiresAt: null },
        ],
        repoConfigs: [
            { repositoryFullName: 'acme/app', enabled: true, roles: ['issue_solver'], mcpServers: {} },
        ],
        projectRepositories: [
            { repository: 'acme/lib', access: 'write', purpose: 'Fix tests', sourceScope: 'acme/app' },
        ],
        policyProjects: [],
        mcpServers: [{ name: 'context', enabled: true, tokenSet: false }],
        extensions: [],
        ...overrides,
    };
}

describe('RBAC matrix', () => {
    it('allows administrators, denies viewers and disables inactive principals', () => {
        const matrix = buildRbacMatrix(input());
        const admin = matrix.rows.find((row) => row.id === 'person:ada')!;
        const viewer = matrix.rows.find((row) => row.id === 'person:bob')!;
        const disabled = matrix.rows.find((row) => row.id === 'person:carl')!;
        const revoked = matrix.rows.find((row) => row.id === 'token:old')!;

        expect(admin.cells.managePeople.state).toBe('allowed');
        expect(admin.cells.jobs.state).toBe('allowed');
        expect(viewer.cells.view.state).toBe('allowed');
        expect(viewer.cells.manageSettings.state).toBe('denied');
        expect(viewer.cells.jobs.state).toBe('denied');
        expect(disabled.cells.view.state).toBe('denied');
        expect(revoked.cells.view.state).toBe('denied');
    });

    it('derives agent rows from enabled policies and repository write access', () => {
        const matrix = buildRbacMatrix(input());
        const agent = matrix.rows.find((row) => row.id === 'agent:issue_solver')!;
        expect(agent.cells.jobs.state).toBe('allowed');
        expect(agent.cells.jobs.detail).toContain('acme/app');
        expect(agent.cells.writeRepositories.state).toBe('partial');
        expect(agent.cells.approveAccess.state).toBe('denied');
        expect(matrix.rows.some((row) => row.id === 'agent:code_reviewer')).toBe(true);
    });

    it('surfaces gaps: no administrator, MCP without a token, no purpose on write access', () => {
        const matrix = buildRbacMatrix(input({
            users: [{ login: 'bob', role: 'viewer', disabled: false }],
            tokens: [],
            projectRepositories: [{ repository: 'acme/lib', access: 'write', purpose: '  ', sourceScope: 'acme/app' }],
        }));
        const titles = matrix.gaps.map((gap) => gap.title);
        expect(titles).toContain('No active administrator');
        expect(titles.some((title) => title.includes('MCP server'))).toBe(true);
        expect(titles.some((title) => title.includes('no purpose'))).toBe(true);
    });

    it('reports extension tools that reach nobody', () => {
        const matrix = buildRbacMatrix(input({
            extensions: [{
                name: 'hooks',
                enabled: true,
                granted: ['tools'],
                requested: ['tools'],
                network: [],
                tools: [{ name: 'notify', readOnly: false }],
                access: { roles: [], projects: [], allProjects: false, disabledTools: [] },
            }],
        }));
        expect(matrix.gaps.some((gap) => gap.title.includes('reach nobody'))).toBe(true);
    });
});

describe('residency draft', () => {
    it('reads a stored draft defensively', () => {
        expect(residencyFrom({ primaryRegion: 'eu', dataClasses: ['logs', 'nope'], retentionDays: 30 })).toMatchObject({
            primaryRegion: 'eu',
            dataClasses: ['logs'],
            retentionDays: 30,
            deletionSlaDays: 0,
        });
    });

    it('requires a region and a data class, and rejects a same-region backup', () => {
        const problems = validateResidency({ primaryRegion: '', backupRegion: '', dataClasses: [], retentionDays: 30.5, deletionSlaDays: 0, notes: '' });
        expect(problems.map((problem) => problem.field)).toEqual(expect.arrayContaining(['primaryRegion', 'dataClasses', 'retentionDays']));
        const same = validateResidency({ primaryRegion: 'eu', backupRegion: 'eu', dataClasses: ['logs'], retentionDays: 30, deletionSlaDays: 1, notes: '' });
        expect(same.map((problem) => problem.field)).toContain('backupRegion');
    });
});
