# Releasing Packages

Every package in `euanguo/agent-addons` is versioned and tagged independently so users can pin a single plugin without coupling unrelated packages.

---

## 1. Tag Naming Convention

Use `<id>/vX.Y.Z`, matching the package's directory name:

- BB plugins: `harbor/v0.4.2`, `concierge/v0.1.4`, `antigravity-pro/v0.5.2`, `atmosphere/v0.2.0`
- Harness addons: `hermes-chatgpt-skin/v0.1.0`, `pi-bash-guard/v0.1.0`

---

## 2. Pre-Release Checklist

Run all checks locally before bumping and tagging:

```sh
# 1. Verify the target package (including local BB build for BB plugins)
cd plugins/<id>
npm run check

# 2. Verify repository-wide governance & zero drift from root
cd ../..
npm run check
```

For BB plugins that ship to the BB Marketplace, also verify:
- `PLUGIN_OVERVIEW.md` accurately reflects current behavior and requirements.
- `package.json` `files` list includes runtime sources, `bb-ui/`, `assets/`, `README.md`, `PLUGIN_OVERVIEW.md`, `LICENSE`, and excludes `dist/**/*.map`.
- `engines.bbPluginSdk` aligns with the verified `@get-bb/plugin-sdk` devDependency.

---

## 3. Tag & Publish

```sh
# 1. Bump "version" in <package>/package.json (and plugin.yaml for Hermes plugins)
# 2. Commit the version bump
git commit -m "chore(<id>): release vX.Y.Z"

# 3. Create an annotated tag and push
git tag -a "<id>/vX.Y.Z" -m "<id> vX.Y.Z"
git push origin main --follow-tags
```

For Hermes Desktop plugins, follow the additional upstream SHA-pinning PR workflow documented in [`harnesses/hermes/hermes-chatgpt-skin/CATALOG.md`](../harnesses/hermes/hermes-chatgpt-skin/CATALOG.md).

---

## 4. Note on Repository Rename (`euanguo-plugins` -> `agent-addons`)

GitHub automatically redirects HTTP and Git requests from `euanguo/euanguo-plugins` to `euanguo/agent-addons` as long as no new repository is created under the old name. Existing BB installs referencing the previous URL keep resolving transparently, while all new documentation, manifests, and `package.json` metadata point to `euanguo/agent-addons`.
