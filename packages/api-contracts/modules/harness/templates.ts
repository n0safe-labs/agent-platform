import type { HarnessSpecInput } from './spec';

export const HARNESS_TEMPLATE_IDS = ['security-review', 'migration', 'refactor', 'docs', 'test-campaign'] as const;
export type HarnessTemplateId = (typeof HARNESS_TEMPLATE_IDS)[number];

export interface HarnessTemplate {
    id: HarnessTemplateId;
    name: string;
    description: string;
    spec: HarnessSpecInput;
}

/**
 * Five harnesses that are useful as-is: the phases, prompts and tools a real review, migration, refactor,
 * documentation pass or test campaign needs. Every default is set, so each one lints clean out of the box.
 */
export const HARNESS_TEMPLATES: Record<HarnessTemplateId, HarnessTemplate> = {
    'security-review': {
        id: 'security-review',
        name: 'Security review',
        description: 'Scope the attack surface, audit it against OWASP-style risks, then write a ranked verdict.',
        spec: {
            id: 'security-review',
            name: 'Security review',
            version: '1.0.0',
            description: 'Read-only security pass: map entry points, audit them, report blockers with file references.',
            variables: [
                { name: 'task', type: 'string', default: 'Review the pending changes for security problems', description: 'What to review' },
                { name: 'severityThreshold', type: 'enum', options: ['low', 'medium', 'high'], default: 'medium', description: 'Lowest severity to report' },
            ],
            phases: [
                {
                    id: 'scope',
                    name: 'Scope',
                    role: 'explorer',
                    prompt: 'Map the attack surface for {{task}}. List entry points, authentication and authorization boundaries, data stores and outbound calls. Do not judge yet.',
                    tools: { allow: ['read_file', 'search', 'list_dir'] },
                    outputContract: { format: 'markdown', fields: ['entryPoints', 'trustBoundaries'] },
                },
                {
                    id: 'audit',
                    name: 'Audit',
                    role: 'reviewer',
                    requires: ['scope'],
                    prompt: 'Audit every entry point from the scope against injection, broken access control, secret exposure and unsafe deserialization. Report findings at {{severityThreshold}} severity and above only.',
                    tools: { allow: ['read_file', 'search'] },
                    outputContract: { format: 'markdown', fields: ['findings'] },
                },
                {
                    id: 'verdict',
                    name: 'Verdict',
                    role: 'reviewer',
                    requires: ['audit'],
                    prompt: 'Write the verdict: blocking issues first with file and line references and a concrete mitigation, then hardening suggestions. State clearly when nothing blocking was found.',
                    tools: { allow: ['read_file', 'search'] },
                    outputContract: { format: 'markdown', fields: ['blockers', 'hardening'] },
                },
            ],
            completion: {
                requirePhases: ['scope', 'audit', 'verdict'],
                criteria: ['Every finding names a file and a mitigation', 'No blocking issue is left without a verdict'],
            },
            tools: { allow: ['read_file', 'search', 'list_dir'] },
        },
    },
    migration: {
        id: 'migration',
        name: 'Migration',
        description: 'Inventory the current shape, plan the move, migrate in small commits, then verify both paths.',
        spec: {
            id: 'migration',
            name: 'Migration',
            version: '1.0.0',
            description: 'Schema or platform migration with an explicit plan and a verification phase that runs the suite.',
            variables: [
                { name: 'task', type: 'string', default: 'Migrate the persistence layer to the new schema', description: 'The migration goal' },
                { name: 'rollback', type: 'string', default: 'documented in the pull request body', description: 'How the change is reversed' },
            ],
            phases: [
                {
                    id: 'inventory',
                    name: 'Inventory',
                    role: 'explorer',
                    prompt: 'Find every read and write of the code being migrated for {{task}}. List call sites, tests and any generated code that must change.',
                    tools: { allow: ['read_file', 'search', 'list_dir'] },
                    outputContract: { format: 'markdown', fields: ['callSites', 'tests'] },
                },
                {
                    id: 'plan',
                    name: 'Plan',
                    role: 'planner',
                    requires: ['inventory'],
                    prompt: 'Write an ordered migration plan from the inventory. Each step must be independently reviewable and leave the suite green. Name the rollback path.',
                    tools: { allow: ['read_file', 'search'] },
                    outputContract: { format: 'markdown', fields: ['steps', 'rollback'] },
                },
                {
                    id: 'migrate',
                    name: 'Migrate',
                    role: 'implementer',
                    requires: ['plan'],
                    prompt: 'Apply the plan step by step. Keep edits minimal, update tests alongside the code, and stop if a step cannot stay green.',
                    tools: { allow: ['read_file', 'write_file', 'apply_patch', 'run_tests'] },
                    outputContract: { format: 'patch', fields: ['changes'] },
                },
                {
                    id: 'verify',
                    name: 'Verify',
                    role: 'verifier',
                    requires: ['migrate'],
                    prompt: 'Run the suite and check both the old and the new path for {{task}}. Confirm the rollback is {{rollback}} and report anything unverified.',
                    tools: { allow: ['read_file', 'run_tests'] },
                    outputContract: { format: 'markdown', fields: ['verification'] },
                },
            ],
            completion: {
                requirePhases: ['inventory', 'plan', 'migrate', 'verify'],
                criteria: ['Tests pass for the migrated path', 'The rollback path is written down'],
            },
            tools: { allow: ['read_file', 'search', 'list_dir', 'write_file', 'apply_patch', 'run_tests'] },
        },
    },
    refactor: {
        id: 'refactor',
        name: 'Refactor',
        description: 'Analyze before touching code, refactor behind tests, verify, then review the diff.',
        spec: {
            id: 'refactor',
            name: 'Refactor',
            version: '1.0.0',
            description: 'Behaviour-preserving refactor: no feature changes, tests written or kept before the move.',
            variables: [
                { name: 'task', type: 'string', default: 'Extract the duplicated request handling into one helper', description: 'The refactor target' },
                { name: 'constraint', type: 'string', default: 'public behaviour must not change', description: 'The rule the refactor must keep' },
            ],
            phases: [
                {
                    id: 'analyze',
                    name: 'Analyze',
                    role: 'explorer',
                    prompt: 'Read the code behind {{task}} and describe its current behaviour, callers and test coverage. Name the smallest safe change.',
                    tools: { allow: ['read_file', 'search', 'list_dir'] },
                    outputContract: { format: 'markdown', fields: ['behaviour', 'callers', 'plan'] },
                },
                {
                    id: 'refactor',
                    name: 'Refactor',
                    role: 'implementer',
                    requires: ['analyze'],
                    prompt: 'Make the smallest safe change while keeping the constraint: {{constraint}}. Add or keep the tests that prove the behaviour is unchanged.',
                    tools: { allow: ['read_file', 'write_file', 'apply_patch', 'run_tests'] },
                    outputContract: { format: 'patch', fields: ['changes'] },
                },
                {
                    id: 'verify',
                    name: 'Verify',
                    role: 'verifier',
                    requires: ['refactor'],
                    prompt: 'Run the suite and compare the diff against the constraint {{constraint}}. Report any behaviour change you can see.',
                    tools: { allow: ['read_file', 'run_tests'] },
                    outputContract: { format: 'markdown', fields: ['verification'] },
                },
                {
                    id: 'review',
                    name: 'Review',
                    role: 'reviewer',
                    requires: ['verify'],
                    prompt: 'Review the final diff for readability and duplication. Approve only if the change is smaller than what it replaced.',
                    tools: { allow: ['read_file', 'search'] },
                    outputContract: { format: 'markdown', fields: ['review'] },
                },
            ],
            completion: {
                requirePhases: ['analyze', 'refactor', 'verify', 'review'],
                criteria: ['The suite passes', 'Public behaviour is unchanged'],
                verifyCommand: '',
            },
            tools: { allow: ['read_file', 'search', 'list_dir', 'write_file', 'apply_patch', 'run_tests'] },
        },
    },
    docs: {
        id: 'docs',
        name: 'Documentation pass',
        description: 'Outline from the code, write or update the docs, then review for accuracy against the source.',
        spec: {
            id: 'docs',
            name: 'Documentation pass',
            version: '1.0.0',
            description: 'Documentation written from the code, with claims traced back to files.',
            variables: [
                { name: 'task', type: 'string', default: 'Document the public API of the module', description: 'What to document' },
                { name: 'audience', type: 'enum', options: ['users', 'contributors', 'operators'], default: 'contributors', description: 'Who reads it' },
            ],
            phases: [
                {
                    id: 'outline',
                    name: 'Outline',
                    role: 'planner',
                    prompt: 'Read the code for {{task}} and outline the document for {{audience}}. Every heading must map to a file or symbol.',
                    tools: { allow: ['read_file', 'search', 'list_dir'] },
                    outputContract: { format: 'markdown', fields: ['outline'] },
                },
                {
                    id: 'write',
                    name: 'Write',
                    role: 'implementer',
                    requires: ['outline'],
                    prompt: 'Write or update the documentation from the outline in the repository style. Include complete runnable examples and no invented behaviour.',
                    tools: { allow: ['read_file', 'write_file', 'apply_patch'] },
                    outputContract: { format: 'markdown', fields: ['document'] },
                },
                {
                    id: 'review',
                    name: 'Review',
                    role: 'reviewer',
                    requires: ['write'],
                    prompt: 'Check every claim in the document against the source. Flag anything unverifiable and anything that describes planned rather than current behaviour.',
                    tools: { allow: ['read_file', 'search'] },
                    outputContract: { format: 'markdown', fields: ['review'] },
                },
            ],
            completion: {
                requirePhases: ['outline', 'write', 'review'],
                criteria: ['Every example is runnable', 'Every claim traces back to source'],
            },
            tools: { allow: ['read_file', 'search', 'list_dir', 'write_file', 'apply_patch'] },
        },
    },
    'test-campaign': {
        id: 'test-campaign',
        name: 'Test campaign',
        description: 'Survey the untested behaviour, write focused tests, then run and triage the whole suite.',
        spec: {
            id: 'test-campaign',
            name: 'Test campaign',
            version: '1.0.0',
            description: 'Improve coverage with tests that fail for real reasons, then verify the suite stays stable.',
            variables: [
                { name: 'task', type: 'string', default: 'Cover the untested branches of the request pipeline', description: 'Coverage target' },
                { name: 'minCases', type: 'number', default: 5, description: 'Minimum new test cases' },
            ],
            phases: [
                {
                    id: 'survey',
                    name: 'Survey',
                    role: 'explorer',
                    prompt: 'Find the untested or weakly tested behaviour for {{task}}. List the branches that no test exercises.',
                    tools: { allow: ['read_file', 'search', 'list_dir'] },
                    outputContract: { format: 'markdown', fields: ['gaps'] },
                },
                {
                    id: 'write-tests',
                    name: 'Write tests',
                    role: 'implementer',
                    requires: ['survey'],
                    prompt: 'Write at least {{minCases}} focused test cases for the gaps. Each test must fail when the behaviour breaks and must not assert implementation details.',
                    tools: { allow: ['read_file', 'write_file', 'apply_patch', 'run_tests'] },
                    outputContract: { format: 'patch', fields: ['tests'] },
                },
                {
                    id: 'run',
                    name: 'Run and triage',
                    role: 'verifier',
                    requires: ['write-tests'],
                    prompt: 'Run the full suite. Classify every failure as pre-existing, caused by the new tests, or a real defect in the code, and report the counts.',
                    tools: { allow: ['read_file', 'run_tests'] },
                    outputContract: { format: 'markdown', fields: ['results'] },
                },
            ],
            completion: {
                requirePhases: ['survey', 'write-tests', 'run'],
                criteria: ['At least minCases new tests exist', 'New tests fail when the behaviour is removed'],
            },
            tools: { allow: ['read_file', 'search', 'list_dir', 'write_file', 'apply_patch', 'run_tests'] },
        },
    },
};

export interface HarnessTemplateEntry {
    id: HarnessTemplateId;
    name: string;
    description: string;
    phaseCount: number;
    tools: string[];
    variables: string[];
    spec: HarnessSpecInput;
}

/** Stable gallery order; the Studio renders this list directly. */
export function harnessTemplateList(): HarnessTemplateEntry[] {
    return HARNESS_TEMPLATE_IDS.map((id) => {
        const template = HARNESS_TEMPLATES[id];
        const phases = template.spec.phases ?? [];
        return {
            id,
            name: template.name,
            description: template.description,
            phaseCount: phases.length,
            tools: [...new Set(template.spec.tools?.allow ?? [])],
            variables: (template.spec.variables ?? []).map((variable) => variable.name),
            spec: template.spec,
        };
    });
}
