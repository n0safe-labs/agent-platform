/**
 * Conditional phases: a tiny, safe boolean language over checks, outputs, context and variables.
 * No `eval`, no functions, no property access on arbitrary objects: a tokenizer and a recursive-descent parser that
 * only ever reads the four declared namespaces.
 *
 * Grammar:
 *   expr    := or
 *   or      := and ('or' and)*
 *   and     := unary ('and' unary)*
 *   unary   := 'not' unary | '(' expr ')' | comparison
 *   comparison := operand ('==' | '!=' | '<' | '<=' | '>' | '>=') operand
 *              | operand 'contains' operand
 *              | operand 'exists'
 *              | operand
 *   operand := string | number | 'true' | 'false' | path
 *   path    := ('context' | 'checks' | 'outputs' | 'variables') ('.' identifier)+
 */

export interface HarnessConditionScope {
    context?: Record<string, unknown>;
    checks?: Record<string, unknown>;
    outputs?: Record<string, unknown>;
    variables?: Record<string, unknown>;
}

export interface HarnessConditionOutcome {
    ok: boolean;
    /** False when the expression is invalid; callers should then run the phase rather than skip it silently. */
    value: boolean;
    error: string | null;
}

type Token =
    | { kind: 'word'; value: string }
    | { kind: 'string'; value: string }
    | { kind: 'number'; value: number }
    | { kind: 'op'; value: string }
    | { kind: 'end' };

const NAMESPACES = new Set(['context', 'checks', 'outputs', 'variables']);

class ConditionError extends Error {}

function tokenize(expression: string): Token[] {
    const tokens: Token[] = [];
    let index = 0;
    while (index < expression.length) {
        const rest = expression.slice(index);
        const char = expression[index]!;
        if (/\s/.test(char)) {
            index += 1;
            continue;
        }
        if (char === '(' || char === ')') {
            tokens.push({ kind: 'op', value: char });
            index += 1;
            continue;
        }
        const operator = ['==', '!=', '<=', '>=', '<', '>'].find((candidate) => rest.startsWith(candidate));
        if (operator) {
            tokens.push({ kind: 'op', value: operator });
            index += operator.length;
            continue;
        }
        if (char === '"' || char === "'") {
            let value = '';
            index += 1;
            let closed = false;
            while (index < expression.length) {
                const next = expression[index]!;
                if (next === '\\' && index + 1 < expression.length) {
                    value += expression[index + 1];
                    index += 2;
                    continue;
                }
                if (next === char) {
                    index += 1;
                    closed = true;
                    break;
                }
                value += next;
                index += 1;
            }
            if (!closed) throw new ConditionError('unterminated string literal');
            tokens.push({ kind: 'string', value });
            continue;
        }
        const number = /^\d+(\.\d+)?/.exec(rest);
        if (number) {
            tokens.push({ kind: 'number', value: Number(number[0]) });
            index += number[0].length;
            continue;
        }
        const word = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*/.exec(rest);
        if (word) {
            tokens.push({ kind: 'word', value: word[0] });
            index += word[0].length;
            continue;
        }
        throw new ConditionError(`unexpected character "${char}"`);
    }
    tokens.push({ kind: 'end' });
    return tokens;
}

class Parser {
    private position = 0;
    constructor(
        private readonly tokens: Token[],
        private readonly scope: HarnessConditionScope,
    ) {}

    parse(): unknown {
        const value = this.or();
        if (this.peek().kind !== 'end') throw new ConditionError(`unexpected "${this.describe(this.peek())}"`);
        return value;
    }

    private peek(): Token {
        return this.tokens[this.position]!;
    }

    private next(): Token {
        return this.tokens[this.position++]!;
    }

    private describe(token: Token): string {
        return token.kind === 'end' ? 'end of expression' : String(token.value);
    }

    private matchWord(word: string): boolean {
        const token = this.peek();
        if (token.kind === 'word' && token.value === word) {
            this.position += 1;
            return true;
        }
        return false;
    }

    private matchOp(op: string): boolean {
        const token = this.peek();
        if (token.kind === 'op' && token.value === op) {
            this.position += 1;
            return true;
        }
        return false;
    }

    private or(): unknown {
        let value = this.and();
        while (this.matchWord('or')) {
            const right = this.and();
            value = truthy(value) || truthy(right);
        }
        return value;
    }

