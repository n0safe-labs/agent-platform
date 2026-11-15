import { oc } from '@orpc/contract';
import { z } from 'zod';

/**
 * Declarative workflows: a versioned DAG of typed steps with conditions, fan-out/fan-in, approvals, budgets, artifacts,
 * failure compensation and an SLA. Everything here is pure data plus pure functions - no eval, no React, no I/O - so the
 * dashboard can validate, simulate and migrate a definition before anything runs.
 */

const IDENTIFIER = /^[a-zA-Z][a-zA-Z0-9_]*$/;
const IDENTIFIER_MESSAGE = 'Use a letter, then letters, digits or "_"';

export const workflowTriggerKindSchema = z.enum(['issue', 'pr', 'schedule', 'webhook', 'chat', 'failure', 'manual']);
export type WorkflowTriggerKind = z.infer<typeof workflowTriggerKindSchema>;

export const workflowTriggerSchema = z.object({
    kind: workflowTriggerKindSchema,
    /** Free-form detail: a cron expression, webhook path, event name... */
    detail: z.string().trim().max(300).nullable().default(null),
});
export type WorkflowTrigger = z.infer<typeof workflowTriggerSchema>;

export const workflowInputTypeSchema = z.enum(['string', 'number', 'boolean', 'enum', 'array', 'object']);
export type WorkflowInputType = z.infer<typeof workflowInputTypeSchema>;

const workflowInputDefaultSchema = z
    .union([z.string(), z.number(), z.boolean(), z.array(z.unknown()), z.record(z.string(), z.unknown())])
    .nullable();

export const workflowInputSchema = z.object({
    key: z.string().trim().regex(IDENTIFIER, IDENTIFIER_MESSAGE).max(60),
    label: z.string().trim().max(80).default(''),
    type: workflowInputTypeSchema,
    required: z.boolean().default(false),
    default: workflowInputDefaultSchema.default(null),
    options: z.array(z.string().trim().min(1).max(80)).max(50).default([]),
    description: z.string().trim().max(300).default(''),
});
export type WorkflowInput = z.infer<typeof workflowInputSchema>;

export const workflowStepKindSchema = z.enum(['agent', 'check', 'approval', 'join', 'compensation']);
export type WorkflowStepKind = z.infer<typeof workflowStepKindSchema>;

export const workflowValueTypeSchema = z.enum(['string', 'number', 'boolean', 'object', 'array', 'any']);
export type WorkflowValueType = z.infer<typeof workflowValueTypeSchema>;

export const stepBudgetSchema = z.object({
    maxUsd: z.number().nonnegative().default(0),
    maxTokens: z.number().int().nonnegative().default(0),
    timeoutSeconds: z.number().int().nonnegative().default(0),
});
export type StepBudget = z.infer<typeof stepBudgetSchema>;

export const retryPolicySchema = z.object({
    maxAttempts: z.number().int().min(1).max(10).default(1),
    delaySeconds: z.number().int().nonnegative().max(3600).default(0),
    backoff: z.enum(['none', 'linear', 'exponential']).default('none'),
    retryOn: z.array(z.enum(['failure', 'timeout', 'rate_limit'])).max(3).default([]),
});
export type RetryPolicy = z.infer<typeof retryPolicySchema>;

export const stepApprovalSchema = z.object({
    role: z.string().trim().min(1).max(60),
    quorum: z.number().int().min(1).max(20).default(1),
});
export type StepApproval = z.infer<typeof stepApprovalSchema>;

export const stepOutputSchema = z.object({
    key: z.string().trim().regex(IDENTIFIER, IDENTIFIER_MESSAGE).max(60),
    type: workflowValueTypeSchema,
    required: z.boolean().default(true),
    description: z.string().trim().max(200).default(''),
});
export type StepOutput = z.infer<typeof stepOutputSchema>;

export const fanOutSchema = z.object({
    /** A dot path: `inputs.packages` or `steps.plan.outputs.items`. */
    over: z.string().trim().min(1).max(200),
    itemName: z.string().trim().regex(IDENTIFIER, IDENTIFIER_MESSAGE).max(40).default('item'),
    maxInstances: z.number().int().min(1).max(100).default(10),
});
export type FanOut = z.infer<typeof fanOutSchema>;

export const joinPolicySchema = z.enum(['all', 'any', 'quorum']);
export type JoinPolicy = z.infer<typeof joinPolicySchema>;

export const joinSchema = z.object({
    policy: joinPolicySchema.default('all'),
    quorum: z.number().int().min(1).max(100).default(1),
    onSkipped: z.enum(['wait', 'continue']).default('wait'),
});
export type Join = z.infer<typeof joinSchema>;

/** A condition is parsed, never evaluated with `eval`. Example: `inputs.risk == "high" and steps.scan.outputs.critical > 0`. */
export const conditionExpressionSchema = z
    .string()
    .trim()
    .min(1)
    .max(500)
    .refine(
        (value) => {
            try {
                parseCondition(value);
                return true;
            } catch {
                return false;
            }
        },
        'Use a condition such as inputs.risk == "high"',
    );

export const workflowStepSchema = z.object({
    id: z.string().trim().regex(IDENTIFIER, IDENTIFIER_MESSAGE).max(60),
    name: z.string().trim().min(1).max(80).nullable().default(null),
    kind: workflowStepKindSchema,
    dependsOn: z.array(z.string().trim().regex(IDENTIFIER, IDENTIFIER_MESSAGE).max(60)).max(50).default([]),
    when: conditionExpressionSchema.nullable().default(null),
    prompt: z.string().max(8000).nullable().default(null),
    harness: z.string().trim().min(1).max(120).nullable().default(null),
    tools: z.array(z.string().trim().min(1).max(80)).max(50).default([]),
    budgets: stepBudgetSchema.default({ maxUsd: 0, maxTokens: 0, timeoutSeconds: 0 }),
    approvals: z.array(stepApprovalSchema).max(5).default([]),
    retry: retryPolicySchema.default({ maxAttempts: 1, delaySeconds: 0, backoff: 'none', retryOn: [] }),
    outputs: z.array(stepOutputSchema).max(30).default([]),
    fanOut: fanOutSchema.nullable().default(null),
    join: joinSchema.nullable().default(null),
});
export type WorkflowStep = z.infer<typeof workflowStepSchema>;

export const workflowArtifactSchema = z.object({
    key: z.string().trim().regex(IDENTIFIER, IDENTIFIER_MESSAGE).max(60),
    type: workflowValueTypeSchema,
    from: z.object({
        step: z.string().trim().regex(IDENTIFIER, IDENTIFIER_MESSAGE).max(60),
        output: z.string().trim().regex(IDENTIFIER, IDENTIFIER_MESSAGE).max(60),
    }),
    required: z.boolean().default(true),
});
export type WorkflowArtifact = z.infer<typeof workflowArtifactSchema>;

export const workflowSlaSchema = z.object({
    durationSeconds: z.number().int().positive().max(60 * 60 * 24 * 30),
    warnAtPercent: z.number().min(1).max(100).default(80),
    escalateAfterSeconds: z.number().int().nonnegative().max(60 * 60 * 24 * 30).default(0),
});
export type WorkflowSla = z.infer<typeof workflowSlaSchema>;

export const workflowFailureKindSchema = z.enum([
    'step-failed',
    'timeout',
    'budget-exceeded',
    'approval-rejected',
    'check-failed',
    'publish-rejected',
]);
export type WorkflowFailureKind = z.infer<typeof workflowFailureKindSchema>;

export const compensationRuleSchema = z.object({
    on: z.array(workflowFailureKindSchema).min(1).max(6),
    steps: z.array(z.string().trim().regex(IDENTIFIER, IDENTIFIER_MESSAGE).max(60)).min(1).max(20),
});
export type CompensationRule = z.infer<typeof compensationRuleSchema>;

export const failurePolicySchema = z.object({
    compensations: z.array(compensationRuleSchema).max(20).default([]),
    continueOnFailure: z.boolean().default(false),
});
export type FailurePolicy = z.infer<typeof failurePolicySchema>;

export const publishGateSchema = z.object({
    requiresApproval: z.boolean().default(false),
    checks: z.array(z.string().trim().regex(IDENTIFIER, IDENTIFIER_MESSAGE).max(60)).max(50).default([]),
});
export type PublishGate = z.infer<typeof publishGateSchema>;

export const workflowSpecSchema = z.object({
    id: z
        .string()
        .trim()
        .min(1)
        .max(80)
        .regex(/^[a-z][a-z0-9-]*$/, 'Use lower-case letters, digits and dashes'),
    name: z.string().trim().min(1).max(120),
    version: z.number().int().min(1),
    description: z.string().trim().max(2000).default(''),
    trigger: workflowTriggerSchema,
    inputs: z.array(workflowInputSchema).max(50).default([]),
    steps: z.array(workflowStepSchema).min(1).max(100),
    artifacts: z.array(workflowArtifactSchema).max(50).default([]),
    sla: workflowSlaSchema.nullable().default(null),
    onFailure: failurePolicySchema.default({ compensations: [], continueOnFailure: false }),
    publishGate: publishGateSchema.default({ requiresApproval: false, checks: [] }),
    metadata: z.record(z.string(), z.unknown()).default({}),
});
export type WorkflowSpec = z.infer<typeof workflowSpecSchema>;
export type WorkflowSpecInput = z.input<typeof workflowSpecSchema>;

export type WorkflowIssue = {
    code: string;
    message: string;
    stepId: string | null;
    severity: 'error' | 'warning';
};

export type WorkflowValidation = {
    valid: boolean;
    errors: WorkflowIssue[];
    warnings: WorkflowIssue[];
};

/* ------------------------------------------------------------------ */
/* Stored-document validation route                                    */
/* ------------------------------------------------------------------ */

export const workflowIssueSchema = z.object({
    code: z.string(),
    message: z.string(),
    stepId: z.string().nullable(),
    severity: z.enum(['error', 'warning']),
});

/** `GET /workflows/validate`: checks a stored workflow document by address, optionally one immutable version. */
export const workflowsContract = oc.tag('Workflows').prefix('/workflows').router({
    validate: oc
        .route({ method: 'GET', path: '/validate', summary: 'Check a stored workflow document: steps, dependencies, gates and reachability' })
        .input(
            z.object({
                scope: z.string().trim().min(1).max(200).default('global'),
                key: z.string().trim().min(1).max(120),
                version: z.coerce.number().int().min(1).optional(),
            }),
        )
        .output(
            z.object({
                document: z.object({ scope: z.string(), key: z.string(), version: z.number() }),
                valid: z.boolean(),
                errors: z.array(workflowIssueSchema),
                warnings: z.array(workflowIssueSchema),
            }),
        ),
});

