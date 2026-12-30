# Light Houses Grid

Standalone live market grid for Binance USD-M Futures. A PHP page serves the UI, while a Node.js worker loads historical klines, consumes live kline updates, calculates indicators, and serves snapshot and configuration APIs.

This project is independent of the legacy DB-backed grid in `../futures/`.

## Requirements

- Node.js 24 or later
- Apache with PHP enabled (for the browser page)
- Outbound network access to Binance REST and WebSocket endpoints

The Node worker has no npm dependencies, so `npm install` is not required.

## Run Locally

1. Start Apache (for example, through XAMPP).
2. Start the worker in a terminal and leave it running:

   ```bash
   cd /opt/lampp/htdocs/light-houses-grid
   npm run light-houses-grid
   ```

3. Open the page:

   <http://localhost/light-houses-grid/light_houses_grid_native.php>

The worker listens on port `8787` by default. Check its health at <http://127.0.0.1:8787/health>. Stop it with `Ctrl+C`.

If port `8787` is already in use, another worker may still be running. Stop that process before starting another instance; the app uses a single worker and local in-memory state.

## Configuration

The UI lets you add or remove symbols and timeframes. Changes are persisted in [`data/light_houses_grid.config.json`](./data/light_houses_grid.config.json). Keep this file writable by the worker and preserve it when updating or deploying the app.

The worker supports these environment variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `LH_GRID_HOST` | `0.0.0.0` | Host address the worker binds to |
| `LH_GRID_PORT` | `8787` | Worker HTTP and WebSocket port |
| `LH_GRID_CONFIG` | `data/light_houses_grid.config.json` in this project | Config file path |
| `LH_GRID_BINANCE_REST_URL` | Binance USD-M Futures klines endpoint | Historical candle source |
| `LH_GRID_BINANCE_WS_URL` | Binance USD-M Futures market stream base | Live candle stream source |

The PHP page uses `LH_GRID_PUBLIC_HOST` and `LH_GRID_PUBLIC_PORT` to construct the browser API/WebSocket URLs. The port defaults to `8787`; the host defaults to the host used to load the PHP page.

## Project Files

- [`light_houses_grid_native.php`](./light_houses_grid_native.php) — page shell
- [`assets/js/light_houses_grid_native.js`](./assets/js/light_houses_grid_native.js) — browser UI, API client, and WebSocket/polling behavior
- [`assets/css/light_houses_grid_native.css`](./assets/css/light_houses_grid_native.css) — page styles
- [`node/light_houses_grid_server.mjs`](./node/light_houses_grid_server.mjs) — Binance ingestion, calculations, HTTP and WebSocket server
- [`data/light_houses_grid.config.json`](./data/light_houses_grid.config.json) — persisted symbols and timeframes
- [`NATIVE_GRID_TECHNICAL_DESIGN.md`](./NATIVE_GRID_TECHNICAL_DESIGN.md) — architecture, API contract, formulas, and deployment analysis
- [`AGENTS.md`](./AGENTS.md) — project-specific agent instructions
- [`PLAN.md`](./PLAN.md) — current state and prioritized follow-up

## Security and Deployment

The worker's config-changing endpoints do not have authentication or authorization, and the worker does not provide TLS. Keep the app on a trusted network for local/private use. Before public exposure, add access controls and put it behind a TLS-terminating reverse proxy. See the technical design for deployment and scalability considerations.
