# Gangway (Lab Prototype)

Multi-machine repository topology, adaptive incremental sync, and zero-GitHub migration plugin for [BB](https://getbb.app).

> Status: **M0 skeleton** under `labs/gangway/`. Excluded from `.bb/plugins.json` and blocking CI until live multi-machine verification graduates it to `plugins/gangway/`.

## Architecture

See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the locked v3.0 architecture blueprint, frozen contracts, and M0–M6 delivery plan.

## Development

```sh
npm install
npm run check      # typecheck && test && build
npm run dev        # bb plugin dev .
npm run clean      # rm -rf dist
```

Sync mirrored `@bb-ui/*` primitives from the repository root:

```sh
node scripts/sync-bb-ui.mjs --sync-plugins --include-labs
```

## License

MIT — see [`LICENSE`](LICENSE).