export type ConditionContext = {
    inputs: Record<string, unknown>;
    steps: Record<string, { outputs: Record<string, unknown> }>;
};

/* ------------------------------------------------------------------ */
/* Conditions: a tiny tokenizer + recursive-descent parser/evaluator.  */
/* ------------------------------------------------------------------ */

export class WorkflowConditionError extends Error {
    constructor(message: string, readonly position: number) {
        super(`${message} (at ${position})`);
        this.name = 'WorkflowConditionError';
    }
}

type ConditionTokenKind = 'number' | 'string' | 'identifier' | 'operator' | 'punctuation';

type ConditionToken = {
    kind: ConditionTokenKind;
    value: string | number;
    start: number;
};

type ComparisonOperator = '==' | '!=' | '>' | '>=' | '<' | '<=' | 'in';

type ConditionNode =
    | { kind: 'literal'; value: string | number | boolean | null }
    | { kind: 'reference'; path: string[] }
    | { kind: 'list'; items: ConditionNode[] }
    | { kind: 'not'; operand: ConditionNode }
    | { kind: 'binary'; operator: 'and' | 'or'; left: ConditionNode; right: ConditionNode }
    | { kind: 'comparison'; operator: ComparisonOperator; left: ConditionNode; right: ConditionNode };

const COMPARISON_OPERATORS: ComparisonOperator[] = ['==', '!=', '>', '>=', '<', '<=', 'in'];
const IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*/;
const NUMBER_PATTERN = /^-?\d+(?:\.\d+)?/;

function tokenizeCondition(source: string): ConditionToken[] {
    const tokens: ConditionToken[] = [];
    let index = 0;

    while (index < source.length) {
        const char = source[index]!;
        if (/\s/.test(char)) {
            index++;
            continue;
        }

        if (char === "'" || char === '"') {
            const quote = char;
            const start = index;
            index++;
            let value = '';
            let closed = false;
            while (index < source.length) {
                const current = source[index]!;
                if (current === '\\' && index + 1 < source.length) {
                    value += source[index + 1]!;
                    index += 2;
                    continue;
                }
                if (current === quote) {
                    closed = true;
                    index++;
                    break;
                }
                value += current;
                index++;
            }
            if (!closed) throw new WorkflowConditionError('Unterminated string', start);
            tokens.push({ kind: 'string', value, start });
            continue;
        }

        if (char === '-' && /\d/.test(source[index + 1] ?? '')) {
            const match = NUMBER_PATTERN.exec(source.slice(index));
            if (!match) throw new WorkflowConditionError(`Bad number at ${index}`, index);
            tokens.push({ kind: 'number', value: Number(match[0]), start: index });
            index += match[0].length;
            continue;
        }

        if (/\d/.test(char)) {
            const match = NUMBER_PATTERN.exec(source.slice(index));
            if (!match) throw new WorkflowConditionError(`Bad number at ${index}`, index);
            tokens.push({ kind: 'number', value: Number(match[0]), start: index });
            index += match[0].length;
            continue;
        }

        if (/[A-Za-z_]/.test(char)) {
            const match = IDENTIFIER_PATTERN.exec(source.slice(index));
            if (!match) throw new WorkflowConditionError(`Bad identifier at ${index}`, index);
            tokens.push({ kind: 'identifier', value: match[0], start: index });
            index += match[0].length;
            continue;
        }

        const pair = source.slice(index, index + 2);
        if (['&&', '||', '==', '!=', '>=', '<='].includes(pair)) {
            tokens.push({ kind: 'operator', value: pair, start: index });
            index += 2;
            continue;
        }

        if (['>', '<', '!'].includes(char)) {
            tokens.push({ kind: 'operator', value: char, start: index });
            index++;
            continue;
        }

        if (['(', ')', '[', ']', ','].includes(char)) {
            tokens.push({ kind: 'punctuation', value: char, start: index });
            index++;
            continue;
        }

        throw new WorkflowConditionError(`Unexpected character "${char}"`, index);
    }

    return tokens;
}

class ConditionParser {
    private index = 0;

    constructor(
        private readonly tokens: ConditionToken[],
        private readonly source: string,
    ) {}

    parse(): ConditionNode {
        const node = this.parseOr();
        if (this.peek()) {
            const token = this.peek()!;
            throw new WorkflowConditionError(`Unexpected "${String(token.value)}"`, token.start);
        }
        return node;
    }

    private peek(): ConditionToken | undefined {
        return this.tokens[this.index];
    }

    private fail(message: string): never {
        const token = this.peek();
        throw new WorkflowConditionError(message, token?.start ?? this.source.length);
    }

    private matchOperator(...operators: string[]): boolean {
        const token = this.peek();
        if (token?.kind === 'operator' && operators.includes(String(token.value))) {
            this.index++;
            return true;
        }
        return false;
    }

    private matchKeyword(...keywords: string[]): boolean {
        const token = this.peek();
        if (token?.kind === 'identifier' && keywords.includes(String(token.value))) {
            this.index++;
            return true;
        }
        return false;
    }

    private expectPunctuation(value: string): void {
        const token = this.peek();
        if (token?.kind !== 'punctuation' || token.value !== value) {
            this.fail(`Expected "${value}"`);
        }
        this.index++;
    }

    private parseOr(): ConditionNode {
        let left = this.parseAnd();
        while (this.matchOperator('||') || this.matchKeyword('or')) {
            left = { kind: 'binary', operator: 'or', left, right: this.parseAnd() };
        }
        return left;
    }

    private parseAnd(): ConditionNode {
        let left = this.parseNot();
        while (this.matchOperator('&&') || this.matchKeyword('and')) {
            left = { kind: 'binary', operator: 'and', left, right: this.parseNot() };
        }
        return left;
    }

    private parseNot(): ConditionNode {
        if (this.matchOperator('!') || this.matchKeyword('not')) {
            return { kind: 'not', operand: this.parseNot() };
        }
        return this.parseComparison();
    }

    private parseComparison(): ConditionNode {
        const left = this.parsePrimary();
        const token = this.peek();
        if (token?.kind === 'operator' && COMPARISON_OPERATORS.includes(token.value as ComparisonOperator)) {
            this.index++;
            return {
                kind: 'comparison',
                operator: token.value as ComparisonOperator,
                left,
                right: this.parsePrimary(),
            };
        }
        if (token?.kind === 'identifier' && token.value === 'in') {
            this.index++;
            return { kind: 'comparison', operator: 'in', left, right: this.parsePrimary() };
        }
        return left;
    }

    private parsePrimary(): ConditionNode {
        const token = this.peek();
        if (!token) this.fail('Unexpected end of condition');

        if (token.kind === 'number' || token.kind === 'string') {
            this.index++;
            return { kind: 'literal', value: token.value };
        }

        if (token.kind === 'punctuation' && token.value === '(') {
            this.index++;
            const node = this.parseOr();
            this.expectPunctuation(')');
            return node;
        }

        if (token.kind === 'punctuation' && token.value === '[') {
            this.index++;
            const items: ConditionNode[] = [];
            if (!(this.peek()?.kind === 'punctuation' && this.peek()?.value === ']')) {
                do {
                    items.push(this.parseOr());
                } while (this.matchPunctuation(','));
            }
            this.expectPunctuation(']');
            return { kind: 'list', items };
        }

        if (token.kind === 'identifier') {
            this.index++;
            if (token.value === 'true') return { kind: 'literal', value: true };
            if (token.value === 'false') return { kind: 'literal', value: false };
            if (token.value === 'null') return { kind: 'literal', value: null };
            return { kind: 'reference', path: String(token.value).split('.') };
        }

        this.fail(`Unexpected "${String(token.value)}"`);
    }

    private matchPunctuation(value: string): boolean {
        const token = this.peek();
        if (token?.kind === 'punctuation' && token.value === value) {
            this.index++;
            return true;
        }
        return false;
    }
}

/** Parses a condition into an AST. Throws `WorkflowConditionError` on bad syntax. */
export function parseCondition(expression: string): ConditionNode {
    return new ConditionParser(tokenizeCondition(expression), expression).parse();
}

function readPath(value: unknown, path: string[]): unknown {
    let current = value;
    for (const key of path) {
        if (current !== null && typeof current === 'object' && !Array.isArray(current)) {
            current = (current as Record<string, unknown>)[key];
        } else {
            return undefined;
        }
    }
    return current;
}

function resolveConditionPath(path: string[], context: ConditionContext): unknown {
    if (path[0] === 'inputs' && path.length >= 2) {
        return readPath(context.inputs, path.slice(1));
    }
    if (path[0] === 'steps' && path[2] === 'outputs' && path.length >= 4) {
        const step = context.steps[path[1]!];
        if (!step) return undefined;
        return readPath(step.outputs, path.slice(3));
    }
    return undefined;
}

function equalish(left: unknown, right: unknown): boolean {
    if (Object.is(left, right)) return true;
    // `null` and a missing reference are the same thing to a workflow author: "no value".
    if (left === null || left === undefined) return right === null || right === undefined;
    if (right === null || right === undefined) return false;
    if (typeof left !== typeof right) return false;
    if (left !== null && right !== null && typeof left === 'object' && typeof right === 'object') {
        try {
            return JSON.stringify(left) === JSON.stringify(right);
        } catch {
            return false;
        }
    }
    return false;
}

function truthy(value: unknown): boolean {
    if (value === null || value === undefined) return false;
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return value !== 0 && !Number.isNaN(value);
    if (typeof value === 'string') return value.length > 0;
    return true;
}

function compareValues(operator: ComparisonOperator, left: unknown, right: unknown): boolean {
    if (operator === '==') return equalish(left, right);
    if (operator === '!=') return !equalish(left, right);
    if (operator === 'in') return Array.isArray(right) && right.some((item) => equalish(item, left));
    if (typeof left === 'number' && typeof right === 'number') {
        if (operator === '>') return left > right;
        if (operator === '>=') return left >= right;
        if (operator === '<') return left < right;
        return left <= right;
    }
    if (typeof left === 'string' && typeof right === 'string') {
        if (operator === '>') return left > right;
        if (operator === '>=') return left >= right;
        if (operator === '<') return left < right;
        return left <= right;
    }
    return false;
}

