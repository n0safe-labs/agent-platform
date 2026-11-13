# HTTP wiki (knowledge, live mode)

Searches a wiki through a generic JSON endpoint; nothing is stored. See `docs/PLUGINS.md` (Knowledge plugins).

Settings: `Search URL` (called with `?q=&limit=`, optional source setting `space` adds `&space=`), `Page URL` (contains `{id}`), optional `API token` secret sent as a bearer token.

Expected answers: search `{ "results": [{ "id", "title", "snippet", "url", "score" }] }` (also `items`/`hits`/a bare array); page `{ "id", "title", "body", "url", "updatedAt" }`. Adapt `parseHits` / `parsePage` for a real system.

Result ids are untrusted, so they are URL-encoded into the page URL; non-http(s) result links are dropped; bodies are capped. Requests time out after 8 s.

Test the pure logic: `node --test` in this folder.
