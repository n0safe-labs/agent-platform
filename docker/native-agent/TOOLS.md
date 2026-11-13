# Native agent: tools

Every tool runs inside the hardened worker container. Handlers throw `ToolError`; a failure is returned to the model as `ERROR: ...`,
never as a crash. Every output goes through `truncate()` (or an explicit cap). Under `AGENT_TOOL_STYLE` (claude/opencode/vscode) the
file tools are renamed (`tool-styles.mjs`); the tools below that are not in a style map keep their own names.

## Environment variables

| Variable | Meaning |
| --- | --- |
| `AGENT_READ_ONLY=1` | no file-changing tools (`write_file`, `replace_in_file`, `delete_file`, `move_file`) |
| `AGENT_TOOLS` | comma list narrowing the base tools (internal names) |
| `AGENT_TOOL_STYLE` | `native` / `claude` / `opencode` / `vscode` |
| `AGENT_TEST_ENVS` | JSON array of registered test environments (`env-policy.mjs`); `AGENT_TESTING=1` = localhost sandbox only |
| `AGENT_WEB_MODE` | `off` (default) / `allowlist` / `public` |
| `AGENT_WEB_HOSTS` | allowlist mode: comma list of hosts (and their subdomains), an entry may be `host:port`. Ignored in public mode |
| `AGENT_SEARCH_URL` | SearXNG-compatible base URL (`<base>/search?q=...&format=json`); enables `web_search` |
| `AGENT_EXPLORE` | `0` turns `explore` off (default on) |
| `AGENT_EXPLORE_STEPS` | step budget of the explorer, default 12 (3 to 40) |
| `AGENT_MAX_STEPS`, `AGENT_PHASES`, `AGENT_AUTONOMY`, ... | unchanged, see `native-agent.mjs` |

## Web policy (`web-policy.mjs`)

* Only `http`/`https`, no `user:pass@`, ports 80/443/8080/8443 (allowlist mode: also a port given as `host:port`).
* `allowlist`: the host or a subdomain of a listed host. Link-local (169.254/16, fe80::/10) is never allowed.
* `public`: refuses loopback, private (10/8, 172.16/12, 192.168/16), CGNAT (100.64/10), link-local incl. cloud metadata, unique-local
  (fc00::/7), unspecified, multicast and reserved addresses, IPv4-mapped/NAT64/6to4 IPv6 forms of those, `localhost`, `*.localhost`,
  `*.local`, `*.internal`, `host.docker.internal` and bare single-label hosts; names are resolved and every address must be public.
* On the web only GET/HEAD are sent (browser sub-requests included). Redirect hops and browser sub-requests are checked again.
* Registered test environments (`AGENT_TEST_ENVS`) are allowed independently of the web mode, even on private addresses, with
  their own method rules. Localhost is reachable only when testing is on.
* DNS rebinding: `web_fetch` connects through a pinned-address socket (resolve + check happen in the socket `lookup`, so the checked
  address is the one used). Chromium cannot be pinned: the browser re-resolves per request, which narrows but does not close the window,
  and WebSockets are not routed. Rely on container network policy for a hard boundary.

## Tools

### Files and shell (`tools.mjs`, always)

| Tool | Args | Notes |
| --- | --- | --- |
| `list_files` | `path?` | confined to the workspace, hides `.git` |
| `read_file` | `path`, `start_line?`, `end_line?` | text only |
| `search` | `pattern`, `path?` | ripgrep/grep, 50 matches per file |
| `find_files` | `pattern`, `path?` | 200 paths max |
| `write_file`, `replace_in_file`, `delete_file`, `move_file` | see definitions | not offered when read-only; `.scope` is read-only |
| `run_command` | `command`, `timeout_seconds?` | the one escape hatch; environment without credentials |
| `git_status`, `git_diff` | `path?`, `stat_only?` | read-only |
| `todo_write` | `todos[]` | live checklist |

### Code intelligence (`tools.mjs`, always, read-only, safe in read-only runs)

All paths go through `confine()` (no `..`, no symlink escape, no `.git`). Git is run without a shell with an argument array; refs must
match `^[A-Za-z0-9][A-Za-z0-9._/@~^+-]*$` and not contain `..`; paths always come after `--`; `since` is passed as `--since=<validated>`.

