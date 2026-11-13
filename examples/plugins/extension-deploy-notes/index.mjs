// Example extension plugin: deploy notes.
//
// It uses every extension permission once:
//   tools   a read-only tool `recent_deploys` (the agent sees it as `deploy-notes__recent_deploys`)
//   ui      a "Deploys" page in the dashboard sidebar
//   events  counts failed jobs of the last 24 hours in ctx.store
//   prompt  one short line telling agents what was deployed last
//   network the deploy-history host (EDIT `network` below to your host; ctx.fetch refuses every other host)
//
// The history endpoint is expected to answer  GET <url>?limit=<n>  with
//   { "deploys": [ { "id", "service", "version", "status": "succeeded"|"failed"|"running", "at": ISO time, "by" } ] }
// Everything it returns is untrusted text: it is escaped before it goes into HTML and flattened before it goes into a prompt.
// Plain ES module, no imports. Install: put this folder in PLUGINS_DIR, or serve index.mjs over https and give its SHA-256.
export const FAILED_WINDOW_MS = 24 * 60 * 60 * 1000;
export const MAX_FAILED_KEPT = 200;
const TIMEOUT_MS = 6000;
const NETWORK = ['deploys.example.com'];
const STATUSES = new Set(['succeeded', 'failed', 'running']);

/** Escapes text for HTML element content AND attribute values. Use it on EVERY dynamic value. */
export function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"'`]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' })[char]);
}