function evaluateNode(node: ConditionNode, context: ConditionContext): unknown {
    switch (node.kind) {
        case 'literal':
            return node.value;
        case 'reference':
            return resolveConditionPath(node.path, context);
        case 'list':
            return node.items.map((item) => evaluateNode(item, context));
        case 'not':
            return !truthy(evaluateNode(node.operand, context));
        case 'binary': {
            const left = truthy(evaluateNode(node.left, context));
            if (node.operator === 'and') return left && truthy(evaluateNode(node.right, context));
            return left || truthy(evaluateNode(node.right, context));
        }
        case 'comparison':
            return compareValues(node.operator, evaluateNode(node.left, context), evaluateNode(node.right, context));
    }
}

/** Evaluates a parsed condition. Missing references read as `undefined`; they never throw. */
export function evaluateCondition(expression: string, context: ConditionContext): boolean {
    return truthy(evaluateNode(parseCondition(expression), context));
}

export type ConditionRefs = {
    inputs: string[];
    outputs: Array<{ step: string; output: string }>;
    /** Reference paths that are neither `inputs.x` nor `steps.s.outputs.y`. */
    invalid: string[];
};

function walkReferences(node: ConditionNode, out: ConditionRefs): void {
    switch (node.kind) {
        case 'reference': {
            const path = node.path;
            if (path.length === 2 && path[0] === 'inputs') {
                if (!out.inputs.includes(path[1]!)) out.inputs.push(path[1]!);
            } else if (path.length === 4 && path[0] === 'steps' && path[2] === 'outputs') {
                const entry = { step: path[1]!, output: path[3]! };
                if (!out.outputs.some((item) => item.step === entry.step && item.output === entry.output)) {
                    out.outputs.push(entry);
                }
            } else {
                const rendered = path.join('.');
                if (!out.invalid.includes(rendered)) out.invalid.push(rendered);
            }
            return;
        }
        case 'list':
            for (const item of node.items) walkReferences(item, out);
            return;
        case 'not':
            walkReferences(node.operand, out);
            return;
        case 'binary':
            walkReferences(node.left, out);
            walkReferences(node.right, out);
            return;
        case 'comparison':
            walkReferences(node.left, out);
            walkReferences(node.right, out);
            return;
        case 'literal':
            return;
    }
}

/** Every input/output a condition reads, for validation and docs. Throws on bad syntax. */
export function conditionReferences(expression: string): ConditionRefs {
    const out: ConditionRefs = { inputs: [], outputs: [], invalid: [] };
    walkReferences(parseCondition(expression), out);
    return out;
}

/* ------------------------------------------------------------------ */
/* Validation                                                          */
/* ------------------------------------------------------------------ */

export class WorkflowGraphError extends Error {
    constructor(
        message: string,
        readonly code: 'cycle' | 'unknown-dependency' | 'duplicate-step',
    ) {
        super(message);
        this.name = 'WorkflowGraphError';
    }
}

export class WorkflowFanOutError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'WorkflowFanOutError';
    }
}

export class WorkflowSlaError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'WorkflowSlaError';
    }
}

function issue(
    code: string,
    message: string,
    stepId: string | null = null,
    severity: 'error' | 'warning' = 'error',
): WorkflowIssue {
    return { code, message, stepId, severity };
}

function upstreamIds(spec: WorkflowSpec, id: string): Set<string> {
    const byId = new Map(spec.steps.map((step) => [step.id, step]));
    const seen = new Set<string>();
    const stack = [...(byId.get(id)?.dependsOn ?? [])];
    while (stack.length > 0) {
        const current = stack.pop()!;
        if (seen.has(current) || !byId.has(current)) continue;
        seen.add(current);
        stack.push(...byId.get(current)!.dependsOn);
    }
    return seen;
}

function typesCompatible(left: WorkflowValueType, right: WorkflowValueType): boolean {
    return left === 'any' || right === 'any' || left === right;
}

function invalidateExpression(
    expression: string,
    ownerId: string,
    spec: WorkflowSpec,
    byId: Map<string, WorkflowStep>,
    issues: WorkflowIssue[],
): void {
    let refs: ConditionRefs;
    try {
        refs = conditionReferences(expression);
    } catch (error) {
        issues.push(issue('invalid-condition', (error as Error).message, ownerId));
        return;
    }

    const inputKeys = new Set(spec.inputs.map((input) => input.key));
    const upstream = upstreamIds(spec, ownerId);
    for (const key of refs.inputs) {
        if (!inputKeys.has(key)) {
            issues.push(issue('unknown-input', `Unknown input "${key}" in condition of step "${ownerId}"`, ownerId));
        }
    }
    for (const ref of refs.outputs) {
        const target = byId.get(ref.step);
        if (!target) {
            issues.push(
                issue('unknown-step-reference', `Condition of step "${ownerId}" refers to unknown step "${ref.step}"`, ownerId),
            );
        } else if (!target.outputs.some((output) => output.key === ref.output)) {
            issues.push(
                issue(
                    'unknown-output-reference',
                    `Condition of step "${ownerId}" refers to output "${ref.step}.${ref.output}" that is not declared`,
                    ownerId,
                ),
            );
        } else if (!upstream.has(ref.step)) {
            issues.push(
                issue(
                    'forward-reference',
                    `Condition of step "${ownerId}" reads output of "${ref.step}", which does not run before it`,
                    ownerId,
                ),
            );
        }
    }
    for (const path of refs.invalid) {
        issues.push(
            issue(
                'invalid-condition-reference',
                `Condition of step "${ownerId}" uses "${path}"; use inputs.<key> or steps.<step>.outputs.<key>`,
                ownerId,
            ),
        );
    }
}

function validateFanOutSource(
    step: WorkflowStep,
    spec: WorkflowSpec,
    byId: Map<string, WorkflowStep>,
    issues: WorkflowIssue[],
): void {
    if (!step.fanOut) return;
    const path = step.fanOut.over.split('.');
    if (path[0] === 'inputs' && path.length === 2) {
        const input = spec.inputs.find((item) => item.key === path[1]);
        if (!input) {
            issues.push(issue('unknown-input', `Fan-out of step "${step.id}" reads unknown input "${path[1]}"`, step.id));
        } else if (input.type !== 'array' && input.type !== 'object') {
            issues.push(issue('fanout-not-a-collection', `Fan-out of step "${step.id}" needs an array input`, step.id));
        }
        return;
    }
    if (path[0] === 'steps' && path.length === 4 && path[2] === 'outputs') {
        const target = byId.get(path[1]!);
        if (!target) {
            issues.push(issue('unknown-step-reference', `Fan-out of step "${step.id}" reads unknown step "${path[1]}"`, step.id));
            return;
        }
        const output = target.outputs.find((item) => item.key === path[3]);
        if (!output) {
            issues.push(
                issue('unknown-output-reference', `Fan-out of step "${step.id}" reads undeclared output "${path[1]}.${path[3]}"`, step.id),
            );
            return;
        }
        if (output.type !== 'array' && output.type !== 'any') {
            issues.push(issue('fanout-not-a-collection', `Fan-out of step "${step.id}" needs an array output`, step.id));
        }
        if (!upstreamIds(spec, step.id).has(target.id)) {
            issues.push(
                issue('forward-reference', `Fan-out of step "${step.id}" reads a step that does not run before it`, step.id),
            );
        }
        return;
    }
    issues.push(
        issue(
            'invalid-fanout-source',
            `Fan-out of step "${step.id}" must be inputs.<key> or steps.<step>.outputs.<key>`,
            step.id,
        ),
    );
}

