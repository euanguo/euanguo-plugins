# Releasing Antigravity Pro

This plugin is distributed directly from the public GitHub repository `euanguo/euanguo-plugins` under `plugins/antigravity-pro` (self-discovered by the BB Community catalog via the `bb-plugin` repository topic and `antigravity-pro/vX.Y.Z` tags).

## 1. Local verification before tagging

```sh
npm ci --ignore-scripts
npm run check
npm test
npm run build
bb plugin publish --check
```

Run `node ../../scripts/check-sanitization.mjs` from the repository root before every commit or push to verify zero private host paths, tokens, or internal identifiers exist in tracked files or screenshots.

## 2. Tagging a release

1. Bump `version` in `package.json` and `package-lock.json`.
2. Verify `bb plugin publish --check` passes with 0 errors.
3. Commit and tag with the matching subdirectory/plugin prefix:

```sh
git tag -a antigravity-pro/vX.Y.Z -m "Release antigravity-pro vX.Y.Z"
git push origin HEAD antigravity-pro/vX.Y.Z
```

Do not retag an existing released tag; ship subsequent fixes under a new version.

## 3. Privacy gate

Review [SECURITY.md](../SECURITY.md#public-contribution-and-release-checks) and inspect every screenshot in `docs/media/` before committing. Never bundle source maps, runtime logs, or private session data.
