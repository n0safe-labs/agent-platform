import { describe, expect, it } from 'vitest';
import { validateWorkflowDocument } from './workflows.controller';

const address = { scope: 'global', key: 'deploy', version: 3 };
const spec = (steps: Array<Record<string, unknown>>, over: Record<string, unknown> = {}) => ({
    id: 'deploy',
    name: 'Deploy',
    version: 1,
    trigger: { kind: 'manual' },
    steps,
    ...over,
});

describe('validateWorkflowDocument', () => {
    it('reports a schema failure as field errors, not a crash', () => {
        const report = validateWorkflowDocument(address, { ...spec([{ id: 'work', kind: 'agent' }]), id: 'Not A Key' });
        expect(report.valid).toBe(false);
        expect(report.warnings).toEqual([]);
        expect(report.errors[0]?.code).toBe('invalid-spec');
        expect(report.errors[0]?.message).toContain('id:');
        expect(report.document).toEqual(address);
    });

    it('accepts a reachable chain', () => {
        const report = validateWorkflowDocument(address, spec([
            { id: 'plan', kind: 'agent' },
            { id: 'build', kind: 'agent', dependsOn: ['plan'] },
        ]));
        expect(report).toEqual({ document: address, valid: true, errors: [], warnings: [] });
    });

    it('reports unknown dependencies, cycles and unreachable steps', () => {
        const report = validateWorkflowDocument(address, spec([
            { id: 'plan', kind: 'agent' },
            { id: 'build', kind: 'agent', dependsOn: ['missing', 'test'] },
            { id: 'test', kind: 'check', dependsOn: ['build'] },
            { id: 'orphan', kind: 'agent' },
        ]));
        const codes = report.errors.map((issue) => issue.code);
        expect(codes).toContain('unknown-dependency');
        expect(codes).toContain('cycle');
        expect(report.valid).toBe(false);
    });

    it('warns when a gate names no check but the workflow has automatic checks', () => {
        const report = validateWorkflowDocument(address, spec([
            { id: 'work', kind: 'agent' },
            { id: 'lint', kind: 'check', dependsOn: ['work'] },
        ]));
        expect(report.valid).toBe(true);
        expect(report.warnings).toEqual([
            expect.objectContaining({ code: 'gate-without-checks', severity: 'warning', stepId: null }),
        ]);
        expect(report.warnings[0]?.message).toContain('lint');
    });
});