/** Semantic validation: ids, edges, cycles, joins, references, approvals, artifacts, compensation. */
export function validateWorkflow(spec: WorkflowSpec): WorkflowValidation {
    const issues: WorkflowIssue[] = [];
    const byId = new Map<string, WorkflowStep>();
    const indexes = new Map<string, number>();

    spec.steps.forEach((step, index) => {
        if (byId.has(step.id)) {
            issues.push(issue('duplicate-step-id', `Step id "${step.id}" is used more than once`, step.id));
        } else {
            byId.set(step.id, step);
            indexes.set(step.id, index);
        }
    });

    const dependents = new Map<string, string[]>();
    for (const step of spec.steps) {
        if (step.dependsOn.includes(step.id)) {
            issues.push(issue('self-dependency', `Step "${step.id}" depends on itself`, step.id));
        }
        const uniqueDeps = new Set(step.dependsOn);
        if (uniqueDeps.size !== step.dependsOn.length) {
            issues.push(issue('duplicate-dependency', `Step "${step.id}" lists a dependency twice`, step.id));
        }
        for (const dependency of step.dependsOn) {
            if (!byId.has(dependency)) {
                issues.push(issue('unknown-dependency', `Step "${step.id}" depends on unknown step "${dependency}"`, step.id));
            } else {
                const list = dependents.get(dependency) ?? [];
                list.push(step.id);
                dependents.set(dependency, list);
            }
        }
    }

    // Cycles (iterative colours over known edges).
    const colour = new Map<string, 'visiting' | 'done'>();
    const stack: string[] = [];
    const reported = new Set<string>();
    const visit = (id: string): void => {
        colour.set(id, 'visiting');
        stack.push(id);
        for (const dependency of byId.get(id)?.dependsOn ?? []) {
            if (!byId.has(dependency)) continue;
            const state = colour.get(dependency);
            if (state === 'visiting') {
                const start = stack.indexOf(dependency);
                const cycle = [...stack.slice(start), dependency];
                const key = [...new Set(cycle)].sort().join(',');
                if (!reported.has(key)) {
                    reported.add(key);
                    issues.push(issue('cycle', `Dependency cycle: ${cycle.join(' -> ')}`, dependency));
                }
            } else if (!state) {
                visit(dependency);
            }
        }
        stack.pop();
        colour.set(id, 'done');
    };
    for (const step of spec.steps) {
        if (!colour.has(step.id)) visit(step.id);
    }

    // Reachability from roots, and orphan roots (a lone step is fine).
    const roots = spec.steps.filter((step) => step.dependsOn.length === 0);
    if (roots.length > 0) {
        const reachable = new Set(roots.map((step) => step.id));
        const queue = [...reachable];
        while (queue.length > 0) {
            const current = queue.shift()!;
            for (const dependent of dependents.get(current) ?? []) {
                if (!reachable.has(dependent)) {
                    reachable.add(dependent);
                    queue.push(dependent);
                }
            }
        }
        for (const step of spec.steps) {
            if (!reachable.has(step.id)) {
                issues.push(issue('unreachable', `Step "${step.id}" cannot be reached from any root step`, step.id));
            }
        }
    }
    if (spec.steps.length > 1) {
        for (const step of roots) {
            if ((dependents.get(step.id) ?? []).length === 0) {
                issues.push(issue('orphan-step', `Root step "${step.id}" has no dependents`, step.id, 'warning'));
            }
        }
    }

    // Inputs.
    const inputKeys = new Set<string>();
    for (const input of spec.inputs) {
        if (inputKeys.has(input.key)) {
            issues.push(issue('duplicate-input', `Input "${input.key}" is declared more than once`));
        }
        inputKeys.add(input.key);
        if (input.type === 'enum') {
            if (input.options.length === 0) {
                issues.push(issue('enum-without-options', `Enum input "${input.key}" has no options`));
            } else if (
                input.default !== null &&
                input.default !== undefined &&
                !input.options.includes(String(input.default))
            ) {
                issues.push(issue('invalid-input-default', `Default of enum input "${input.key}" is not one of its options`));
            }
        }
    }

    // Steps: join/fan-out/approval placement, conditions, outputs.
    for (const step of spec.steps) {
        if (step.fanOut && step.kind !== 'agent' && step.kind !== 'check') {
            issues.push(issue('invalid-fanout', `Only agent and check steps can fan out ("${step.id}")`, step.id));
        }
        if (step.fanOut && step.kind === 'approval') {
            issues.push(issue('approval-fanout', `Approval step "${step.id}" cannot fan out`, step.id));
        }
        if (step.fanOut) validateFanOutSource(step, spec, byId, issues);

        if (step.join && step.kind !== 'join') {
            issues.push(issue('invalid-join', `Only join steps can declare a join policy ("${step.id}")`, step.id));
        }
        if (step.kind === 'join') {
            if (!step.join) {
                issues.push(issue('join-without-policy', `Join step "${step.id}" needs a join policy`, step.id));
            }
            const source = step.dependsOn.length === 1 ? byId.get(step.dependsOn[0]!) : undefined;
            if (step.dependsOn.length < 2 && !source?.fanOut) {
                issues.push(
                    issue('join-needs-dependencies', `Join step "${step.id}" needs two dependents or one fan-out step`, step.id),
                );
            }
            if (step.join && step.join.policy === 'quorum' && step.join.quorum > Math.max(1, step.dependsOn.length)) {
                issues.push(issue('join-quorum', `Quorum of join step "${step.id}" exceeds its dependencies`, step.id));
            }
        }

        if (step.kind === 'approval') {
            if (step.approvals.length === 0) {
                issues.push(issue('approval-without-approvers', `Approval step "${step.id}" has no approver`, step.id));
            }
            if (step.dependsOn.length === 0 && spec.steps.length > 1) {
                issues.push(issue('approval-without-context', `Approval step "${step.id}" should run after some work`, step.id));
            }
        } else if (step.approvals.length > 0) {
            issues.push(issue('approvals-on-non-approval', `Step "${step.id}" declares approvers but is not an approval step`, step.id));
        }

        if (step.when) invalidateExpression(step.when, step.id, spec, byId, issues);

        const outputKeys = new Set<string>();
        for (const output of step.outputs) {
            if (outputKeys.has(output.key)) {
                issues.push(issue('duplicate-output', `Step "${step.id}" declares output "${output.key}" twice`, step.id));
            }
            outputKeys.add(output.key);
        }
    }

    // Artifacts must come from a declared output.
    const artifactKeys = new Set<string>();
    for (const artifact of spec.artifacts) {
        if (artifactKeys.has(artifact.key)) {
            issues.push(issue('duplicate-artifact', `Artifact "${artifact.key}" is declared twice`));
        }
        artifactKeys.add(artifact.key);
        const target = byId.get(artifact.from.step);
        if (!target) {
            issues.push(
                issue('unknown-artifact-source', `Artifact "${artifact.key}" comes from unknown step "${artifact.from.step}"`),
            );
            continue;
        }
        const output = target.outputs.find((item) => item.key === artifact.from.output);
        if (!output) {
            issues.push(
                issue(
                    'unknown-artifact-source',
                    `Artifact "${artifact.key}" comes from undeclared output "${artifact.from.step}.${artifact.from.output}"`,
                ),
            );
        } else if (!typesCompatible(artifact.type, output.type)) {
            issues.push(
                issue(
                    'artifact-type-mismatch',
                    `Artifact "${artifact.key}" is ${artifact.type} but ${artifact.from.step}.${artifact.from.output} is ${output.type}`,
                    target.id,
                    'warning',
                ),
            );
        }
    }

    // Publish gate.
    for (const checkId of spec.publishGate.checks) {
        const step = byId.get(checkId);
        if (!step) {
            issues.push(issue('unknown-publish-check', `Publish gate refers to unknown step "${checkId}"`));
        } else if (step.kind !== 'check') {
            issues.push(issue('publish-check-not-check', `Publish gate check "${checkId}" is not an automatic check step`));
        }
    }
    if (spec.publishGate.requiresApproval && !spec.steps.some((step) => step.kind === 'approval')) {
        issues.push(issue('publish-approval-missing', 'Publishing requires approval but the workflow has no approval step'));
    }
    if (spec.publishGate.checks.length === 0) {
        const checks = spec.steps.filter((step) => step.kind === 'check').map((step) => step.id);
        if (checks.length > 0) {
            issues.push(
                issue(
                    'gate-without-checks',
                    `Publish gate names no check step; the automatic checks ${checks.join(', ')} do not block publishing`,
                    null,
                    'warning',
                ),
            );
        }
    }

    // Failure compensation.
    const compensationIds = new Set(spec.steps.filter((step) => step.kind === 'compensation').map((step) => step.id));
    for (const rule of spec.onFailure.compensations) {
        for (const id of rule.steps) {
            const step = byId.get(id);
            if (!step) {
                issues.push(issue('unknown-compensation-step', `Compensation refers to unknown step "${id}"`));
            } else if (step.kind !== 'compensation') {
                issues.push(issue('invalid-compensation-step', `Compensation step "${id}" is not a compensation step`, id));
            }
        }
    }
    for (const step of spec.steps) {
        if (step.kind === 'compensation') continue;
        for (const dependency of step.dependsOn) {
            if (compensationIds.has(dependency)) {
                issues.push(
                    issue('compensation-in-path', `Step "${step.id}" depends on compensation step "${dependency}"`, step.id),
                );
            }
        }
    }

    return {
        valid: issues.every((item) => item.severity !== 'error'),
        errors: issues.filter((item) => item.severity === 'error'),
        warnings: issues.filter((item) => item.severity === 'warning'),
    };
}

/* ------------------------------------------------------------------ */
/* Graph order, batches, estimates                                     */
/* ------------------------------------------------------------------ */

function insertBySpecOrder(list: string[], id: string, indexes: Map<string, number>): void {
    const rank = indexes.get(id) ?? Number.MAX_SAFE_INTEGER;
    let at = 0;
    while (at < list.length && (indexes.get(list[at]!) ?? Number.MAX_SAFE_INTEGER) < rank) at++;
    list.splice(at, 0, id);
}

/** Stable topological order (spec order breaks ties). Throws on cycles, duplicates or unknown edges. */
export function topologicalOrder(spec: WorkflowSpec): string[] {
    const byId = new Map<string, WorkflowStep>();
    const indexes = new Map<string, number>();
    for (const [index, step] of spec.steps.entries()) {
        if (byId.has(step.id)) throw new WorkflowGraphError(`Duplicate step id "${step.id}"`, 'duplicate-step');
        byId.set(step.id, step);
        indexes.set(step.id, index);
    }

    const indegree = new Map<string, number>();
    const dependents = new Map<string, string[]>();
    for (const step of spec.steps) {
        for (const dependency of step.dependsOn) {
            if (!byId.has(dependency)) {
                throw new WorkflowGraphError(`Step "${step.id}" depends on unknown step "${dependency}"`, 'unknown-dependency');
            }
            if (dependency === step.id) {
                throw new WorkflowGraphError(`Step "${step.id}" depends on itself`, 'cycle');
            }
            const list = dependents.get(dependency) ?? [];
            list.push(step.id);
            dependents.set(dependency, list);
        }
        indegree.set(step.id, step.dependsOn.length);
    }

    const ready = spec.steps.filter((step) => step.dependsOn.length === 0).map((step) => step.id);
    const order: string[] = [];
    while (ready.length > 0) {
        const id = ready.shift()!;
        order.push(id);
        for (const dependent of dependents.get(id) ?? []) {
            const next = (indegree.get(dependent) ?? 0) - 1;
            indegree.set(dependent, next);
            if (next === 0) insertBySpecOrder(ready, dependent, indexes);
        }
    }
    if (order.length !== spec.steps.length) {
        throw new WorkflowGraphError('Workflow contains a dependency cycle', 'cycle');
    }
    return order;
}

/** Levels of steps that may run concurrently: level 0 is the roots, a step sits one past its deepest dependency. */
export function topologicalLevels(spec: WorkflowSpec): string[][] {
    const byId = new Map(spec.steps.map((step) => [step.id, step]));
    const depth = new Map<string, number>();
    const levels: string[][] = [];
    for (const id of topologicalOrder(spec)) {
        const dependencies = byId.get(id)!.dependsOn;
        const level = dependencies.length === 0 ? 0 : Math.max(...dependencies.map((dep) => depth.get(dep) ?? 0)) + 1;
        depth.set(id, level);
        (levels[level] ??= []).push(id);
    }
    return levels;
}

export type StepBatch = { level: number; steps: string[] };

/** Parallel-ready batches, in order. */
export function parallelBatches(spec: WorkflowSpec): StepBatch[] {
    return topologicalLevels(spec).map((steps, level) => ({ level, steps }));
}

