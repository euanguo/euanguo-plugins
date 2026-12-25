# bb-plugin-steward

Autonomous file-backed stewards for [BB](https://getbb.app).

## Commands

```sh
npm install
npm run check      # typecheck + biome lint + bb plugin build . + node --test
npm run doctor     # npx bb plugin doctor .
bb steward status  # inspect configured stewards
```

## Architecture & Overview

- [`PLUGIN_OVERVIEW.md`](PLUGIN_OVERVIEW.md) — High-level capabilities and Wave 1 summary
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — Schema, RPC contract, Steward Home, session lifecycle, and bundle hygiene invariants

## Attribution

Design inspiration acknowledged from `stablyai/orca`.

## License

MIT
