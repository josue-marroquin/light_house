# Agent Instructions

## Project Scope

This is the standalone native Light Houses Grid application. It is separate from the legacy, DB-backed Light Houses pages in `../futures/`. Keep changes for this application in this project unless an explicitly requested integration requires otherwise.

## Spec-Driven Workflow

- Before changing behavior, read `NATIVE_GRID_TECHNICAL_DESIGN.md`; treat it as the specification for the current architecture, data flow, API, and indicator behavior.
- Make implementation follow the specification. If the requested behavior changes the spec, update the design document in the same change.
- This is a single-agent project: do the investigation, implementation, and verification directly; do not delegate work to other agents.
- Keep changes focused. Do not redesign the service or add dependencies without a requirement.

## Component Boundaries

- `light_houses_grid_native.php` is the PHP page shell and configures the browser's API and WebSocket URLs.
- `assets/js/light_houses_grid_native.js` owns browser fetching, WebSocket reconnects, fallback polling, controls, and rendering.
- `assets/css/light_houses_grid_native.css` owns page-specific presentation.
- `node/light_houses_grid_server.mjs` owns Binance ingestion, candle state, indicator calculations, HTTP/WebSocket APIs, and config persistence.
- `data/light_houses_grid.config.json` is mutable runtime state. Preserve a user's configured symbols and timeframes; do not replace it with defaults during routine changes.

Keep indicator math in the worker, not in PHP or browser code. When changing an API endpoint or payload field, update its worker and browser call sites together.

## Runtime and Validation

- The worker requires Node.js 24+ and has no npm dependencies.
- Start it from this project directory with `npm run light-houses-grid`; the default worker port is `8787`.
- The PHP page is served by Apache from the `htdocs` document root.
- For code changes, run the narrowest relevant checks. At minimum, use `node --check` for changed JavaScript modules and `php -l` for changed PHP when the PHP CLI is available.
- Live feed behavior depends on Binance network access; do not treat an unavailable upstream feed as a syntax or type-check failure.

## Working Rules

- Preserve the documented payload contract and default config unless the specification is intentionally updated.
- Surface operational and validation failures clearly; do not hide them behind success-shaped fallbacks.
- Do not alter the legacy DB-backed grid or its services as part of native-grid work.
