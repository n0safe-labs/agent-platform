# Native agent: tools

Every tool runs inside the hardened worker container. Handlers throw `ToolError`; a failure is returned to the model as `ERROR: ...`,
never as a crash. Every output goes through `truncate()` (or an explicit cap). Under `AGENT_TOOL_STYLE` (claude/opencode/vscode) the
file tools are renamed (`tool-styles.mjs`); the tools below that are not in a style map keep their own names.

## Environment variables

| Variable | Meaning |
| --- | --- |
| `AGENT_READ_ONLY=1` | no file-changing tools (`write_file`, `replace_in_file`, `delete_file`, `move_file`, `apply_edits`, `apply_patch`, `synthesize_test`) and no executing tools (`run_tests`, `coverage_delta`) |
| `AGENT_TOOLS` | comma list narrowing the base tools (internal names) |
| `AGENT_TOOL_STYLE` | `native` / `claude` / `opencode` / `vscode` |
| `AGENT_TEST_ENVS` | JSON array of registered test environments (`env-policy.mjs`); `AGENT_TESTING=1` = localhost sandbox only |
| `AGENT_WEB_MODE` | `off` (default) / `allowlist` / `public` |
| `AGENT_WEB_HOSTS` | allowlist mode: comma list of hosts (and their subdomains), an entry may be `host:port`. Ignored in public mode |
| `AGENT_SEARCH_URL` | SearXNG-compatible base URL (`<base>/search?q=...&format=json`); enables `web_search` |
| `AGENT_EXPLORE` | `0` turns `explore` off (default on) |
| `AGENT_EXPLORE_STEPS` | step budget of the explorer, default 12 (3 to 40) |
| `AGENT_CONTEXT_BUDGET_TOKENS` | tokens (chars/4) the message list may reach before it is compacted, default 60000 (2000 to 2000000) |
| `AGENT_SELF_CHECK` | `0` turns off the one-time "you changed files and ran nothing" reminder (default on) |
| `AGENT_MODEL_RETRIES` | retries of a transient model error (0 to 6, default 3); see Resilience |
| `AGENT_TASK_CONTRACT` | JSON task contract (`goal`, `constraints`, `nonGoals`, `acceptanceChecks`); an empty one stops startup |
| `AGENT_QUESTION_BUDGET` | clarifying questions allowed per run, default 3 (0 to 20); after the cap the loop records an assumption and refuses more |
| `AGENT_ALLOW_DESTRUCTIVE` | `1` allows every destructive shell pattern; default denies them |
| `AGENT_DESTRUCTIVE_ALLOW` | comma list of destructive pattern names or regexes to allow (for example `remove everything`) |
| `AGENT_TOOL_REPEAT_LIMIT` | identical calls of one tool allowed per run, default 5 |
| `AGENT_TOOL_LIMITS` | JSON per-run per-tool caps, for example `{"run_command":60}` |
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
| `search` | `pattern`, `path?` | ripgrep/grep, 50 matches per file; more than 20 hits are summarised: total, count per file (`50+` = the per-file cap), at most 12 hits per file and 100 lines |
| `find_files` | `pattern`, `path?` | 200 paths max |
| `write_file`, `replace_in_file`, `delete_file`, `move_file` | see definitions | not offered when read-only; `.scope` is read-only |
| `apply_edits` | `path`, `edits[{old,new}]` (max 50) | several exact replacements in one file, atomic: applied in order, each `old` must match exactly once at that point; on failure nothing is written and the message names the edit (`edit 2 of 3 failed: ...`). Confined like `replace_in_file`; not offered when read-only |
| `apply_patch` | `patch`, `dry_run?` | a unified diff (`git diff` / `diff -u`) applied inside the workspace by `patch.mjs` (`---`/`+++`/`@@`, new files via `--- /dev/null`, deletions via `+++ /dev/null`). Every file and hunk is verified before anything is written (all or none); a hunk whose context no longer matches is a clear error, not a fuzzy write. `dry_run=true` previews. Limits: 500000 patch characters, 50 files, 500 hunks, each target at most 400000 bytes. Not offered when read-only |
| `run_command` | `command`, `timeout_seconds?` | the one escape hatch; environment without credentials |
| `git_status`, `git_diff` | `path?`, `stat_only?` | read-only |
| `todo_write` | `todos[]` | live checklist |
| `diff_summary` | none | `git diff --stat`, the first 4000 characters of `git diff`, and the untracked files; read-only, offered in read-only runs |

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
| `file_outline` | `path` | the same symbol vocabulary as `outline` plus the file's import/require lines: an `imports (N)` section and a `symbols (N)` section, both `line: ...`. Regex heuristics (`code-search.mjs`), no parser; 200 imports max |
| `symbol_search` | `pattern`, `path?`, `kind?` (`any`/`definition`/`reference`), `max_results?` (1-200, default 80) | a regex (ripgrep syntax, no lookaround) evaluated in-process, never through a shell. `definition` anchors declaration forms (function/class/const/def/func/type...), `reference` matches whole tokens, `any` is the raw pattern. Repo-relative `path:line: text`, 5 hits per file, 400-character lines, 300-character pattern; paths through `confine()` |
| `json_query` | `path`, `json_path?` (default `$`), `max_chars?` (200-20000, default 4000) | one value from a JSON file by dot/bracket path (`$.items[1].name`, `nested["odd key"]`). Pretty-printed; cut at `max_chars` with a marker. Invalid JSON, a missing key (the existing keys are listed), an out-of-range index or a non-object step is a clear error; the file is capped at 400000 bytes |

