import { describe, expect, it } from 'vitest';
import { confirmationFor, missingRunbookVariables, renderRunbook, runbookDocumentSchema, runbookTemplateProblem, type RunbookVariableLike } from './runbook.logic';

const variable = (key: string, extra: Partial<RunbookVariableLike> = {}): RunbookVariableLike => ({
    key,
    label: key,
    type: 'text',
    required: false,
    default: null,
    options: [],
    help: '',
    ...extra,
});

describe('runbookTemplateProblem', () => {
    it('accepts declared placeholders and reports unknown or malformed ones', () => {
        expect(runbookTemplateProblem('Check {{service}} in {{region}}.', [variable('service'), variable('region')])).toBeNull();
        expect(runbookTemplateProblem('Check {{service}}.', [])).toContain('Unknown variable');
        expect(runbookTemplateProblem('Check {{service.name}}.', [variable('service')])).toContain('plain');
        expect(runbookTemplateProblem('Check {{a}}.', [variable('a'), variable('a')])).toContain('unique');
    });
});

describe('missingRunbookVariables', () => {
    it('names required variables that have neither a value nor a default', () => {
        const variables = [variable('service', { required: true }), variable('region', { required: true, default: 'eu' }), variable('note')];
        expect(missingRunbookVariables(variables, {})).toEqual(['service']);
        expect(missingRunbookVariables(variables, { service: 'api' })).toEqual([]);
    });
});

describe('renderRunbook', () => {
    it('applies defaults, fences multiline values and reports missing ones', () => {
        const variables = [variable('service', { required: true }), variable('region', { default: 'eu' }), variable('steps', { type: 'multiline' })];
        const rendered = renderRunbook('Restart {{service}} in {{region}}.\n{{steps}}', variables, { service: 'api', steps: 'one\ntwo' });
        expect(rendered.missing).toEqual([]);
        expect(rendered.text).toContain('Restart api in eu.');
        expect(rendered.text).toContain('```text');
        expect(rendered.text).toContain('one\ntwo');
    });

    it('reports a required value that is still empty', () => {
        const rendered = renderRunbook('Restart {{service}}.', [variable('service', { required: true })], {});
        expect(rendered.missing).toContain('service');
        expect(rendered.text).toContain('(not given)');
    });
});

describe('runbookDocumentSchema', () => {
    it('refuses unknown fields and invalid modes', () => {
        const valid = { key: 'restart-api', name: 'Restart API', scope: 'github:acme/app', mode: 'investigate', instruction: 'Restart {{service}}.' };
        expect(runbookDocumentSchema.safeParse(valid).success).toBe(true);
        expect(runbookDocumentSchema.safeParse({ ...valid, extra: true }).success).toBe(false);
        expect(runbookDocumentSchema.safeParse({ ...valid, mode: 'deploy' }).success).toBe(false);
    });
});

describe('confirmationFor', () => {
    it('uses the stored confirmation or the first instruction line', () => {
        expect(confirmationFor({ name: 'Restart', confirmText: 'This restarts production.', mode: 'test' }, 'x')).toBe('This restarts production.');
        expect(confirmationFor({ name: 'Restart', confirmText: '', mode: 'test' }, 'Restart api.\nThen check.')).toContain('Restart api.');
    });
});
