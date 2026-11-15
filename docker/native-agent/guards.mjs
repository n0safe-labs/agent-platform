// Stuck-loop and step-budget awareness. The loop asks these helpers what (if anything) to tell the model; every note is a
// single line that the loop adds as a platform note before the next model call and reports as an event.

const WINDOW = 8;
const REPEAT_LIMIT = 3;

const stable = (value) => {
    if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
    if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
    return JSON.stringify(value);
};

/** name + arguments, key order and whitespace ignored. */
export function callSignature(name, rawArguments) {
    let args = rawArguments;
    try {
        if (typeof rawArguments === 'string') args = rawArguments.trim() ? JSON.parse(rawArguments) : {};
    } catch { /* keep the raw text */ }
    return `${name}:${stable(args ?? {})}`;
}

const errorKey = (output) => String(output ?? '').replace(/\d+/g, '#').replace(/\s+/g, ' ').trim().slice(0, 200);

/**
 * Remembers the last calls. `record` returns a nudge (one line) when the same call was made 3 times among the last 8
 * calls, or the same error came back 3 times in a row; null otherwise. After a nudge the evidence is forgotten, so the
 * model gets one chance to change before it is told again. `reset` forgets the repeats after the work changed (a file edit
 * makes re-running the same command legitimate).
 */
export class StuckDetector {
    constructor() {
        this.calls = [];
        this.errors = [];
    }

    reset() {
        this.calls = [];
        this.errors = [];
    }

    record(name, rawArguments, ok, output) {
        const signature = callSignature(name, rawArguments);
        this.calls.push(signature);
        if (this.calls.length > WINDOW) this.calls.shift();
        if (ok) this.errors = [];
        else {
            this.errors.push(errorKey(output));
            if (this.errors.length > REPEAT_LIMIT) this.errors.shift();
        }
        if (this.calls.filter((entry) => entry === signature).length >= REPEAT_LIMIT) {
            this.reset();
            return { kind: 'repeated_call', text: `You have made the same ${name} call ${REPEAT_LIMIT} times with the same arguments; it will not give a different result. Change your approach: use a different tool, different arguments, or step back and re-read the task.` };
        }
        if (this.errors.length === REPEAT_LIMIT && this.errors.every((entry) => entry === this.errors[0])) {
            this.reset();
            return { kind: 'repeated_error', text: `The same error came back ${REPEAT_LIMIT} times in a row (${errorKey(output).slice(0, 120)}); stop repeating it and try a different approach, or say plainly what blocks you.` };
        }
        return null;
    }
}

/**
 * What to tell the model about its step budget at the start of `step` (1-based) of `maxSteps`, or null.
 *   - every 10 steps: how many remain; at 80% of the budget: wrap up; the last two steps: force a final answer
 *     (the very last also gets no tools, which the loop does by itself).
 */
export function budgetNote(step, maxSteps) {
    if (maxSteps < 4) return null;
    const remaining = maxSteps - step + 1;
    if (step === maxSteps - 1) return { kind: 'final_steps', text: `Only ${remaining} steps are left, counting this one. Stop exploring now and write your final answer: what changed, how you verified it, what is not done. Call a tool only if one last command is essential.` };
    if (step >= maxSteps) return null;
    const eighty = Math.ceil(maxSteps * 0.8);
    if (step === eighty && eighty < maxSteps - 1) return { kind: 'budget_wrap_up', text: `You have used ${step - 1} of ${maxSteps} steps (${remaining} remain). Start wrapping up: finish what is essential, verify it, and prepare a final summary of what changed, how it was verified and what is left.` };
    if (step > 1 && step % 10 === 0 && step < eighty) return { kind: 'budget_remaining', text: `Step ${step} of ${maxSteps}: ${remaining} steps remain. Keep going, but plan to wrap up with a summary before they run out.` };
    return null;
}
