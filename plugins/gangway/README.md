# Gangway

Multi-machine repository topology, adaptive incremental sync, and zero-GitHub migration plugin for [BB](https://getbb.app).

> Status: **Active BB plugin** under `plugins/gangway/`, indexed in [`.bb/plugins.json`](../../.bb/plugins.json).

## Overview & Architecture

- User-facing overview: [`PLUGIN_OVERVIEW.md`](PLUGIN_OVERVIEW.md)
- Architecture, RPC contracts (13 UI RPC, 20 Host RPC, 5 ACI tools, 10 CLI subcommands), and safety invariants: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)

## Development

```sh
npm install
npm run check      # typecheck && test && build
npm run dev        # bb plugin dev .
npm run clean      # rm -rf dist
```

Sync mirrored `@bb-ui/*` primitives from the repository root:

```sh
npm run sync:bb-ui
```

## License

MIT — see [`LICENSE`](LICENSE).
