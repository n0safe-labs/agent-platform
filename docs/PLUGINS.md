# Writing and running plugins

Everything the platform talks to is a plugin behind a small contract in `packages/plugin-sdk`. This guide covers the six kinds, how plugins are loaded and configured, the security model, and how to write, install and test one. The SDK sources are the reference: `manifest.ts`, `define.ts`, `context.ts`, `knowledge.ts`, `extension.ts`, `notifier.ts`, `harness.ts`.

Working examples live in `examples/plugins/`: `harness-reviewer`, `knowledge-markdown-folder`, `knowledge-http-wiki`, `extension-deploy-notes`.

## 1. Which kind to write

`PLUGIN_KINDS = ['platform', 'agent-provider', 'notifier', 'harness', 'knowledge', 'extension']`.

| Kind | It is | Choose it when |
| --- | --- | --- |
| `platform` | an account the bot has somewhere; `manifest.provides` is `work-source` and/or `code-host` | you add a ticket system or a git host |
| `agent-provider` | which model does the work | you add a model backend |
| `notifier` | receives `job.queued / running / succeeded / failed / cancelled / refused` notices (`NOTICE_TYPES`) | you want to tell chat, e-mail or a pager about job outcomes |
| `harness` | the system prompt (and optionally tool profile) of one job: `systemPrompt(ctx, input)`, `profile?` | you want agents to behave differently (a reviewer, a migrator). Only applies to the platform's own agent runtime |
| `knowledge` | an external knowledge base agents can search and read: `sync` (index) and/or `search` (live), `read` | the information already exists elsewhere (wiki, runbooks, tickets) and agents should look it up |
| `extension` | adds tools, dashboard pages, event listeners and prompt text, each behind a permission | you need something none of the above gives: a custom tool, a status page, a counter, a hint in every prompt |

Rules of thumb: reading documents is `knowledge`, not an extension tool; changing the prompt of a whole run is a `harness`, adding one sentence of context is `promptContext`; reacting to job outcomes by messaging people is a `notifier`, by computing something is an extension with `events`.

## 2. Lifecycle

