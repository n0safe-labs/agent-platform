import { WebhookFormatError } from '@agent-platform/plugin-sdk';

const MAX_PAYLOAD = 256 * 1024;
const MAX_FIELD = 16_000;

/** `a.b.0.c` -> the value, or undefined. Never evaluates anything. */
export function valueAt(payload: unknown, path: string): unknown {
    let value: unknown = payload;
    for (const key of path.split('.').filter(Boolean)) {
        if (value === null || typeof value !== 'object') return undefined;
        value = (value as Record<string, unknown>)[key];
    }
    return value;
}

/**
 * Renders a template: `{{dot.path}}` inside strings. A string that is only a placeholder keeps the value's own type
 * (numbers and arrays stay numbers and arrays); anything else is interpolated as text.
 */
export function renderTemplate(template: unknown, payload: unknown): unknown {
    if (typeof template === 'string') {
        const only = /^\{\{\s*([\w.-]+)\s*\}\}$/.exec(template.trim());
        if (only) return valueAt(payload, only[1]) ?? null;
        return template.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_match, path: string) => {
            const value = valueAt(payload, path);
            if (value === undefined || value === null) return '';
            return typeof value === 'object' ? JSON.stringify(value) : String(value);
        });
    }
    if (Array.isArray(template)) return template.map((entry) => renderTemplate(entry, payload));
    if (template && typeof template === 'object') {
        return Object.fromEntries(Object.entries(template as Record<string, unknown>).map(([key, value]) => [key, renderTemplate(value, payload)]));
    }
    return template;
}

export interface WebhookMapping {
    title: string;
    body: string;
    scope: string;
    number: number;
    labels: string[];
    actor: string | null;
}

/**
 * Maps one JSON payload to the fields a job needs. `template` is the JSON object configured by the operator; `scope` is
 * the fallback project. Throws WebhookFormatError with a message an operator can act on.
 */
export function mapPayload(template: string, scope: string, rawBody: string): WebhookMapping {
    if (rawBody.length > MAX_PAYLOAD) throw new WebhookFormatError(`payload is larger than ${MAX_PAYLOAD / 1024} KB`);
    let parsed: unknown;
    try {
        parsed = JSON.parse(rawBody);
    } catch {
        throw new WebhookFormatError('body is not valid JSON');
    }
    let shape: unknown;
    try {
        shape = JSON.parse(template);
    } catch {
        throw new WebhookFormatError('the configured template is not valid JSON');
    }
    const rendered = renderTemplate(shape, parsed) as Record<string, unknown>;
    const text = (value: unknown, max = MAX_FIELD) => (typeof value === 'string' ? value.slice(0, max).trim() : undefined);
    const title = text(rendered.title, 300);
    if (!title) throw new WebhookFormatError('the template produced no title');
    const target = text(rendered.scope, 200) || scope;
    if (!target) throw new WebhookFormatError('no scope: set a scope in the plugin settings or render one from the payload');
    const number = Number(rendered.number);
    const labels = Array.isArray(rendered.labels) ? rendered.labels.filter((label): label is string => typeof label === 'string').slice(0, 30) : [];
    return {
        title,
        body: text(rendered.body) ?? '',
        scope: target,
        number: Number.isFinite(number) && number > 0 ? Math.trunc(number) : 0,
        labels,
        actor: text(rendered.actor, 120) ?? null,
    };
}
