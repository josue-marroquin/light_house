# Light Houses Grid Plan

## Project Goal

Maintain the native Light Houses Grid as a standalone PHP and Node.js application. It loads Binance USD-M Futures klines, computes indicators in the Node worker, and renders live metrics in a browser. The current system specification is [NATIVE_GRID_TECHNICAL_DESIGN.md](./NATIVE_GRID_TECHNICAL_DESIGN.md).

## Current State

- **Implemented:** PHP page, browser assets, Node worker, and persistent symbol/timeframe config are colocated in this project.
- **Implemented:** Binance REST history seeding and market-stream WebSocket ingestion.
- **Implemented:** RSI, Vortex gap, and Bollinger Band metrics; browser WebSocket updates with HTTP polling fallback.
- **Implemented:** HTTP endpoints for snapshots, health, and runtime symbol/timeframe changes.
- **Runtime:** Start the worker here with `npm run light-houses-grid`. Apache serves `light_houses_grid_native.php` from the `htdocs` document root.
- **Config:** `data/light_houses_grid.config.json` persists symbols and timeframes.
- **Not implemented:** Authentication or authorization for config writes, rate limiting, CSRF protection, or built-in TLS.

## Requirements to Preserve

1. Keep this application independent from the DB-backed grid in `../futures/`.
2. Keep live data ingestion and indicator calculations in the Node worker.
3. Keep browser rendering and controls compatible with the worker's documented snapshot and endpoint contracts.
4. Persist user config changes without silently resetting configured symbols or timeframes.
5. Keep the worker dependency-free unless a concrete requirement justifies a dependency.
6. Update the technical design when changing behavior, APIs, formulas, or deployment assumptions.

## Prioritized Follow-Up

These are recommendations, not active implementation tasks:

1. **Before public exposure:** add authentication/authorization for config changes, restrict access, and provide TLS through a reverse proxy.
2. **Before scaling viewers or symbols:** measure actual traffic, then consider throttled broadcasts and delta updates to reduce full-snapshot egress.
3. **For production operations:** run under a process supervisor and add structured logs, monitoring, and health checks.

Do not implement these items without a specific request and scope.