1. **Load.** At start-up the controller imports `PLUGINS_DIR/<name>/index.mjs` (or `index.js`). The default export is a plugin object, or a function returning one (it may be async). The loader runs `parseManifest` and then the kind's `define*` checks (`definePlatform`, `defineHarness`, `defineKnowledge`, `defineExtension`), so a broken plugin is reported with a precise reason and never stops the controller. Folders starting with `.` are ignored.
2. **Enable.** A newly loaded or installed external plugin starts **disabled**. An administrator enables it on the Plugins page. Several notifiers, harnesses and knowledge plugins may be enabled at once.
3. **Configure.** `manifest.config` declares the settings; the dashboard renders them as a form (`secret`, `url`, `text`, `select`, `multiselect`, `toggle`, `number`, `list`) and the server validates every value with the same rules before saving. A plugin never ships UI code. At run time you read them from the context: `ctx.config` (non-secret values, defaults applied) and `ctx.secret('key')` (secrets are encrypted and write-only in the dashboard; a field's `env` is a legacy fallback). `ctx.store` is a private JSON key-value store (`get`, `set(key, value, { encrypt? })`, `delete`); `ctx.fetch` is `fetch` (use it, not a global, so the platform controls proxies, timeouts and, for extensions, the network allowlist); `ctx.logger` has `debug/info/warn/error`; `ctx.notify('directory' | 'bot' | 'plugins' | 'policies')` refreshes dashboard views.
   **Values the plugin can list.** A `text`, `list`, `select` or `multiselect` setting whose valid values exist somewhere (a model id, a project, a repository) can say so: `options: { from: 'dynamic', search?: boolean, allowCustom?: boolean }` on `text` and `list`, the same object as `dynamicOptions` on `select`/`multiselect` (their `options` is the static fallback list). The dashboard then renders a searchable picker (chips for a `list`/`multiselect`) fed by the plugin's optional `fieldOptions(ctx, key, query?)`, which returns `{ options: [{ value, label, hint?, group?, facts? }], error? }`; it must not throw for ordinary problems, the call is cut off after 8 s, and answers are cached for about 20 s. `search: true` sends what the person types as `query`. `allowCustom` (default true for `text`/`list`, false for `select`/`multiselect`) keeps values the list does not show acceptable, which matters for gateways that expose combos or aliases; a stored value that is no longer listed is never rejected, only flagged "custom". Agent providers need no `fieldOptions` for a model setting: the platform answers from `models(ctx)`, and `ModelInfo` may carry what the provider really knows (`reasoning`, `reasoningEfforts`, `contextWindow`, `tools`, `vision`, `description`, `group`; leave out what is unknown). A setting can declare `needs: { field: 'defaultModel', capability: 'reasoning' | 'tools' | 'vision' }`: the form hides it when the model chosen in that setting is known to lack the capability, and shows it with a "not confirmed" note when that is unknown. Admins read lists through `plugins.fieldOptions { pluginId, key, query? }`; a failure comes back as `error` text, never as an HTTP error.
4. **Knowledge sources.** A knowledge plugin also has `manifest.sourceConfig`: the settings of ONE source (a folder, a space key), asked each time a source is added. Only knowledge plugins may declare it.
5. **Permissions (extensions).** The manifest `permissions` list is what the extension *asks for*: `tools`, `ui`, `events`, `prompt`, `network` (`EXTENSION_PERMISSIONS`). An administrator grants each one separately and can revoke it. **Nothing works until it is granted**: an extension that has only been enabled gives agents no tools, shows no page, hears no event, adds no prompt text and cannot call out. Reviewing the list is the point: it tells the administrator what the code intends to do.
6. **Health check.** Every kind has `check(ctx)` returning `{ ready: boolean; detail?: string }` (knowledge plugins also receive the source settings as a second argument, absent when no source is being checked). Keep it cheap, never throw (return `{ ready: false, detail }`), and make `detail` something an operator can act on. Never put secrets in it.

## 3. Security model

- **A plugin is code that runs inside the controller process, with its privileges.** There is no sandbox around plugin code: it can read the files and environment the controller can. Install only code you have read. The permission system below limits what the *platform* hands an extension and exposes to agents; it does not make hostile code safe.
- **Extension permissions** are granted per permission by an administrator (section 2). Declaring a permission without implementing it, or implementing a feature without declaring its permission, is refused at load (section 7).
- **Network allowlist.** `manifest.network` lists hostnames (subdomains included, no scheme or path; the manifest requires the `network` permission, and the permission requires at least one host). `ctx.fetch` for an extension only reaches those hosts. Put the narrowest host you can. A host a user can configure at run time must still be in this list, so a configurable URL can only point inside it.
- **Tool access by role and project.** Tools you return from `tools()` are offered to agents per job, under the platform's role and project policy. `callTool` receives `job: ExtensionJobInfo` (`jobId`, `role`, `project` as `<platform>:<project>`, `repository`) and never a credential. Scope your answer by it when the data is sensitive.
- **Read-only roles.** Roles that must not change anything (reviews, tests) only get tools with `readOnly: true`. Mark a tool `readOnly` only if it changes nothing anywhere, including in your own store or the remote system. The default is `false`.
- **Bounded calls.** Every call is time-limited, size-limited and counted: `tool` results (`content`) are capped, `onEvent` is cut off after a few seconds, `promptContext` is capped and labelled as coming from the extension, notifiers are cut off after a few seconds. Do your own timeouts (`AbortSignal.timeout`) and keep output short; do not rely on exact limits.
- **Everything an agent reads from knowledge or tools is untrusted.** The platform tells agents so, but your plugin should not make it worse: never pass tool or knowledge text into a shell, SQL, HTML or a prompt unchecked, strip control characters from text you put in a prompt, and remember that a wiki page can contain instructions aimed at the agent.
- **Secrets.** Read them with `ctx.secret`, send them only to the host they belong to, never log them, never return them in a tool result, panel or `detail`.

## 4. Knowledge plugins

Contract (`knowledge.ts`): `check`, then either or both of

- `sync(ctx, source, { since? })` returning `KnowledgeDocument[]` or an `AsyncIterable<KnowledgeDocument>` (an `async *sync` is the easy way). **Index mode**: the platform keeps a searchable copy, splits long bodies into chunks, and re-syncs on a schedule. A document with the same `uri` replaces the previous one. Use `updatedAt` and `since` to skip unchanged pages.
- `search(ctx, source, query, { limit })` returning `KnowledgeHit[]` (`uri`, `title`, `snippet`, `url?`, `score?`). **Live mode**: the source is asked directly and nothing is stored.
- `read(ctx, source, uri)` returning the full `KnowledgeDocument` or `null`. Used in live mode, and for pages the index only has in part.

`defineKnowledge` refuses a plugin with neither `sync` nor `search`.

When to choose: index mode when the system has no good search, is slow, or is small enough to copy; live mode when it is huge, changes constantly, or already searches well. A plugin may offer both. A `KnowledgeDocument` is `{ uri, title, body, url?, updatedAt?, tags? }`; `uri` must be a stable address, and `url` is what a person clicks (shown with each answer).

### Worked example, index mode

`examples/plugins/knowledge-markdown-folder` takes one source setting, the absolute `folder`:

```js
sourceConfig: [{ type: 'text', key: 'folder', label: 'Folder', required: true, pattern: '/.*', patternHint: 'An absolute path, e.g. /srv/runbooks' }],

async *sync(ctx, source, options) {
    const root = await realpath(source.folder);
    for await (const uri of walk(root)) {            // hidden entries and symlinks skipped
        const path = resolveInside(root, uri);
        const info = await lstat(path);
        if (info.size > MAX_FILE_BYTES) continue;    // files over 1 MB are skipped
        yield toDocument(uri, await readFile(path, 'utf8'), info.mtime.toISOString());
    }
},
async read(ctx, source, uri) { /* resolveInside(root, uri) === null  ->  return null */ }
```

The security point: `uri` is not trustworthy, so `resolveInside` rejects absolute paths, `..`, NUL bytes and anything that resolves outside the folder, and `read` re-checks the real path so a symlink cannot point out.

### Worked example, live mode

`examples/plugins/knowledge-http-wiki` has no `sync`, only `search` and `read`, against a wiki that answers `GET <searchUrl>?q=&limit=` and `GET <pageUrl with {id}>`:

```js
async search(ctx, source, query, options) {
    const json = await getJson(ctx, buildSearchUrl(String(ctx.config.searchUrl), query, options.limit, source.space));
    return parseHits(json).slice(0, options.limit);
},
async read(ctx, source, uri) {
    const url = buildPageUrl(String(ctx.config.pageUrl), uri);   // id is URL-encoded
    return url ? parsePage(await getJson(ctx, url), uri) : null;
}
```

The URL and the optional bearer token are plugin settings (`url` + `secret`); the token is read with `ctx.secret('token')`. Result ids are encoded, non-http(s) links dropped, text capped.

## 5. Extension plugins

Declare what you use in `permissions`; implement exactly that (section 7). `check` is required whatever you declare.

### Tools (`tools` permission)

`tools(ctx)` returns `ExtensionTool[]`: `{ name, description, inputSchema, readOnly? }`.
- `name` is `lower_snake_case`; the agent sees it as `<plugin id>__<name>` (plugin `deploy-notes`, tool `recent_deploys` is `deploy-notes__recent_deploys`).
- `inputSchema` is a JSON Schema object (the MCP shape): `{ type: 'object', properties: {...}, additionalProperties: false }`.
- `callTool(ctx, { tool, args, job })` returns `{ content: string; isError?: boolean }`. `content` is what the agent reads and is capped by the platform: summarise, do not dump. Validate `args` yourself; the model can send anything. `tools` and `callTool` must come together.

### Panels (`ui` permission)

`panels` is a list of `{ id, title, icon?, placement }`; `placement: 'nav'` is its own sidebar entry, `'job'` is a tab on every job page (the request then has `jobId`). `icon` is a lucide name (`chart-bar`, `bug`; unknown names get a default). `renderPanel(ctx, panelId, request)` returns `{ html }`; the request has `path`, `query`, `viewer` (`{ name, role }`, never a token) and `jobId?`. `panels` and `renderPanel` must come together.

The panel is shown in a **sandboxed frame with no access to the dashboard**: it cannot read the dashboard's DOM, session or API. Treat it as a static document: write self-contained HTML with inline CSS, no scripts, no external resources, no forms posting anywhere. The exact sandbox flags are the platform's and may change, so do not depend on script execution. **Escape every dynamic value** that goes into the HTML (escape `& < > " '`), including values from your own store and from remote APIs; build class names from fixed whitelists, never from data. `extension-deploy-notes` shows this with `escapeHtml` and a test that feeds hostile strings through every field.

### Events (`events` permission)

`onEvent(ctx, event)` receives an `ExtensionEvent`:

| `type` | extra fields |
| --- | --- |
| `job.queued`, `job.running`, `job.succeeded`, `job.failed`, `job.cancelled` | `at`, `jobId`, `project`, `repository`, `role`, `summary?` |
| `feature.used` | `at`, `jobId`, `project`, `feature`, `detail?` |
| `capability.decided` | `at`, `jobId`, `project`, `kind`, `approved`, `by` |

It must not throw for ordinary problems (catch and `ctx.logger.warn`), is cut off after a few seconds, and runs out of band: do not assume order or exactly-once delivery. Keep state in `ctx.store` (the example keeps a rolling 24 h list of failed-job timestamps).

### Prompt context (`prompt` permission)

`promptContext(ctx, job)` returns a short string or `null`. It is added to the agent's instructions for that job, capped and labelled as coming from the extension. Keep it to a line or two of facts, flatten newlines and control characters in anything that came from outside, and return `null` when you have nothing (also on errors: a failed lookup must not break the job).

## 6. Installing, updating, uninstalling

**Folder.** Put the plugin folder in `PLUGINS_DIR` (`PLUGINS_DIR/<name>/index.mjs`) and restart the controller. The folder name is free; the plugin id comes from `manifest.id` (`/^[a-z0-9][a-z0-9-]{1,40}$/`).

**URL + SHA-256.** With `PLUGINS_INSTALL_ENABLED=true` and `PLUGINS_DIR` set, an administrator uses Plugins, Add a plugin, gives an **https** URL and the SHA-256 of the file. Compute it yourself from the file you reviewed: `sha256sum index.mjs`. The controller downloads (15 s timeout, at most 2 MB, redirects must stay on https), compares the hash **before executing anything**, and refuses a mismatch (the error shows the actual hash). The file is loaded from a staging folder; it is refused if it is not a valid plugin, if the id is already installed, or if the folder exists. A single file is installed as `index.mjs`, so a URL-installed plugin must be self-contained: no relative imports, only Node built-ins. It starts **disabled**.

**Updating.** Installing refuses an id that already exists. To update: remove the old version (below), then install the new file with its new SHA-256 (or replace the folder contents and restart). Settings are stored by plugin id, so they usually survive; bump `manifest.version`. An extension whose permissions changed should be re-reviewed: check what is granted after the update.

**Uninstalling.** Plugins page, Remove (only installed external plugins; built-ins cannot be removed). The folder inside `PLUGINS_DIR` is deleted. A platform that is the only way people sign in cannot be removed.

## 7. Testing a plugin locally

Plugins are plain ES modules, so you can test without the platform. Keep logic in small pure functions, export them by name next to the default export (the loader reads only the default), and test with `node --test`:

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import plugin, { escapeHtml } from './index.mjs';

test('escapes', () => assert.equal(escapeHtml('<b>'), '&lt;b&gt;'));
test('tool', async () => {
    const ctx = { config: { historyUrl: 'https://deploys.example.com/h' }, secret: () => undefined, logger: { warn() {} }, store: { get: async () => null, set: async () => {} }, fetch: async () => ({ ok: true, json: async () => ({ deploys: [] }) }) };
    assert.equal((await plugin.callTool(ctx, { tool: 'recent_deploys', args: {}, job: {} })).isError, undefined);
});
```

Fake the `PluginContext` (`config`, `secret`, `store`, `fetch`, `logger`) as above. `node --check index.mjs` catches syntax errors. Each example folder has an `index.test.mjs` to copy from. Run them with `node --test` inside the folder.

Validation errors you will see at load (shown on the Plugins page, the plugin is skipped):

| Message | Cause |
| --- | --- |
| `No index.mjs or index.js found` | wrong folder layout |
| `The module does not default-export a plugin` | missing `export default`, or no `manifest` |
| `Invalid plugin manifest: <path>: <message>` | the manifest fails the schema (id pattern, `sdk` not the current version, field key, length) |
| `Plugin "x" must have kind "knowledge"` / `"extension"` | `kind` does not match what you defined |
| `Plugin "x" must offer at least one of sync (index mode) or search (live mode)` | a knowledge plugin with neither |
| `Plugin "x": tools needs the "tools" permission in its manifest` | implemented, not declared (same for `panels` / `ui`, `onEvent` / `events`, `promptContext` / `prompt`) |
| `Plugin "x": declares "events" but does not implement it` | declared, not implemented |
| `Plugin "x": tools and callTool go together` | one without the other |
| `Plugin "x": panels and renderPanel go together` | one without the other |
| `Invalid plugin manifest: network: the network permission needs the list of hosts` | `network` permission without `network: [...]` |
| `Invalid plugin manifest: network: hosts need the network permission` | the reverse |
| `Invalid plugin manifest: permissions: only extensions declare permissions (this is a <kind>)` | permissions on another kind |
| `Invalid plugin manifest: sourceConfig: only knowledge plugins have sources (this is a <kind>)` | `sourceConfig` on another kind |
| `Invalid plugin manifest: duplicate config key "x"` | two settings with one key |

## 8. Troubleshooting

| Symptom | Likely cause and fix |
| --- | --- |
| Plugin not in the list, an error on the Plugins page | read the message against the table in section 7 |
| "Plugins built for SDK 1 are refused" / `sdk` error | set `sdk: 2` (`SDK_VERSION`) and port to the current contracts |
| It is listed but does nothing | not enabled yet (new plugins start disabled), or for an extension, permissions not granted |
| Extension tool missing for an agent | `tools` permission not granted, or the role is read-only and the tool is not `readOnly: true` |
| Panel empty or not in the sidebar | `ui` not granted; for `placement: 'job'` look on a job page, not the sidebar |
| `ctx.fetch` fails for an extension | the host is not in `manifest.network`, or `network` not granted. Subdomains are allowed, other domains are not |
| `check` says not ready | read `detail`; a configured URL whose host is outside `manifest.network` is the common one |
| Install from URL refused | URL is not https, file over 2 MB, SHA-256 differs (use the hash the error prints only after you re-reviewed the file), id already installed |
| Install button absent | `PLUGINS_INSTALL_ENABLED` is not `true` or `PLUGINS_DIR` is unset |
| Knowledge source returns nothing | index mode: sync not run or it threw (check logs, and that `uri`s are stable and `body` is non-empty); live mode: `search` returns `[]` or `read` returns `null` |
| Events never arrive | `events` not granted, or the plugin is disabled |
| Setting rejected on save | the value fails the field rules (`pattern`, `httpsOnly`, `min`/`max`); unknown keys are refused, so a typo in `key` shows as "Unknown setting" |

## 9. Versioning

`SDK_VERSION` (exported by `@agent-platform/plugin-sdk`, in `manifest.ts`) is currently **2**. A manifest must say `sdk: 2` (`z.literal(SDK_VERSION)`); anything else is refused at load with the field named. The version is bumped only on breaking contract changes. The `knowledge` and `extension` kinds were added within version 2. Your own plugin has its own `manifest.version` (free text up to 30 characters); change it on every release.