export type WorkflowEstimate = {
    order: string[];
    levels: string[][];
    batches: StepBatch[];
    criticalPath: string[];
    durationSeconds: number;
    costUsd: number;
    tokens: number;
    parallelWidth: number;
};

/** Critical path and totals from the declared step budgets. Pure arithmetic, no samples. */
export function estimateWorkflow(spec: WorkflowSpec): WorkflowEstimate {
    const byId = new Map(spec.steps.map((step) => [step.id, step]));
    const order = topologicalOrder(spec);
    const levels = topologicalLevels(spec);
    const finish = new Map<string, number>();
    const previous = new Map<string, string | null>();

    for (const id of order) {
        const duration = byId.get(id)!.budgets.timeoutSeconds;
        let best = 0;
        let bestDependency: string | null = null;
        for (const dependency of byId.get(id)!.dependsOn) {
            const candidate = finish.get(dependency) ?? 0;
            if (candidate > best) {
                best = candidate;
                bestDependency = dependency;
            }
        }
        finish.set(id, best + duration);
        previous.set(id, bestDependency);
    }

    let end: string | null = null;
    for (const id of order) {
        if (end === null || (finish.get(id) ?? 0) > (finish.get(end) ?? 0)) end = id;
    }
    const criticalPath: string[] = [];
    for (let current = end; current !== null; current = previous.get(current) ?? null) {
        criticalPath.unshift(current);
    }

    let costUsd = 0;
    let tokens = 0;
    for (const step of spec.steps) {
        costUsd += step.budgets.maxUsd;
        tokens += step.budgets.maxTokens;
    }

    return {
        order,
        levels,
        batches: levels.map((steps, level) => ({ level, steps })),
        criticalPath,
        durationSeconds: end === null ? 0 : (finish.get(end) ?? 0),
        costUsd,
        tokens,
        parallelWidth: levels.reduce((width, steps) => Math.max(width, steps.length), 0),
    };
}

/* ------------------------------------------------------------------ */
/* Fan-out / fan-in                                                    */
/* ------------------------------------------------------------------ */

export type FanOutInstance = { index: number; key: string; value: unknown };

/** Expands the field value into one instance per element, enforcing `maxInstances`. */
export function expandFanOut(fanOut: FanOut, value: unknown): FanOutInstance[] {
    if (!Array.isArray(value)) {
        throw new WorkflowFanOutError(`Fan-out "${fanOut.over}" expected an array`);
    }
    if (value.length > fanOut.maxInstances) {
        throw new WorkflowFanOutError(`Fan-out "${fanOut.over}" has ${value.length} items, above the limit of ${fanOut.maxInstances}`);
    }
    return value.map((item, index) => ({ index, key: `${fanOut.itemName}[${index}]`, value: item }));
}

/** Resolves a step's fan-out field against inputs and already-known outputs, then expands it. */
export function planFanOut(step: WorkflowStep, context: ConditionContext): FanOutInstance[] {
    if (!step.fanOut) return [];
    return expandFanOut(step.fanOut, resolveConditionPath(step.fanOut.over.split('.'), context));
}

export type JoinResult = {
    satisfied: boolean;
    quorum: number;
    completed: number;
    total: number;
    waiting: number;
    failed: number;
};

/** Whether a join can move on: all, any, or at least `quorum` of its upstream steps. */
export function resolveJoin(join: Join, completed: number, total: number, failed = 0): JoinResult {
    const safeTotal = Math.max(0, total);
    const done = Math.max(0, Math.min(completed, safeTotal));
    const broke = Math.max(0, Math.min(failed, safeTotal - done));
    const quorum =
        join.policy === 'all' ? safeTotal : join.policy === 'any' ? Math.min(1, safeTotal) : Math.min(join.quorum, safeTotal);
    return {
        satisfied: safeTotal > 0 && done >= quorum,
        quorum,
        completed: done,
        total: safeTotal,
        waiting: Math.max(0, safeTotal - done - broke),
        failed: broke,
    };
}

/* ------------------------------------------------------------------ */
/* Gates                                                               */
/* ------------------------------------------------------------------ */

export type GateBlocker = {
    code: string;
    message: string;
    stepId: string | null;
    kind: 'approval' | 'check' | 'artifact' | 'sla';
};

export type GateState = {
    approved?: string[];
    checks?: Record<string, boolean>;
    artifacts?: ArtifactValues;
    startedAt?: Date | string | number;
    now?: Date | string | number;
};

export type GateResult = { passed: boolean; blockers: GateBlocker[] };

/** Human approvals, automatic checks, required artifacts and the SLA, as blockers rather than throws. */
export function checkGates(spec: WorkflowSpec, state: GateState = {}): GateResult {
    const blockers: GateBlocker[] = [];
    const approved = new Set(state.approved ?? []);

    for (const step of spec.steps) {
        if (step.kind === 'approval' && !approved.has(step.id)) {
            blockers.push({
                code: 'approval-required',
                message: `Approval "${step.id}" has not been granted`,
                stepId: step.id,
                kind: 'approval',
            });
        }
    }

    for (const id of spec.publishGate.checks) {
        const value = state.checks?.[id];
        if (value === undefined) {
            blockers.push({ code: 'check-missing', message: `Automatic check "${id}" has not run`, stepId: id, kind: 'check' });
        } else if (!value) {
            blockers.push({ code: 'check-failed', message: `Automatic check "${id}" failed`, stepId: id, kind: 'check' });
        }
    }

    if (spec.publishGate.requiresApproval) {
        const approvalSteps = spec.steps.filter((step) => step.kind === 'approval');
        if (approvalSteps.length === 0) {
            blockers.push({
                code: 'publish-approval-missing',
                message: 'Publishing requires approval but the workflow has no approval step',
                stepId: null,
                kind: 'approval',
            });
        } else if (!approvalSteps.some((step) => approved.has(step.id))) {
            blockers.push({
                code: 'publish-approval',
                message: 'Publishing requires at least one approved approval step',
                stepId: null,
                kind: 'approval',
            });
        }
    }

    if (state.artifacts) {
        for (const error of validateArtifacts(spec, state.artifacts).errors) {
            blockers.push({ code: error.code, message: error.message, stepId: error.stepId, kind: 'artifact' });
        }
    }

    if (spec.sla && state.startedAt !== undefined) {
        const status = slaStatus(spec, state.startedAt, state.now ?? Date.now());
        if (status && status.overdue) {
            blockers.push({
                code: status.state === 'escalated' ? 'sla-escalated' : 'sla-overdue',
                message: `Workflow SLA is ${status.state}`,
                stepId: null,
                kind: 'sla',
            });
        }
    }

    return { passed: blockers.length === 0, blockers };
}

/* ------------------------------------------------------------------ */
/* Templates                                                           */
/* ------------------------------------------------------------------ */

export const WORKFLOW_TEMPLATE_IDS = ['review', 'investigate', 'test', 'migrate', 'release', 'security-audit'] as const;
export type WorkflowTemplateId = (typeof WORKFLOW_TEMPLATE_IDS)[number];

function defineSpec(raw: WorkflowSpecInput): WorkflowSpec {
    return workflowSpecSchema.parse(raw);
}

const reviewTemplate = defineSpec({
    id: 'review-pull-request',
    name: 'Review a pull request',
    version: 1,
    description: 'Gather context, review the change, lint, and ask a human when the risk is high.',
    trigger: { kind: 'pr' },
    inputs: [
        { key: 'repository', type: 'string', required: true },
        { key: 'pullRequest', type: 'number', required: true },
        { key: 'risk', type: 'enum', default: 'low', options: ['low', 'medium', 'high'] },
    ],
    steps: [
        {
            id: 'gather',
            kind: 'agent',
            harness: 'insights.pullRequest',
            budgets: { maxUsd: 0.2, maxTokens: 20_000, timeoutSeconds: 120 },
            outputs: [{ key: 'context', type: 'object' }],
        },
        {
            id: 'review',
            kind: 'agent',
            dependsOn: ['gather'],
            prompt: 'Review the pull request and return findings plus a short summary.',
            budgets: { maxUsd: 0.8, maxTokens: 80_000, timeoutSeconds: 600 },
            outputs: [
                { key: 'findings', type: 'array' },
                { key: 'summary', type: 'string', required: false },
            ],
        },
        {
            id: 'lint',
            kind: 'check',
            dependsOn: ['review'],
            budgets: { maxUsd: 0.05, maxTokens: 0, timeoutSeconds: 180 },
        },
        {
            id: 'signoff',
            name: 'High-risk sign-off',
            kind: 'approval',
            dependsOn: ['lint'],
            when: "inputs.risk == 'high'",
            approvals: [{ role: 'reviewer', quorum: 1 }],
            budgets: { maxUsd: 0, maxTokens: 0, timeoutSeconds: 0 },
        },
        {
            id: 'publish',
            kind: 'agent',
            dependsOn: ['lint'],
            prompt: 'Post the review on the pull request.',
            budgets: { maxUsd: 0.1, maxTokens: 5_000, timeoutSeconds: 60 },
        },
    ],
    artifacts: [{ key: 'summary', type: 'string', from: { step: 'review', output: 'summary' }, required: false }],
    sla: { durationSeconds: 1_800 },
    publishGate: { requiresApproval: false, checks: ['lint'] },
    metadata: { template: 'review' },
});

const investigateTemplate = defineSpec({
    id: 'investigate-question',
    name: 'Investigate a question',
    version: 1,
    description: 'Collect sources, analyse them when a repository is given, answer and check citations.',
    trigger: { kind: 'chat' },
    inputs: [
        { key: 'question', type: 'string', required: true },
        { key: 'repository', type: 'string' },
    ],
    steps: [
        {
            id: 'gather',
            kind: 'agent',
            prompt: 'Collect the relevant sources for the question.',
            budgets: { maxUsd: 0.3, maxTokens: 30_000, timeoutSeconds: 300 },
            outputs: [{ key: 'sources', type: 'array' }],
        },
        {
            id: 'analyze',
            kind: 'agent',
            dependsOn: ['gather'],
            when: 'inputs.repository != null',
            prompt: 'Read the repository at the current revision and note the relevant code.',
            budgets: { maxUsd: 0.6, maxTokens: 60_000, timeoutSeconds: 600 },
            outputs: [{ key: 'findings', type: 'array' }],
        },
        {
            id: 'answer',
            kind: 'agent',
            dependsOn: ['gather'],
            prompt: 'Write the answer with citations.',
            budgets: { maxUsd: 0.2, maxTokens: 20_000, timeoutSeconds: 300 },
            outputs: [{ key: 'text', type: 'string' }],
        },
        {
            id: 'citations',
            kind: 'check',
            dependsOn: ['answer'],
            budgets: { maxUsd: 0.02, maxTokens: 0, timeoutSeconds: 60 },
        },
    ],
    artifacts: [{ key: 'answer', type: 'string', from: { step: 'answer', output: 'text' } }],
    sla: { durationSeconds: 1_200, warnAtPercent: 75 },
    publishGate: { checks: ['citations'] },
    metadata: { template: 'investigate' },
});