    private and(): unknown {
        let value = this.unary();
        while (this.matchWord('and')) {
            const right = this.unary();
            value = truthy(value) && truthy(right);
        }
        return value;
    }

    private unary(): unknown {
        if (this.matchWord('not')) return !truthy(this.unary());
        if (this.matchOp('(')) {
            const value = this.or();
            if (!this.matchOp(')')) throw new ConditionError('missing ")"');
            return value;
        }
        return this.comparison();
    }

    private comparison(): unknown {
        const left = this.operand();
        const token = this.peek();
        if (token.kind === 'op' && ['==', '!=', '<', '<=', '>', '>='].includes(token.value)) {
            this.position += 1;
            const right = this.operand();
            if (token.value === '==' || token.value === '!=') {
                const equal = comparable(left) === comparable(right);
                return token.value === '==' ? equal : !equal;
            }
            if (typeof left !== 'number' || typeof right !== 'number') throw new ConditionError(`"${token.value}" compares numbers`);
            if (token.value === '<') return left < right;
            if (token.value === '<=') return left <= right;
            if (token.value === '>') return left > right;
            return left >= right;
        }
        if (this.matchWord('contains')) {
            const right = this.operand();
            if (typeof left === 'string') return left.includes(String(right));
            if (Array.isArray(left)) return left.includes(right) || left.includes(String(right));
            return false;
        }
        if (this.matchWord('exists')) return left !== undefined && left !== null && left !== '';
        return left;
    }

    private operand(): unknown {
        const token = this.next();
        if (token.kind === 'string') return token.value;
        if (token.kind === 'number') return token.value;
        if (token.kind === 'word') {
            if (token.value === 'true') return true;
            if (token.value === 'false') return false;
            return resolvePath(token.value, this.scope);
        }
        throw new ConditionError(`expected a value, got "${this.describe(token)}"`);
    }
}

function truthy(value: unknown): boolean {
    return Boolean(value);
}

function comparable(value: unknown): unknown {
    return value instanceof Date ? value.toISOString() : value;
}

function resolvePath(path: string, scope: HarnessConditionScope): unknown {
    const [root, ...rest] = path.split('.');
    if (!root || !NAMESPACES.has(root)) {
        throw new ConditionError(`"${path}" must start with context, checks, outputs or variables`);
    }
    if (rest.length === 0) throw new ConditionError(`"${path}" needs a field after "${root}"`);
    let current: unknown = scope[root as keyof HarnessConditionScope];
    for (const key of rest) {
        if (Array.isArray(current)) {
            const index = Number.parseInt(key, 10);
            current = Number.isFinite(index) ? current[index] : undefined;
            continue;
        }
        if (!current || typeof current !== 'object') return undefined;
        current = (current as Record<string, unknown>)[key];
    }
    return current;
}

/** Check an expression without evaluating it. Returns the error message, or null when it parses. */
export function validateHarnessCondition(expression: string): string | null {
    if (expression.trim() === '') return null;
    try {
        new Parser(tokenize(expression), {}).parse();
        return null;
    } catch (error) {
        return error instanceof ConditionError ? error.message : String(error);
    }
}

/** Evaluate a condition. An invalid expression is reported, never treated as `true`. */
export function evaluateHarnessCondition(expression: string, scope: HarnessConditionScope = {}): HarnessConditionOutcome {
    if (expression.trim() === '') return { ok: true, value: true, error: null };
    try {
        const value = new Parser(tokenize(expression), scope).parse();
        return { ok: true, value: truthy(value), error: null };
    } catch (error) {
        return { ok: false, value: false, error: error instanceof ConditionError ? error.message : String(error) };
    }
}

/** The context a simulation exposes to `when`: the synthetic event plus any checks, outputs or variables. */
export function conditionScopeForEvent(
    event: { kind: string; labels?: readonly string[]; files?: readonly string[]; risk?: string },
    extra: HarnessConditionScope = {},
): HarnessConditionScope {
    return {
        context: { eventKind: event.kind, labels: [...(event.labels ?? [])], files: [...(event.files ?? [])], risk: event.risk ?? 'low' },
        checks: {},
        outputs: {},
        variables: {},
        ...extra,
    };
}
