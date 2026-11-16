// A persisted, editable plan graph: the agent writes steps with ids, dependencies and a status; the platform stores the
// latest graph (as a living `agent.present` card on the job) and the dashboard can reorder or disable steps through a
// steering note. Pure helpers; the loop owns the tool dispatch and the emission.
export const PLAN_STATUSES = ['pending', 'in_progress', 'completed', 'skipped'];
export const MAX_PLAN_STEPS = 40;
const MAX_TITLE = 200;
const MAX_ID = 40;
const CARD_BODY_LIMIT = 5_800;

const text = (value, max = MAX_TITLE) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const idOf = (value) => text(value, MAX_ID).replace(/[^A-Za-z0-9_.-]/g, '');

function normalizeStatus(value) {
    return PLAN_STATUSES.includes(value) ? value : 'pending';
}

/**
 * The arguments of plan_write (or a stored plan), normalized: steps in the order received, stable ids, dependencies that
 * point at known steps. `{error}` when there is nothing usable; a bad dependency is dropped rather than refusing the plan.
 */
export function normalizePlanGraph(value, { maxSteps = MAX_PLAN_STEPS } = {}) {
    const input = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    const raw = Array.isArray(input.steps) ? input.steps : Array.isArray(value) ? value : [];
    if (!raw.length) return { error: 'give at least one step (id, title and optionally dependsOn/status)' };
    const steps = [];
    const seen = new Set();
    for (const [index, entry] of raw.slice(0, maxSteps).entries()) {
        const record = typeof entry === 'string' ? { title: entry } : entry && typeof entry === 'object' ? entry : null;
        if (!record) continue;
        const title = text(record.title ?? record.content ?? record.text ?? record.step);
        if (!title) continue;
        let id = idOf(record.id) || `s${index + 1}`;
        while (seen.has(id)) id = `${id}_${index + 1}`;
        seen.add(id);
        const dependencies = Array.isArray(record.dependsOn ?? record.depends_on ?? record.deps ?? record.after) ? record.dependsOn ?? record.depends_on ?? record.deps ?? record.after : [];
        steps.push({
            id,
            title,
            status: normalizeStatus(record.status),
            enabled: record.enabled !== false,
            dependsOn: [...new Set(dependencies.map(idOf).filter(Boolean))],
        });
    }
    if (!steps.length) return { error: 'every step needs a non-empty title' };
    const ids = new Set(steps.map((step) => step.id));
    for (const step of steps) step.dependsOn = step.dependsOn.filter((id) => id !== step.id && ids.has(id));
    return { plan: { steps, ...(text(input.goal, 500) ? { goal: text(input.goal, 500) } : {}), ...(text(input.note, 500) ? { note: text(input.note, 500) } : {}) } };
}

/** Dependencies first, stable within the received order; a cycle is left in the received order at the end (never hidden). */
export function orderPlanSteps(steps = []) {
    const byId = new Map(steps.map((step) => [step.id, step]));
    const ordered = [];
    const placed = new Set();
    const visit = (step, trail) => {
        if (placed.has(step.id)) return;
        if (trail.has(step.id)) return;
        trail.add(step.id);
        for (const dependency of step.dependsOn ?? []) {
            const parent = byId.get(dependency);
            if (parent) visit(parent, trail);
        }
        trail.delete(step.id);
        placed.add(step.id);
        ordered.push(step);
    };
    for (const step of steps) visit(step, new Set());
    return ordered;
}

/** Progress over the enabled steps: done, total, the active step and steps whose dependencies are unfinished. */
export function planProgress(steps = []) {
    const enabled = steps.filter((step) => step.enabled !== false);
    const done = enabled.filter((step) => step.status === 'completed').length;
    const completed = new Set(enabled.filter((step) => step.status === 'completed').map((step) => step.id));
    const blocked = enabled.filter((step) => step.status === 'pending' && (step.dependsOn ?? []).some((id) => !completed.has(id))).map((step) => step.id);
    return {
        done,
        total: enabled.length,
        active: enabled.find((step) => step.status === 'in_progress') ?? null,
        next: enabled.find((step) => step.status === 'pending' && !blocked.includes(step.id)) ?? null,
        blocked,
        disabled: steps.length - enabled.length,
    };
}