/** One line, no control characters, capped: safe to put in a prompt or a tool result. */
export function flatten(value, max = 120) {
    return String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** Validates the JSON of the history endpoint: unknown statuses become "unknown", broken rows are dropped. */
export function parseDeploys(json, limit = 10) {
    const list = Array.isArray(json?.deploys) ? json.deploys : [];
    const deploys = [];
    for (const row of list) {
        if (!row || typeof row !== 'object') continue;
        const service = flatten(row.service, 60);
        if (!service) continue;
        const at = Date.parse(row.at);
        deploys.push({
            id: flatten(row.id, 60),
            service,
            version: flatten(row.version, 60),
            status: STATUSES.has(row.status) ? row.status : 'unknown',
            at: Number.isNaN(at) ? '' : new Date(at).toISOString(),
            by: flatten(row.by, 60),
        });
    }
    return deploys.sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
}

/** True when `host` is one of the manifest hosts or a subdomain of one (the rule ctx.fetch applies). */
export function hostAllowed(url, allowed) {
    try {
        const host = new URL(url).hostname;
        return allowed.some((entry) => host === entry || host.endsWith('.' + entry));
    } catch {
        return false;
    }
}

/** The panel: a table. `status` only ever picks one of three fixed class names; everything else is escaped. */
export function renderDeploysHtml(deploys, failedCount) {
    const rows = deploys
        .map(
            (d) =>
                `<tr><td>${escapeHtml(d.service)}</td><td>${escapeHtml(d.version)}</td><td class="s-${STATUSES.has(d.status) ? d.status : 'unknown'}">${escapeHtml(d.status)}</td><td>${escapeHtml(d.at)}</td><td>${escapeHtml(d.by)}</td></tr>`,
        )
        .join('');
    return `<!doctype html><meta charset="utf-8"><style>
body{font:14px system-ui,sans-serif;margin:16px;color:#222}table{border-collapse:collapse;width:100%}
td,th{text-align:left;padding:6px 8px;border-bottom:1px solid #ddd}.s-failed{color:#b00020}.s-succeeded{color:#1b7f3b}.s-running{color:#8a6d00}</style>
<h2>Recent deploys</h2><p>Jobs failed in the last 24 h: <strong>${escapeHtml(failedCount)}</strong></p>
${deploys.length ? `<table><thead><tr><th>Service</th><th>Version</th><th>Status</th><th>When</th><th>By</th></tr></thead><tbody>${rows}</tbody></table>` : '<p>No deploys found.</p>'}`;
}

/** Adds a failure to the rolling list and drops what left the 24 h window. Pure: returns the new list. */
export function rollFailures(timestamps, at, now = Date.parse(at)) {
    const kept = (Array.isArray(timestamps) ? timestamps : []).filter((t) => typeof t === 'string' && now - Date.parse(t) < FAILED_WINDOW_MS);
    kept.push(at);
    return kept.slice(-MAX_FAILED_KEPT);
}

export function lastDeployLine(deploys) {
    const d = deploys[0];
    return d ? `Last deploy: ${d.service} ${d.version} ${d.status}${d.at ? ` at ${d.at}` : ''}.` : null;
}

async function fetchDeploys(ctx, limit) {
    const base = ctx.config.historyUrl;
    if (typeof base !== 'string') throw new Error('Set the deploy history URL in the settings');
    const url = new URL(base);
    url.searchParams.set('limit', String(limit));
    const token = ctx.secret('token');
    const response = await ctx.fetch(url, { headers: { accept: 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) throw new Error(`The deploy history answered ${response.status}`);
    return parseDeploys(await response.json(), limit);
}

export default {
    manifest: {
        id: 'deploy-notes',
        kind: 'extension',
        name: 'Deploy notes',
        description: 'Shows recent deploys to agents and in the dashboard, and counts failed jobs.',
        version: '1.0.0',
        sdk: 2,
        permissions: ['tools', 'ui', 'events', 'prompt', 'network'],
        network: NETWORK,
        config: [
            { type: 'url', key: 'historyUrl', label: 'Deploy history URL', required: true, httpsOnly: true, help: 'Its host must be listed in the manifest `network`.' },
            { type: 'secret', key: 'token', label: 'API token', help: 'Optional bearer token.' },
        ],
    },

    async check(ctx) {
        const url = ctx.config.historyUrl;
        if (typeof url !== 'string') return { ready: false, detail: 'Set the deploy history URL' };
        if (!hostAllowed(url, NETWORK)) return { ready: false, detail: `The URL host is not in the manifest network list (${NETWORK.join(', ')})` };
        try {
            await fetchDeploys(ctx, 1);
            return { ready: true };
        } catch (error) {
            return { ready: false, detail: flatten(error instanceof Error ? error.message : error, 200) };
        }
    },

    tools() {
        return [
            {
                name: 'recent_deploys',
                description: 'Lists the most recent deploys (service, version, status, time). Optionally filter by service.',
                readOnly: true,
                inputSchema: {
                    type: 'object',
                    properties: { service: { type: 'string', maxLength: 60 }, limit: { type: 'integer', minimum: 1, maximum: 20 } },
                    additionalProperties: false,
                },
            },
        ];
    },

    async callTool(ctx, { tool, args }) {
        if (tool !== 'recent_deploys') return { content: `Unknown tool ${flatten(tool, 40)}`, isError: true };
        const limit = Number.isInteger(args.limit) ? Math.min(20, Math.max(1, args.limit)) : 10;
        try {
            let deploys = await fetchDeploys(ctx, 20);
            if (typeof args.service === 'string' && args.service) deploys = deploys.filter((d) => d.service === args.service);
            const lines = deploys.slice(0, limit).map((d) => `- ${d.service} ${d.version} ${d.status} ${d.at} by ${d.by}`);
            return { content: lines.length ? lines.join('\n') : 'No deploys found.' };
        } catch (error) {
            return { content: flatten(error instanceof Error ? error.message : error, 200), isError: true };
        }
    },

    panels: [{ id: 'deploys', title: 'Deploys', icon: 'rocket', placement: 'nav' }],

    async renderPanel(ctx) {
        let deploys = [];
        try {
            deploys = await fetchDeploys(ctx, 15);
        } catch (error) {
            ctx.logger.warn(`deploy-notes: ${flatten(error instanceof Error ? error.message : error, 200)}`);
        }
        const failed = (await ctx.store.get('failedJobs')) ?? [];
        return { html: renderDeploysHtml(deploys, Array.isArray(failed) ? failed.length : 0) };
    },

    async onEvent(ctx, event) {
        if (event.type !== 'job.failed') return;
        try {
            await ctx.store.set('failedJobs', rollFailures(await ctx.store.get('failedJobs'), event.at));
        } catch (error) {
            ctx.logger.warn(`deploy-notes: could not record a failure (${flatten(error instanceof Error ? error.message : error, 100)})`);
        }
    },

    async promptContext(ctx) {
        try {
            return lastDeployLine(await fetchDeploys(ctx, 1));
        } catch {
            return null;
        }
    },
};