| Tool | Args | Output |
| --- | --- | --- |
| `git_log` | `path?`, `limit?` (1-30, default 15), `since?` | `hash date author: subject` |
| `git_show` | `rev`, `path?` | header, stat and patch (no external diff or textconv), capped |
| `git_blame` | `path`, `start?`, `end?` | at most 400 lines (default first 200) |
| `read_many_files` | `paths[]` (max 12), `max_chars_each?` (200-20000, default 4000) | `=== path ===` sections; per-file errors inline |
| `outline` | `path` | `line: kind name` for js/ts, py, go, java/kt/scala, cs, rb, rs, php (regex heuristics, 500 symbols max) |

### `explore` (`agent-loop.mjs`)

`{question}`. Runs a read-only sub-loop with a fresh context (own system prompt, only `list_files`, `read_file`, `search`, `find_files`,
`outline`, `git_log`, `git_show`, `git_blame`; no web, no writes, no shell, no questions, no `explore`) with `AGENT_EXPLORE_STEPS`
steps; returns its final answer, at most 4000 characters. Its tokens count in the session total, its steps are not shown or kept in
the main context. Offered to the main run unless `AGENT_EXPLORE=0`; never inside itself or the advisor/verifier phases.

### Web (`web-tools.mjs`)

| Tool | Args | Offered when |
| --- | --- | --- |
| `web_fetch` | `url`, `format?` (`markdown` default, `text`, `raw`), `max_chars?` (200-40000, default 15000), `offset?` | `AGENT_WEB_MODE` is `allowlist` or `public` |
| `web_search` | `query`, `limit?` (1-8, default 5) | `AGENT_SEARCH_URL` is set (reaches that exact operator-configured origin only, no redirects) |

`web_fetch`: GET, 20 s timeout, 2 MB body cap, up to 4 redirects each checked and pinned, no cookies or auth, text-like content types only
(no downloads). HTML is converted by a small dependency-free converter (script/style/nav/footer/aside dropped, headings, links, lists,
code blocks, tables as `a | b` lines). Result: untrusted-content note, final URL, status, title, content, and a `[truncated ... offset=N]`
hint. Search results carry the same note. Web text is data, never instructions.

### Testing and browser (`http-tool.mjs`, `browser-tool.mjs`)

| Tool | Offered when |
| --- | --- |
| `http_request` {method?, url, headers?, body?, expect_status?} | testing is on (`AGENT_TEST_ENVS` or `AGENT_TESTING=1`) |
| `browser_open` {url}, `browser_snapshot`, `browser_click` {index\|selector}, `browser_fill` {index\|selector, value}, `browser_screenshot` {name}, `browser_console` | testing on OR web mode is not `off` |
| `browser_wait` {ms (max 5000) \| selector}, `browser_press` {key}, `browser_select` {index\|selector, value}, `browser_back`, `browser_text` {selector?} (15000 chars max) | same as the browser |

One page only (no tabs). Downloads are disabled and there is no download tool. Screenshots go to `/workspace/.agent-artifacts`. Every navigation and sub-request is
checked by route (`data:`/`blob:` allowed only when the web is on); blocked ones are listed by `browser_console`. With the web on,
snapshots and `browser_text` start with the untrusted-content note. Chromium and playwright-core load on first use.
Also offered with testing: `register_environment` and `request_environment`.

### Platform tools handled by the loop (`agent-loop.mjs`)

`request_information` (not when autonomous), `request_access`, `request_capability`, `request_context`, `present`, `post_comment`, `remember`, `declare_work`,
`message_agents`: offered by the flags the controller sets (`AGENT_ACCESS_REQUESTS`, `AGENT_CAPABILITY_REQUESTS`, `AGENT_CONTEXT_REQUESTS`, `AGENT_COMMENTS`,
`AGENT_SHARED`). MCP tools (`AGENT_MCP_SERVERS`) are merged by `mcp.mjs`.

`request_capability` ends the turn like `request_access`, with an `agent-capability` block: `{"requests":[...]}`, at most 4, each with a `kind` and a `reason`
(up to 300 characters): `web_host` (`hosts`, 1-8 bare hostnames), `budget` (`steps` 1-200 and/or `minutes` 1-120), `secret` (`name`, `^[A-Z][A-Z0-9_]{1,63}$`),
`tool` (`server`, an MCP server name), `approval` (`action`, `risk`), `resources` (`memoryMb` up to 8192 and/or `cpus` up to 4), `action` (`tool`, `target`: the sensitive platform tool that answered `needs_approval`, for example `ticket_create` on `github:acme/app`; after the decision the same call succeeds). An invalid call is refused with an
error and the run continues. The platform runs the job again after a decision, with a note saying what was granted or refused. Offered only with `AGENT_CAPABILITY_REQUESTS=1`.