/** The graph as short markdown (the card body), with dependencies and disabled steps visible. */
export function renderPlanGraph(plan) {
    const progress = planProgress(plan?.steps ?? []);
    const lines = [
        `${progress.done} of ${progress.total} enabled step${progress.total === 1 ? '' : 's'} done.`,
        ...(plan?.goal ? ['', `Goal: ${plan.goal}`] : []),
        ...(plan?.note ? [`Note: ${plan.note}`] : []),
        '',
        ...orderPlanSteps(plan?.steps ?? []).map((step, index) => {
            const marker = step.status === 'completed' ? 'x' : step.status === 'in_progress' ? '>' : ' ';
            const deps = step.dependsOn?.length ? ` (after ${step.dependsOn.join(', ')})` : '';
            return `${index + 1}. [${marker}] ${step.id}: ${step.title}${deps}${step.enabled === false ? ' — disabled' : ''}`;
        }),
    ];
    return lines.join('\n');
}

export const PLAN_FENCE = 'agent-plan';

/** The living card: a stable key replaces the previous plan, the checklist is readable, the body carries the full graph. */
export function planCard(plan) {
    const progress = planProgress(plan.steps);
    const ordered = orderPlanSteps(plan.steps);
    const graph = (steps) => JSON.stringify({ goal: plan.goal, note: plan.note, steps: steps.map(({ id, title, status, enabled, dependsOn }) => ({ id, title: title.slice(0, 120), status, enabled, dependsOn })) });
    const fence = (steps) => ['```' + PLAN_FENCE, graph(steps), '```'].join('\n');
    let body = `${renderPlanGraph(plan)}\n\n${fence(ordered)}`;
    // A very large graph must still end with its closing fence (the platform caps the card body): keep the fence whole.
    if (body.length > CARD_BODY_LIMIT) body = fence(ordered);
    for (let count = ordered.length; body.length > CARD_BODY_LIMIT && count > 1; count -= 1) body = fence(ordered.slice(0, count));
    return {
        key: 'plan-graph',
        title: 'Plan graph',
        tone: progress.done === progress.total && progress.total > 0 ? 'success' : 'info',
        body: body.length > CARD_BODY_LIMIT ? body.slice(0, CARD_BODY_LIMIT) : body,
        progress: { done: progress.done, total: progress.total },
        checklist: ordered.slice(0, 40).map((step) => ({ text: `${step.id}: ${step.title}${step.dependsOn?.length ? ` (after ${step.dependsOn.join(', ')})` : ''}${step.enabled === false ? ' — disabled' : ''}`, done: step.status === 'completed', ...(step.status === 'in_progress' ? { active: true } : {}) })),
    };
}

/** The note the model reads back after plan_write: progress, the next unblocked step, and how to change the graph. */
export function planAck(plan) {
    const progress = planProgress(plan.steps);
    return [
        `Plan saved: ${progress.done} of ${progress.total} enabled steps done.`,
        progress.next ? `Next unblocked step: ${progress.next.id} — ${progress.next.title}.` : 'No pending step is unblocked; revise the graph or finish.',
        'Keep it current with plan_write (send the whole graph again). A person may reorder or disable steps through a steering note.',
    ].join(' ');
}

export const PLAN_WRITE = {
    type: 'function',
    function: {
        name: 'plan_write',
        description:
            'Write or update the structured plan graph for a task with several steps. Send the WHOLE graph every time (it replaces the previous one). ' +
            'Each step has an id, a title, an optional status (pending, in_progress, completed, skipped), optional dependsOn (ids of steps that must finish first) and enabled=false for a step you are deliberately not doing. ' +
            'The platform stores the latest graph on the job and the dashboard shows it; a reviewer can reorder or disable steps. Skip it for a one-step task.',
        parameters: {
            type: 'object',
            properties: {
                goal: { type: 'string', description: 'One sentence: what the plan achieves.' },
                note: { type: 'string', description: 'Optional short note about the plan.' },
                steps: {
                    type: 'array',
                    maxItems: MAX_PLAN_STEPS,
                    items: {
                        type: 'object',
                        properties: {
                            id: { type: 'string', description: 'Short stable id (letters, digits, underscore, dot, dash).' },
                            title: { type: 'string' },
                            status: { type: 'string', enum: PLAN_STATUSES },
                            dependsOn: { type: 'array', items: { type: 'string' }, description: 'Ids of steps that must finish before this one.' },
                            enabled: { type: 'boolean', description: 'Default true; false means deliberately not done.' },
                        },
                        required: ['title'],
                    },
                },
            },
            required: ['steps'],
            additionalProperties: false,
        },
    },
};

/** The plan drawn from a stored present card (used by the dashboard and by tests); null when the card is not a plan. */
export function planFromCard(card) {
    if (!card || card.key !== 'plan-graph' || typeof card.body !== 'string') return null;
    const match = new RegExp('```' + PLAN_FENCE + '\\s*\\n([\\s\\S]*?)```').exec(card.body);
    if (!match) return null;
    try {
        const normalized = normalizePlanGraph(JSON.parse(match[1]));
        return normalized.plan ?? null;
    } catch {
        return null;
    }
}
