# Deploy notes (extension)

Uses every extension permission (`tools`, `ui`, `events`, `prompt`, `network`). See `docs/PLUGINS.md` (Extension plugins).

- Tool `recent_deploys` (read-only, agents see `deploy-notes__recent_deploys`).
- Nav panel "Deploys": a table of the last deploys; every dynamic value goes through `escapeHtml`.
- `onEvent`: keeps the failed jobs of the last 24 h in `ctx.store` (`failedJobs`).
- `promptContext`: one line about the last deploy.

**Before installing, edit `NETWORK` in `index.mjs` to your deploy-history host** (the placeholder is `deploys.example.com`). Then enable the plugin, set `Deploy history URL`, and grant the permissions in the dashboard: nothing runs until they are granted. The endpoint answers `GET <url>?limit=n` with `{ "deploys": [{ "id", "service", "version", "status", "at", "by" }] }`.

Test the pure logic: `node --test` in this folder.
