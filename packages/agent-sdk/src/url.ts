export type QueryValue = unknown;

/** Appends a query value using the same bracket notation as oRPC's OpenAPI link: `a=1`, `b[c]=x`, `d[0]=p`. */
export function encodeQuery(query: Record<string, QueryValue> | undefined): Array<[string, string]> {
    const out: Array<[string, string]> = [];
    const add = (key: string, value: QueryValue): void => {
        if (value === undefined || value === null) return;
        if (Array.isArray(value)) {
            value.forEach((item, index) => add(`${key}[${index}]`, item));
            return;
        }
        if (typeof value === 'object') {
            for (const [child, nested] of Object.entries(value as Record<string, unknown>)) add(`${key}[${child}]`, nested);
            return;
        }
        out.push([key, String(value)]);
    };
    for (const [key, value] of Object.entries(query ?? {})) add(key, value);
    return out;
}

/**
 * Builds an absolute API URL from a base (which may carry a path prefix such as `/api`) and a route path.
 * Route paths from the contracts start with `/`; joining is idempotent either way.
 */
export function buildUrl(baseUrl: string, path: string, query?: Record<string, QueryValue>): string {
    const url = new URL(baseUrl);
    const prefix = url.pathname.replace(/\/+$/, '');
    url.pathname = `${prefix}/${path.replace(/^\/+/, '')}`;
    url.search = '';
    url.hash = '';
    for (const [key, value] of encodeQuery(query)) url.searchParams.append(key, value);
    return url.toString();
}