const testTemplate = defineSpec({
    id: 'test-change',
    name: 'Test a change',
    version: 1,
    description: 'Set up the workspace, run the tests, triage failures and check for flakiness.',
    trigger: { kind: 'issue' },
    inputs: [
        { key: 'repository', type: 'string', required: true },
        { key: 'environment', type: 'enum', default: 'staging', options: ['staging', 'production'] },
    ],
    steps: [
        {
            id: 'checkout',
            kind: 'agent',
            prompt: 'Check out the repository and install its dependencies.',
            budgets: { maxUsd: 0.1, maxTokens: 5_000, timeoutSeconds: 300 },
            outputs: [{ key: 'workspace', type: 'string' }],
        },
        {
            id: 'test',
            kind: 'agent',
            dependsOn: ['checkout'],
            prompt: 'Run the test suite and report pass and fail counts.',
            budgets: { maxUsd: 0.4, maxTokens: 30_000, timeoutSeconds: 900 },
            outputs: [
                { key: 'passed', type: 'number' },
                { key: 'failed', type: 'number' },
            ],
        },
        {
            id: 'triage',
            kind: 'agent',
            dependsOn: ['test'],
            when: 'steps.test.outputs.failed > 0',
            prompt: 'Explain each failing test and suggest the smallest fix.',
            budgets: { maxUsd: 0.5, maxTokens: 40_000, timeoutSeconds: 600 },
            outputs: [{ key: 'causes', type: 'array' }],
        },
        {
            id: 'flake',
            kind: 'check',
            dependsOn: ['test'],
            budgets: { maxUsd: 0.05, maxTokens: 0, timeoutSeconds: 240 },
        },
        {
            id: 'report',
            kind: 'agent',
            dependsOn: ['test'],
            prompt: 'Summarise the run for the issue.',
            budgets: { maxUsd: 0.1, maxTokens: 5_000, timeoutSeconds: 120 },
            outputs: [{ key: 'text', type: 'string' }],
        },
    ],
    artifacts: [{ key: 'report', type: 'string', from: { step: 'report', output: 'text' } }],
    sla: { durationSeconds: 2_400 },
    publishGate: { checks: ['flake'] },
    metadata: { template: 'test' },
});

const migrateTemplate = defineSpec({
    id: 'migrate-packages',
    name: 'Migrate packages',
    version: 1,
    description: 'Plan a migration, fan out one instance per package, verify, then publish with approval.',
    trigger: { kind: 'manual' },
    inputs: [
        { key: 'repository', type: 'string', required: true },
        { key: 'packages', type: 'array', required: true },
    ],
    steps: [
        {
            id: 'plan',
            kind: 'agent',
            prompt: 'Write the migration plan for the selected packages.',
            budgets: { maxUsd: 0.5, maxTokens: 40_000, timeoutSeconds: 600 },
            outputs: [{ key: 'steps', type: 'array' }],
        },
        {
            id: 'migrate',
            kind: 'agent',
            dependsOn: ['plan'],
            prompt: 'Apply the migration to one package.',
            fanOut: { over: 'inputs.packages', itemName: 'package', maxInstances: 25 },
            budgets: { maxUsd: 0.6, maxTokens: 40_000, timeoutSeconds: 900 },
            outputs: [{ key: 'result', type: 'string' }],
        },
        {
            id: 'verify',
            kind: 'join',
            dependsOn: ['migrate'],
            join: { policy: 'quorum', quorum: 1 },
            budgets: { maxUsd: 0.2, maxTokens: 10_000, timeoutSeconds: 600 },
        },
        {
            id: 'regression',
            kind: 'check',
            dependsOn: ['verify'],
            budgets: { maxUsd: 0.05, maxTokens: 0, timeoutSeconds: 900 },
        },
        {
            id: 'signoff',
            kind: 'approval',
            dependsOn: ['regression'],
            approvals: [{ role: 'maintainer', quorum: 1 }],
        },
        {
            id: 'publish',
            kind: 'agent',
            dependsOn: ['signoff'],
            prompt: 'Open the pull request with the migration.',
            budgets: { maxUsd: 0.1, maxTokens: 5_000, timeoutSeconds: 120 },
            outputs: [{ key: 'url', type: 'string' }],
        },
        {
            id: 'rollback',
            kind: 'compensation',
            dependsOn: ['plan'],
            prompt: 'Restore the packages to their pre-migration revision.',
            budgets: { maxUsd: 0.2, maxTokens: 5_000, timeoutSeconds: 300 },
        },
    ],
    artifacts: [
        { key: 'pullRequest', type: 'string', from: { step: 'publish', output: 'url' } },
        { key: 'migration', type: 'string', from: { step: 'migrate', output: 'result' }, required: false },
    ],
    sla: { durationSeconds: 3_600, warnAtPercent: 80, escalateAfterSeconds: 900 },
    publishGate: { requiresApproval: true, checks: ['regression'] },
    onFailure: {
        compensations: [{ on: ['step-failed', 'timeout', 'check-failed'], steps: ['rollback'] }],
    },
    metadata: { template: 'migrate' },
});

const releaseTemplate = defineSpec({
    id: 'release-build',
    name: 'Release a build',
    version: 1,
    description: 'Build, scan, sign, approve and publish a release, with a rollback step on failure.',
    trigger: { kind: 'manual' },
    inputs: [
        { key: 'repository', type: 'string', required: true },
        { key: 'version', type: 'string', required: true },
    ],
    steps: [
        {
            id: 'build',
            kind: 'agent',
            prompt: 'Build the release artifact and record its digest.',
            budgets: { maxUsd: 0.8, maxTokens: 30_000, timeoutSeconds: 1_200 },
            outputs: [
                { key: 'image', type: 'string' },
                { key: 'digest', type: 'string' },
            ],
        },
        {
            id: 'security',
            kind: 'check',
            dependsOn: ['build'],
            budgets: { maxUsd: 0.1, maxTokens: 0, timeoutSeconds: 600 },
        },
        {
            id: 'sign',
            kind: 'agent',
            dependsOn: ['build'],
            prompt: 'Sign the artifact.',
            budgets: { maxUsd: 0.1, maxTokens: 5_000, timeoutSeconds: 300 },
            outputs: [{ key: 'signed', type: 'boolean' }],
        },
        {
            id: 'signoff',
            kind: 'approval',
            dependsOn: ['sign'],
            approvals: [{ role: 'release-manager', quorum: 1 }],
        },
        {
            id: 'publish',
            kind: 'agent',
            dependsOn: ['signoff'],
            prompt: 'Publish the release and return its URL.',
            budgets: { maxUsd: 0.2, maxTokens: 5_000, timeoutSeconds: 300 },
            outputs: [{ key: 'url', type: 'string' }],
        },
        {
            id: 'notify',
            kind: 'agent',
            dependsOn: ['publish'],
            prompt: 'Announce the release.',
            budgets: { maxUsd: 0.05, maxTokens: 3_000, timeoutSeconds: 60 },
        },
        {
            id: 'rollback',
            kind: 'compensation',
            dependsOn: ['build'],
            prompt: 'Withdraw the release and mark the build as withdrawn.',
            budgets: { maxUsd: 0.2, maxTokens: 5_000, timeoutSeconds: 300 },
        },
    ],
    artifacts: [
        { key: 'image', type: 'string', from: { step: 'build', output: 'image' } },
        { key: 'releaseUrl', type: 'string', from: { step: 'publish', output: 'url' }, required: false },
    ],
    sla: { durationSeconds: 2_700, warnAtPercent: 80, escalateAfterSeconds: 600 },
    publishGate: { requiresApproval: true, checks: ['security'] },
    onFailure: {
        compensations: [{ on: ['step-failed', 'timeout', 'budget-exceeded', 'publish-rejected'], steps: ['rollback'] }],
    },
    metadata: { template: 'release' },
});

const securityAuditTemplate = defineSpec({
    id: 'security-audit',
    name: 'Security audit',
    version: 1,
    description: 'Scan dependencies and code in parallel, merge the results, triage and report.',
    trigger: { kind: 'schedule', detail: '0 3 * * 1' },
    inputs: [
        { key: 'repository', type: 'string', required: true },
        { key: 'depth', type: 'enum', default: 'standard', options: ['fast', 'standard', 'deep'] },
    ],
    steps: [
        {
            id: 'dependencyScan',
            kind: 'agent',
            prompt: 'Scan dependencies for known vulnerabilities.',
            budgets: { maxUsd: 0.4, maxTokens: 20_000, timeoutSeconds: 900 },
            outputs: [{ key: 'vulnerabilities', type: 'number' }],
        },
        {
            id: 'codeScan',
            kind: 'agent',
            prompt: 'Scan the code for common vulnerability classes.',
            budgets: { maxUsd: 0.6, maxTokens: 40_000, timeoutSeconds: 1_200 },
            outputs: [{ key: 'findings', type: 'array' }],
        },
        {
            id: 'merge',
            kind: 'join',
            dependsOn: ['dependencyScan', 'codeScan'],
            join: { policy: 'all' },
        },
        {
            id: 'triage',
            kind: 'agent',
            dependsOn: ['merge'],
            when: "inputs.depth != 'fast'",
            prompt: 'Triage the findings by exploitability.',
            budgets: { maxUsd: 0.5, maxTokens: 30_000, timeoutSeconds: 600 },
            outputs: [{ key: 'ranked', type: 'array' }],
        },
        {
            id: 'report',
            kind: 'agent',
            dependsOn: ['merge'],
            prompt: 'Write the audit report.',
            budgets: { maxUsd: 0.2, maxTokens: 20_000, timeoutSeconds: 300 },
            outputs: [{ key: 'text', type: 'string' }],
        },
        {
            id: 'verify',
            kind: 'check',
            dependsOn: ['report'],
            budgets: { maxUsd: 0.05, maxTokens: 0, timeoutSeconds: 120 },
        },
        {
            id: 'signoff',
            kind: 'approval',
            dependsOn: ['verify'],
            when: "inputs.depth == 'deep'",
            approvals: [{ role: 'security-lead', quorum: 1 }],
        },
    ],
    artifacts: [{ key: 'report', type: 'string', from: { step: 'report', output: 'text' } }],
    sla: { durationSeconds: 3_600 },
    publishGate: { checks: ['verify'] },
    metadata: { template: 'security-audit' },
});

