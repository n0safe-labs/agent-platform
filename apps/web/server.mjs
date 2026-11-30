// Production server for the TanStack Start build (runs on Node and Bun; no Bun-only APIs, no runtime dependency).
// Static assets come from dist/client; everything else goes to the SSR fetch handler.
import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('./dist/client', import.meta.url));
// The SSR bundle imports react and @tanstack/* at run time, so it is imported once the process is up.
const { default: app } = await import('./dist/server/server.js');

const TYPES = {
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.ico': 'image/x-icon',
    '.webp': 'image/webp',
    '.woff2': 'font/woff2',
    '.txt': 'text/plain; charset=utf-8',
    '.map': 'application/json',
};

function assetFile(pathname) {
    let decoded;
    try {
        decoded = decodeURIComponent(pathname);
    } catch {
        return null;
    }
    // Resolve inside the asset root only: no traversal, no NUL bytes, no directories.
    if (decoded.includes('\0')) return null;
    const file = resolve(join(root, normalize(decoded)));
    if (!file.startsWith(root + sep)) return null;
    let info;
    try {
        info = statSync(file);
    } catch {
        return null;
    }
    return info.isFile() ? { file, info, hashed: decoded.startsWith('/assets/') } : null;
}

/** Serve a file directly: wrapping it in a Response would only add a copy. */
function serveAsset(req, res, asset) {
    res.writeHead(200, {
        'content-type': TYPES[extname(asset.file).toLowerCase()] ?? 'application/octet-stream',
        'content-length': String(asset.info.size),
        'cache-control': asset.hashed ? 'public, max-age=31536000, immutable' : 'public, max-age=300',
        'x-content-type-options': 'nosniff',
    });
    if (req.method === 'HEAD') return res.end();
    createReadStream(asset.file).pipe(res);
}

/** The incoming request as the web Request the SSR handler expects. */
function toRequest(req) {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
        if (value === undefined) continue;
        for (const entry of Array.isArray(value) ? value : [value]) headers.append(name, entry);
    }
    const method = req.method ?? 'GET';
    const body = method === 'GET' || method === 'HEAD' ? undefined : Readable.toWeb(req);
    return new Request(url, { method, headers, ...(body ? { body, duplex: 'half' } : {}) });
}

async function send(req, res, response) {
    // Object.fromEntries would merge several Set-Cookie headers into one.
    const headers = Object.fromEntries(response.headers);
    const cookies = response.headers.getSetCookie();
    if (cookies.length) headers['set-cookie'] = cookies;
    res.writeHead(response.status, { 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', 'content-security-policy': "frame-ancestors 'none'", ...headers });
    if (req.method === 'HEAD' || !response.body) return res.end();
    for await (const chunk of response.body) if (!res.write(chunk)) await new Promise((resolve) => res.once('drain', resolve));
    res.end();
}

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '0.0.0.0';

// The API's origin as THIS deployment sees it (`API_URL`, injected by the platform).
// Served to the browser before the app bundle, so a single image follows the hostname
// it was deployed on instead of a URL baked at build time.
const runtimeEnv = `globalThis.__AGENT_PLATFORM_ENV__=${JSON.stringify({
    apiUrl: (process.env.API_URL ?? '').trim(),
}).replace(/</g, '\\u003c')};`;

createServer((req, res) => {
    const pathname = (req.url ?? '/').split('?')[0];
    if (pathname === '/env.js') {
        res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
        res.end(runtimeEnv);
        return;
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
        const asset = pathname === '/' ? null : assetFile(pathname);
        if (asset) return serveAsset(req, res, asset);
    }
    let request;
    try {
        request = toRequest(req);
    } catch {
        res.writeHead(400).end('Bad Request');
        return;
    }
    app.fetch(request)
        .then((response) => send(req, res, response))
        .catch((error) => {
            console.error('SSR failed:', error);
            if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
            res.end('Internal Server Error');
        });
}).listen(port, host, () => console.log(`web listening on ${host}:${port}`));
