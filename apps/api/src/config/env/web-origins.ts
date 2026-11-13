/**
 * The browser origins allowed to call the API with credentials: the configured dashboard (`WEB_URL`), the extra origins the
 * operator listed, and this machine's own address on the published dashboard port. The last one means the dashboard works
 * whether it is opened as `localhost` or `127.0.0.1`, without opening the API to other local web apps (the port is exact).
 */
export function allowedWebOrigins(input: { webUrl: string; corsOrigins: string; localWebPort?: number | null }): string[] {
    const local = input.localWebPort ? [`http://localhost:${input.localWebPort}`, `http://127.0.0.1:${input.localWebPort}`] : [];
    const all = [input.webUrl, ...input.corsOrigins.split(','), ...local].map((origin) => origin.trim().replace(/\/+$/, '')).filter(Boolean);
    return [...new Set(all)];
}