### Project awareness (`project-info.mjs`, `test-parsers.mjs`)

| Tool | Args | Offered when | Result |
| --- | --- | --- | --- |
| `project_commands` | none | always (read-only, executes nothing) | package managers from lockfiles (bun, pnpm, yarn, npm, poetry, uv, pipenv, cargo, go, composer, bundler), then one JSON object per line `{kind: test\|coverage\|build\|lint\|typecheck\|format, command, where}`. Sources: package.json scripts (root and `workspaces`), Makefile targets, pyproject/pytest/tox/ruff/mypy/black config, go.mod, Cargo.toml, composer.json scripts and phpunit, Gradle/Maven, `.github/workflows/*.yml` `run:` steps and `.gitlab-ci.yml` `script:` lines. `where` is a directory, or `ci:<file>` for commands seen only in CI. At most 60 entries |
| `project_guidelines` | none | always | first 6000 characters in total of `AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md`, `.github/CONTRIBUTING.md`, each labelled as untrusted repository text |
| `run_tests` | `command?`, `filter?`, `timeout_s?` (default 300, max 900) | not in read-only runs | runs through the same sandboxed runner as `run_command` (same credential-free environment). Without `command`: the `test` entry of `project_commands` (root first); when none exists the error includes the discovered commands (project-discovery fallback). `filter` is added in the runner's spelling (`pytest -k`, `go test -run`, `cargo test NAME`, `-- NAME` for js runners) and may contain only letters, digits, space and `. : / @ # - _ [ ] * \| ( )`. First line: `runner: N passed, N failed, N skipped (exit code N)`, second line JSON `{command, exit_code, timed_out?, runner, passed, failed, skipped, failures:[{name,file,message}], raw_tail}` (at most 20 failures, 500 characters per message, tail 3000 characters). Parsed: jest, vitest, mocha, TAP, node:test, pytest, go test, cargo test, phpunit, JUnit-style (Maven surefire, Gradle, XML). Unknown formats return `runner:"unknown"` and the tail only. A failing run is a normal result, not a tool error |
| `synthesize_test` | `path`, `content`, `test_path?`, `overwrite?` | not in read-only runs | reads the target source first (refuses missing/empty/binary/test files), derives the usual test name (`.test.ts`, `test_*.py`, `*_test.go`) or uses `test_path`, requires the test to name the target module, refuses an existing file unless `overwrite=true`. It NEVER runs the test: call `run_tests` after |
| `coverage_delta` | `command?`, `baseline?`, `timeout_s?` (default 600, max 900) | not in read-only runs | runs the project's discovered `coverage` / `test:coverage` command (or `command`) and parses the overall percentage from Istanbul/coverage.py text. If a baseline file exists (`coverage-baseline.json`, `.coverage-baseline.json`, `coverage/baseline.json`) the report includes `baseline_percent`, `delta_percent`, `improved`/`regressed`; otherwise it is a snapshot. No command or no readable percentage is a clear `unsupported` tool error, never a guess |

### Output shaping