export const WORKFLOW_TEMPLATES: Record<WorkflowTemplateId, WorkflowSpec> = {
    review: reviewTemplate,
    investigate: investigateTemplate,
    test: testTemplate,
    migrate: migrateTemplate,
    release: releaseTemplate,
    'security-audit': securityAuditTemplate,
};

export function isWorkflowTemplateId(value: string): value is WorkflowTemplateId {
    return (WORKFLOW_TEMPLATE_IDS as readonly string[]).includes(value);
}

export type TemplateInstance = {
    spec: WorkflowSpec;
    values: Record<string, unknown>;
    missing: string[];
    issues: WorkflowIssue[];
};

/** Copies a built-in template and applies input defaults; reports missing/invalid values instead of throwing. */
export function instantiateTemplate(
    id: WorkflowTemplateId,
    values: Record<string, unknown> = {},
): TemplateInstance {
    const spec = JSON.parse(JSON.stringify(WORKFLOW_TEMPLATES[id])) as WorkflowSpec;
    const resolved: Record<string, unknown> = {};
    const missing: string[] = [];

    for (const input of spec.inputs) {
        const supplied = values[input.key];
        if (supplied !== undefined && supplied !== null) {
            resolved[input.key] = supplied;
        } else if (input.default !== null && input.default !== undefined) {
            resolved[input.key] = input.default;
        } else if (input.required) {
            missing.push(input.key);
        }
    }

    const extra = Object.fromEntries(Object.entries(values).filter(([key]) => !spec.inputs.some((input) => input.key === key)));
    return { spec, values: resolved, missing, issues: validateWorkflowInputs(spec, { ...extra, ...resolved }).issues };
}

/* ------------------------------------------------------------------ */
/* Simulator                                                           */
/* ------------------------------------------------------------------ */

export type StepStatus = 'run' | 'skipped' | 'failed' | 'awaiting-approval';

export type SimulationOptions = {
    /** Known outputs, e.g. from a previous run or a fixture. Missing values read as undefined. */
    outputs?: Record<string, Record<string, unknown>>;
    /** Approval step ids whose approval is already granted. */
    approved?: string[];
    /** Automatic check results by step id. An absent check is treated as passing. */
    checks?: Record<string, boolean>;
    /** Step ids forced to fail, to see what is skipped. */
    fail?: string[];
};

export type WorkflowSimulation = {
    statuses: Record<string, StepStatus>;
    /** Steps that run, fail or wait for approval, in topological order. */
    path: string[];
    skipped: string[];
    failed: string[];
    approvals: string[];
    costUsd: number;
    tokens: number;
    durationSeconds: number;
    criticalPath: string[];
};

/** Runs the definition against inputs in memory: no tools, no side effects. */
export function simulateWorkflow(
    spec: WorkflowSpec,
    inputs: Record<string, unknown> = {},
    options: SimulationOptions = {},
): WorkflowSimulation {
    const byId = new Map(spec.steps.map((step) => [step.id, step]));
    const order = topologicalOrder(spec);
    const statuses: Record<string, StepStatus> = {};
    const forcedFailures = new Set(options.fail ?? []);
    const approved = new Set(options.approved ?? []);
    const checkResults = options.checks ?? {};
    const stepOutputs = options.outputs ?? {};

    const context = (): ConditionContext => ({
        inputs,
        steps: Object.fromEntries(order.map((id) => [id, { outputs: stepOutputs[id] ?? {} }])),
    });

    for (const id of order) {
        const step = byId.get(id)!;
        const dependencies = step.dependsOn;
        const failedDependency = dependencies.some((dependency) => statuses[dependency] === 'failed');
        if (failedDependency) {
            statuses[id] = 'skipped';
            continue;
        }

        const skippedDependencies = dependencies.filter((dependency) => statuses[dependency] === 'skipped').length;
        if (skippedDependencies > 0) {
            if (!step.join) {
                statuses[id] = 'skipped';
                continue;
            }
            const completed = dependencies.length - skippedDependencies;
            if (!resolveJoin(step.join, completed, dependencies.length).satisfied) {
                statuses[id] = 'skipped';
                continue;
            }
        }

        if (step.when) {
            let selected = false;
            try {
                selected = evaluateCondition(step.when, context());
            } catch {
                selected = false;
            }
            if (!selected) {
                statuses[id] = 'skipped';
                continue;
            }
        }

        if (step.kind === 'approval' && !approved.has(id)) {
            statuses[id] = 'awaiting-approval';
            continue;
        }
        if (forcedFailures.has(id)) {
            statuses[id] = 'failed';
            continue;
        }
        if (step.kind === 'check' && checkResults[id] === false) {
            statuses[id] = 'failed';
            continue;
        }
        statuses[id] = 'run';
    }

    const included = new Set(
        order.filter((id) => statuses[id] === 'run' || statuses[id] === 'failed'),
    );
    const finish = new Map<string, number>();
    const previous = new Map<string, string | null>();
    for (const id of order) {
        if (!included.has(id)) continue;
        const step = byId.get(id)!;
        let best = 0;
        let bestDependency: string | null = null;
        for (const dependency of step.dependsOn) {
            if (!included.has(dependency)) continue;
            const candidate = finish.get(dependency) ?? 0;
            if (candidate > best) {
                best = candidate;
                bestDependency = dependency;
            }
        }
        finish.set(id, best + step.budgets.timeoutSeconds);
        previous.set(id, bestDependency);
    }
    let end: string | null = null;
    for (const id of order) {
        if (!included.has(id)) continue;
        if (end === null || (finish.get(id) ?? 0) > (finish.get(end) ?? 0)) end = id;
    }
    const criticalPath: string[] = [];
    for (let current = end; current !== null; current = previous.get(current) ?? null) {
        criticalPath.unshift(current);
    }

    let costUsd = 0;
    let tokens = 0;
    for (const id of order) {
        if (!included.has(id)) continue;
        const step = byId.get(id)!;
        costUsd += step.budgets.maxUsd;
        tokens += step.budgets.maxTokens;
    }

    return {
        statuses,
        path: order.filter((id) => statuses[id] !== 'skipped'),
        skipped: order.filter((id) => statuses[id] === 'skipped'),
        failed: order.filter((id) => statuses[id] === 'failed'),
        approvals: order.filter((id) => statuses[id] === 'awaiting-approval'),
        costUsd,
        tokens,
        durationSeconds: end === null ? 0 : (finish.get(end) ?? 0),
        criticalPath,
    };
}

/* ------------------------------------------------------------------ */
/* Inputs                                                              */
/* ------------------------------------------------------------------ */

export type InputValidation = { valid: boolean; issues: WorkflowIssue[] };

function matchesInputType(input: WorkflowInput, value: unknown): boolean {
    switch (input.type) {
        case 'string':
            return typeof value === 'string';
        case 'number':
            return typeof value === 'number' && Number.isFinite(value);
        case 'boolean':
            return typeof value === 'boolean';
        case 'enum':
            return typeof value === 'string' && (input.options.length === 0 || input.options.includes(value));
        case 'array':
            return Array.isArray(value);
        case 'object':
            return typeof value === 'object' && value !== null && !Array.isArray(value);
    }
}

/** Checks required inputs, primitive types, enum membership and unknown keys. */
export function validateWorkflowInputs(spec: WorkflowSpec, values: Record<string, unknown>): InputValidation {
    const issues: WorkflowIssue[] = [];
    const declared = new Set(spec.inputs.map((input) => input.key));

    for (const input of spec.inputs) {
        const value = values[input.key];
        if (value === undefined || value === null) {
            if (input.required) {
                issues.push(issue('missing-input', `Input "${input.key}" is required`));
            }
            continue;
        }
        if (!matchesInputType(input, value)) {
            issues.push(issue('invalid-input', `Input "${input.key}" is not a valid ${input.type}`));
        }
    }
    for (const key of Object.keys(values)) {
        if (!declared.has(key)) {
            issues.push(issue('unknown-input', `Input "${key}" is not declared`, null, 'warning'));
        }
    }

    return { valid: issues.every((item) => item.severity !== 'error'), issues };
}

/* ------------------------------------------------------------------ */
/* Artifacts                                                           */
/* ------------------------------------------------------------------ */

export type ArtifactValues = Record<string, Record<string, unknown>>;
export type ArtifactValidation = { valid: boolean; errors: WorkflowIssue[] };

function matchesValueType(type: WorkflowValueType, value: unknown): boolean {
    switch (type) {
        case 'string':
            return typeof value === 'string';
        case 'number':
            return typeof value === 'number' && Number.isFinite(value);
        case 'boolean':
            return typeof value === 'boolean';
        case 'object':
            return typeof value === 'object' && value !== null && !Array.isArray(value);
        case 'array':
            return Array.isArray(value);
        case 'any':
            return true;
    }
}

/** Checks every declared step output and the workflow artifacts that pull from them. */
export function validateArtifacts(spec: WorkflowSpec, values: ArtifactValues): ArtifactValidation {
    const errors: WorkflowIssue[] = [];
    const byId = new Map(spec.steps.map((step) => [step.id, step]));

    for (const step of spec.steps) {
        const produced = values[step.id] ?? {};
        for (const output of step.outputs) {
            const value = produced[output.key];
            const present = value !== undefined && value !== null;
            if (!present) {
                if (output.required) {
                    errors.push(issue('missing-output', `Step "${step.id}" did not produce "${output.key}"`, step.id));
                }
                continue;
            }
            if (!matchesValueType(output.type, value)) {
                errors.push(issue('invalid-output-type', `Output "${step.id}.${output.key}" is not a ${output.type}`, step.id));
            }
        }
    }

    for (const artifact of spec.artifacts) {
        const target = byId.get(artifact.from.step);
        const output = target?.outputs.find((item) => item.key === artifact.from.output);
        if (!target || !output) {
            errors.push(issue('unknown-artifact-source', `Artifact "${artifact.key}" has no declared source`));
            continue;
        }
        const value = values[artifact.from.step]?.[artifact.from.output];
        if (value === undefined || value === null) {
            if (artifact.required) {
                errors.push(
                    issue('missing-artifact', `Artifact "${artifact.key}" was not produced by "${artifact.from.step}"`, target.id),
                );
            }
            continue;
        }
        if (!matchesValueType(artifact.type, value)) {
            errors.push(issue('artifact-type-mismatch', `Artifact "${artifact.key}" is not a ${artifact.type}`, target.id));
        }
    }

    return { valid: errors.length === 0, errors };
}

