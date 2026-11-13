# Markdown folder (knowledge, index mode)

Indexes the `.md` files below a folder on the controller machine. See `docs/PLUGINS.md` (Knowledge plugins).

- Install: copy this folder (without `index.test.mjs` if you like) into `PLUGINS_DIR`, restart, enable it, then add a **source** with the absolute `Folder` path.
- `sync` yields each file (uri = path relative to the folder, title = first `# heading`); `since` skips files not modified since the last sync.
- `read` returns one file. A uri that leaves the folder (`..`, absolute, a symlink pointing out) answers `null`.
- Files over 1 MB, hidden files and symlinks are skipped; at most 5000 files per source.
- Uses only Node built-ins, so it also installs as a single file by URL + SHA-256.

Test the pure logic: `node --test` in this folder.