* `truncate()` keeps the head (60%) and the tail (40%) with `[… N chars omitted …]` in between, so the verdict at the end of command output survives.
* `read_file` of the same arguments with identical content as an earlier read in the run answers `[unchanged since your last read at step N ...]` (the check is the loop's: it compares a hash of the new output; the pointer is not used once compaction removed the earlier read).

### Loop behaviours (`agent-loop.mjs`, `context.mjs`, `guards.mjs`, `changes.mjs`)

* Context compaction (`AGENT_CONTEXT_BUDGET_TOKENS`, estimate chars/4, checked before every model call): first the oldest tool results become stubs (`[earlier output of read_file src/a.ts, 4.2k chars: summarised away]`), keeping the system prompt, the task, every assistant message and tool call, and the last 8 results. If still over budget, the oldest third (never the first two messages, never splitting a tool call from its results, never into the last 8 results) is summarised by one tool-less model call into a "Progress so far" note (changed / learned / remaining), carrying the latest `todo_write` list verbatim. The note is a `user` message prefixed `[platform note]`. If the summary call fails a mechanical list of the tool calls replaces it. The summary call's tokens count in the session usage.
* Stuck loops: the same tool call (name + arguments) 3 times among the last 8 calls, or the same error 3 times in a row, adds a one-line platform note to change approach. A successful file change forgets the repeats (re-running tests after an edit is fine).
* Step budget: every 10 steps the model is told how many remain; at 80% of `AGENT_MAX_STEPS` it is told to wrap up; on the second to last step it is told to give its final answer; the last step has no tools (unchanged).
* Self-check: when the model ends its turn after changing files and never calling `run_command`/`run_tests`, ONE reminder is injected per run (`AGENT_SELF_CHECK=0` disables). Not applicable to read-only runs (no file changes).
* Task contract: `AGENT_TASK_CONTRACT` (or a fenced `agent-contract` JSON block in the task prompt) is rendered into the user prompt with goal, constraints, non-goals and acceptance checks. An empty/invalid contract rejects the run. Structured checks (`command`, `file_exists`, `file_contains`) are evaluated by the platform after each tool batch and can satisfy the success stop; manual checks keep it from claiming done.
* Assumptions: `record_assumption` stores one line in a shared ledger (max 20), emitted as `assumption_recorded`, and the ledger is appended to every final answer. The clarifying-question cap (`AGENT_QUESTION_BUDGET`, default 3) refuses more questions and records the forced assumption.
* Tool policy: destructive shell patterns (`rm -rf /`, `rm -rf *`, `git push`/`reset --hard`/`clean -f`, `sudo`, disk writes, fork bombs...) are denied unless allowed; repeated identical calls (`AGENT_TOOL_REPEAT_LIMIT`, default 5) and per-tool totals (`AGENT_TOOL_LIMITS`) are capped; denials and bounded fallbacks are appended as a `**Tool policy audit**`.
* No-progress escalation: one idle step before `AGENT_NO_PROGRESS_LIMIT` the model gets a warning note; the next idle step stops with `no_progress`.
* Fallbacks (bounded, one alternate): `rg` then `grep` inside `search`, browser-open failure then one `http_request` GET, missing test command then project discovery in the error/report.
* Changed files: when the run ends with an answer, the loop appends `**Changed files**` from `git status --porcelain` (platform-generated and labelled; `.agent-artifacts/` and `.scope/` are left out) if anything changed.
* Resilience: HTTP 408, 425, 429, 500, 502, 503, 504, 520, 522, 524, 529, network resets and timeouts are retried up to `AGENT_MODEL_RETRIES` (default 3) with exponential backoff (500 ms x 2^n, at most 8 s) and jitter (half to full of that); a `Retry-After` header (seconds or date) is honoured when longer, capped at 60 s. Other 4xx are permanent. Malformed tool-call JSON (or arguments that are not an object) returns `ERROR: the arguments of <tool> are not valid JSON ...` as the tool result, for every tool, and the run continues.

### Events for the dashboard

`chat/notice` (AHP action, `{notice}`), one per occurrence: `{kind:"context_compacted", stubbed, summarised, tokensBefore, tokensAfter, summary?}`, `{kind:"repeated_call"|"repeated_error"|"budget_remaining"|"budget_wrap_up"|"final_steps", text, step}`, `{kind:"self_check", files, text, step}`, `{kind:"assumption_recorded", text, confidence, step}`, `{kind:"question_budget_exhausted", used, limit, assumption, step}`, `{kind:"tool_policy", tool, action, text, step}`, `{kind:"no_progress_escalation", text, step}`. Unknown actions are ignored by older consumers.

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