/* ------------------------------------------------------------------ */
/* Failure compensation                                                */
/* ------------------------------------------------------------------ */

export type CompensationPlan = { failure: WorkflowFailureKind; steps: string[]; matched: boolean };

/** The compensation steps that apply to a failure kind, in workflow order. */
export function compensationPlan(spec: WorkflowSpec, failure: WorkflowFailureKind): CompensationPlan {
    const wanted = new Set<string>();
    for (const rule of spec.onFailure.compensations) {
        if (rule.on.includes(failure)) {
            for (const id of rule.steps) wanted.add(id);
        }
    }
    const steps = topologicalOrder(spec).filter((id) => wanted.has(id));
    return { failure, steps, matched: steps.length > 0 };
}

/* ------------------------------------------------------------------ */
/* SLA                                                                 */
/* ------------------------------------------------------------------ */

export type SlaState = 'ok' | 'warning' | 'overdue' | 'escalated';

export type SlaStatus = {
    deadline: string;
    remainingSeconds: number;
    usedPercent: number;
    state: SlaState;
    overdue: boolean;
};

function toMillis(value: Date | string | number): number {
    const millis = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(value);
    if (Number.isNaN(millis)) throw new WorkflowSlaError(`Cannot read date "${String(value)}"`);
    return millis;
}

/** Deadline, remaining time and escalation for a workflow that started at `startedAt`. */
export function slaStatus(
    spec: WorkflowSpec,
    startedAt: Date | string | number,
    now: Date | string | number = Date.now(),
): SlaStatus | null {
    if (!spec.sla) return null;
    const start = toMillis(startedAt);
    const current = toMillis(now);
    const deadline = start + spec.sla.durationSeconds * 1_000;
    const usedPercent = ((current - start) / (spec.sla.durationSeconds * 1_000)) * 100;
    const escalatedAt = deadline + spec.sla.escalateAfterSeconds * 1_000;

    let state: SlaState;
    if (spec.sla.escalateAfterSeconds > 0 && current >= escalatedAt) state = 'escalated';
    else if (current >= deadline) state = 'overdue';
    else if (usedPercent >= spec.sla.warnAtPercent) state = 'warning';
    else state = 'ok';

    return {
        deadline: new Date(deadline).toISOString(),
        remainingSeconds: Math.round((deadline - current) / 1_000),
        usedPercent,
        state,
        overdue: current >= deadline,
    };
}

/* ------------------------------------------------------------------ */
/* Migration                                                           */
/* ------------------------------------------------------------------ */

export type StepRename = { from: string; to: string };

export type MigrationReport = {
    fromVersion: number;
    toVersion: number;
    compatible: boolean;
    breaking: WorkflowIssue[];
    warnings: WorkflowIssue[];
    renamedSteps: StepRename[];
    addedInputs: string[];
    removedInputs: string[];
    addedSteps: string[];
    removedSteps: string[];
    addedOutputs: string[];
    removedOutputs: string[];
    approvalsAdded: string[];
};

export function compareVersions(left: number, right: number): -1 | 0 | 1 {
    return left === right ? 0 : left < right ? -1 : 1;
}

function looksRenamed(before: WorkflowStep, after: WorkflowStep): boolean {
    if (before.kind !== after.kind) return false;
    if (
        before.name &&
        after.name &&
        before.name.trim().toLowerCase() === after.name.trim().toLowerCase()
    ) {
        return true;
    }
    if (before.prompt && after.prompt && before.prompt === after.prompt) return true;
    if (before.outputs.length > 0 && after.outputs.length > 0) {
        const left = before.outputs.map((output) => output.key).sort().join(',');
        const right = after.outputs.map((output) => output.key).sort().join(',');
        return left === right;
    }
    return false;
}

/** Compatibility between two versions: required inputs, removed outputs, renamed steps, new approvals. */
export function compareWorkflowVersions(from: WorkflowSpec, to: WorkflowSpec): MigrationReport {
    const breaking: WorkflowIssue[] = [];
    const warnings: WorkflowIssue[] = [];
    const fromSteps = new Map(from.steps.map((step) => [step.id, step]));
    const toSteps = new Map(to.steps.map((step) => [step.id, step]));
    const fromInputs = new Map(from.inputs.map((input) => [input.key, input]));
    const toInputs = new Map(to.inputs.map((input) => [input.key, input]));

    const addedInputs = to.inputs.filter((input) => !fromInputs.has(input.key)).map((input) => input.key);
    const removedInputs = from.inputs.filter((input) => !toInputs.has(input.key)).map((input) => input.key);
    for (const key of addedInputs) {
        const input = toInputs.get(key)!;
        if (input.required && input.default === null) {
            breaking.push(issue('required-input-added', `Input "${key}" is now required`));
        }
    }
    for (const key of removedInputs) {
        const input = fromInputs.get(key)!;
        warnings.push(issue('input-removed', `Input "${key}" was removed`, null, 'warning'));
        if (input.required) {
            warnings.push(issue('required-input-removed', `Required input "${key}" was removed`, null, 'warning'));
        }
    }
    for (const [key, before] of fromInputs) {
        const after = toInputs.get(key);
        if (!after) continue;
        if (before.type !== after.type) {
            breaking.push(issue('input-type-changed', `Input "${key}" changed from ${before.type} to ${after.type}`));
        } else if (!before.required && after.required) {
            breaking.push(issue('input-now-required', `Input "${key}" became required`));
        }
    }

    const addedOutputs: string[] = [];
    const removedOutputs: string[] = [];
    for (const step of to.steps) {
        const before = fromSteps.get(step.id);
        if (!before) continue;
        const beforeKeys = new Set(before.outputs.map((output) => output.key));
        const afterKeys = new Set(step.outputs.map((output) => output.key));
        for (const output of step.outputs) {
            if (!beforeKeys.has(output.key)) addedOutputs.push(`${step.id}.${output.key}`);
        }
        for (const output of before.outputs) {
            if (afterKeys.has(output.key)) continue;
            removedOutputs.push(`${step.id}.${output.key}`);
            if (output.required) {
                breaking.push(issue('removed-output', `Output "${step.id}.${output.key}" was removed`, step.id));
            } else {
                warnings.push(issue('optional-output-removed', `Optional output "${step.id}.${output.key}" was removed`, step.id, 'warning'));
            }
        }
        const afterOutput = new Map(step.outputs.map((output) => [output.key, output]));
        for (const output of before.outputs) {
            const next = afterOutput.get(output.key);
            if (next && next.type !== output.type) {
                warnings.push(
                    issue(
                        'output-type-changed',
                        `Output "${step.id}.${output.key}" changed from ${output.type} to ${next.type}`,
                        step.id,
                        'warning',
                    ),
                );
            }
        }
    }

    const removedCandidates = from.steps.filter((step) => !toSteps.has(step.id));
    const addedCandidates = to.steps.filter((step) => !fromSteps.has(step.id));
    const renamedSteps: StepRename[] = [];
    const renamedInto = new Set<string>();
    const removedSteps: string[] = [];
    for (const before of removedCandidates) {
        const match = addedCandidates.find((after) => !renamedInto.has(after.id) && looksRenamed(before, after));
        if (match) {
            renamedInto.add(match.id);
            renamedSteps.push({ from: before.id, to: match.id });
            warnings.push(
                issue('step-renamed', `Step "${before.id}" is now "${match.id}"`, before.id, 'warning'),
            );
        } else {
            removedSteps.push(before.id);
            for (const output of before.outputs) removedOutputs.push(`${before.id}.${output.key}`);
            if (before.outputs.length > 0) {
                breaking.push(issue('removed-step', `Step "${before.id}" and its outputs were removed`, before.id));
            } else {
                warnings.push(issue('step-removed', `Step "${before.id}" was removed`, before.id, 'warning'));
            }
        }
    }
    const addedSteps = addedCandidates.filter((step) => !renamedInto.has(step.id)).map((step) => step.id);

    const approvalsAdded: string[] = [];
    for (const step of to.steps) {
        if (step.kind !== 'approval') continue;
        const before = fromSteps.get(step.id);
        if (!before) {
            approvalsAdded.push(step.id);
            breaking.push(issue('required-approval-added', `Approval step "${step.id}" is new`, step.id));
            continue;
        }
        const signature = (candidate: WorkflowStep) =>
            candidate.approvals
                .map((approval) => `${approval.role}:${approval.quorum}`)
                .sort()
                .join('|');
        if (signature(before) !== signature(step)) {
            approvalsAdded.push(step.id);
            breaking.push(issue('approval-changed', `Approval requirements for "${step.id}" changed`, step.id));
        }
    }
    if (!from.publishGate.requiresApproval && to.publishGate.requiresApproval) {
        approvalsAdded.push('publishGate');
        breaking.push(issue('required-approval-added', 'Publishing now requires approval'));
    }

    if (from.trigger.kind !== to.trigger.kind) {
        warnings.push(
            issue('trigger-changed', `Trigger changed from ${from.trigger.kind} to ${to.trigger.kind}`, null, 'warning'),
        );
    }
    if (compareVersions(from.version, to.version) >= 0) {
        warnings.push(issue('version-not-increased', `Version did not increase (${from.version} -> ${to.version})`, null, 'warning'));
    }

    return {
        fromVersion: from.version,
        toVersion: to.version,
        compatible: breaking.length === 0,
        breaking,
        warnings,
        renamedSteps,
        addedInputs,
        removedInputs,
        addedSteps,
        removedSteps,
        addedOutputs,
        removedOutputs,
        approvalsAdded,
    };
}
