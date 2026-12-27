# BB CSS Snippets (`snippets/`)

Reusable, generic CSS snippet packs maintained in `euanguo/euanguo-plugins`.
They live outside `plugins/css-snippets/package.json`'s `files` list so the
published plugin tarball stays minimal.

## How to use

1. Open **Settings → Plugins → CSS Snippets**.
2. Under **外部片段源**, click **添加路径**.
3. Paste the repository HTTPS URL (recommended):
   `https://github.com/euanguo/euanguo-plugins/tree/main/snippets`
   (or a local path on the BB server host, e.g. `/path/to/euanguo-plugins/snippets`).
4. Toggle individual snippets on or off locally — overrides are stored in BB's
   SQLite database and never modify these tracked files.

## Format

Each `.json` manifest follows the plugin export format with optional `id`,
`description`, and relative `file` fields:

```json
{
  "version": 1,
  "enabled": true,
  "snippets": [
    {
      "id": "stable-id",
      "name": "Snippet name",
      "description": "Optional summary",
      "file": "./css/example.css",
      "enabled": true
    }
  ]
}
```
