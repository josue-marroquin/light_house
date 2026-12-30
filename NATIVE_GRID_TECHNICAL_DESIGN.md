# Native Grid Technical Design

## Purpose

This document describes the standalone native Light Houses Grid project in `light-houses-grid/` and analyzes its technical behavior, operating requirements, scalability constraints, and cloud deployment implications.

The project is kept separate from the legacy DB-backed grid in `futures/`. Its page, assets, worker, mutable config, and this design document live together in `light-houses-grid/`.

The intent is to support:

- Technical feasibility review
- Workflow analysis
- Bandwidth and performance analysis
- AWS deployment decision-making
- Rough cost estimation

## Scope

This document covers the native grid implementation only:

- View: `light_houses_grid_native.php`
- Frontend: `assets/js/light_houses_grid_native.js`
- Styles: `assets/css/light_houses_grid_native.css`
- Backend worker: `node/light_houses_grid_server.mjs`
- Persisted runtime config: `data/light_houses_grid.config.json`

It does not cover the legacy DB-backed grid except where useful for comparison.

## Executive Summary

The native grid is a standalone project with a PHP page and a single-process Node.js service that:

1. Loads historical Binance USD-M Futures klines for each configured symbol and timeframe.
2. Subscribes to Binance market-stream websocket kline updates for every symbol-timeframe pair.
3. Recomputes indicators in memory on every inbound kline event.
4. Rebuilds a full JSON snapshot of the entire board.
5. Broadcasts that full snapshot to every connected browser websocket client.
6. Exposes HTTP endpoints for snapshot reads and runtime symbol/timeframe changes.

This design is simple and works well for a small number of symbols and a small number of viewers. However, in its current form it is primarily constrained by outbound bandwidth and repeated full-snapshot broadcasts, not by storage.

The most important architectural conclusion is:

- The current design is suitable for local use, private internal use, or a very small cloud deployment.
- It is not cost-efficient at larger scale unless update throttling and delta broadcasts are introduced.

## Functional Requirements

The native grid currently supports:

- Live kline ingestion from Binance USD-M Futures
- Configurable symbol list
- Configurable timeframe list
- In-memory indicator computation
- Live websocket broadcast to browsers
- HTTP fallback polling in the browser
- Persistence of symbol/timeframe config in a local JSON file

Current frontend metrics rendered per symbol/timeframe:

- RSI
- VI Gap %
- Close vs Bollinger Bands

## Current Runtime Architecture

### High-Level Flow

```text
Browser
  -> HTTP GET /api/light-houses-grid
  -> WebSocket /ws/light-houses-grid
  -> POST/DELETE config endpoints

Node worker
  -> REST seed from Binance /fapi/v1/klines
  -> WebSocket subscribe to Binance /market stream
  -> In-memory candle store
  -> Indicator calculations
  -> Full snapshot broadcast to browser clients

Local file
  -> data/light_houses_grid.config.json
```

### Main Components

#### 1. PHP View

`light_houses_grid_native.php` is a thin shell that:

- Renders the page structure
- Injects the local backend API base URL
- Injects the local backend websocket URL
- Loads the frontend JS and CSS

#### 2. Browser Client

`assets/js/light_houses_grid_native.js` is responsible for:

- Fetching initial snapshot via HTTP
- Connecting to the local websocket feed
- Rendering cards dynamically by timeframe
- Detecting updates for visual flash effects
- Managing add/remove forms for symbols and timeframes
- Falling back to 5-second HTTP polling if websocket connectivity fails

#### 3. Node Worker

`node/light_houses_grid_server.mjs` is the real application core.

Responsibilities:

- HTTP server
- Manual websocket upgrade handling for browser clients
- Binance REST historical backfill
- Binance websocket market stream consumption
- In-memory candle storage
- Indicator computation
- Config persistence
- Snapshot building and full-board rebroadcast

#### 4. Local Config File

`data/light_houses_grid.config.json` stores:

- `symbols`
- `timeframes`

This file is mutable at runtime by HTTP endpoints.

## External Dependencies

### Binance

The worker depends on Binance USD-M Futures for both:

- Historical seed data
- Live market updates

Current upstream endpoints:

- REST: `https://fapi.binance.com/fapi/v1/klines`
- WebSocket market streams: `wss://fstream.binance.com/market/stream?streams=...`

Binance documents that kline market-stream updates are pushed every `250ms` if there is activity for the current candle.

## Indicator Configuration

The native worker is now aligned with the Python bot settings provided by the user.

### Kline History

- REST history limit: `200`
- In-memory retention per symbol-timeframe: `240` candles

### RSI

Source file:

- `node/light_houses_grid_server.mjs`

Configuration:

- Period: `14`
- Source: `close`
- Smoothing: exponential smoothing equivalent to:
  `ewm(alpha = 1 / period, adjust = False)`

### Vortex / VI Gap

Configuration:

- Period: `21`
- Uses `high`, `low`, `close`
- VI gap percent formula:
  `(vi_plus - vi_minus) / ((vi_plus + vi_minus) / 2) * 100`

### Bollinger Bands

Configuration:

- Period: `20`
- Multiplier: `2`
- Source: `close`
- Standard deviation: population stddev equivalent to `ddof = 0`

### Defined But Not Rendered

The worker also defines:

- `SMA_PERIOD = 59`

But SMA is not currently rendered in the native frontend.

## Browser/API Contract

### HTTP Endpoints

The worker currently exposes:

- `GET /health`
- `GET /api/light-houses-grid`
- `GET /api/light-houses-grid/config`
- `POST /api/light-houses-grid/symbols`
- `DELETE /api/light-houses-grid/symbols/:symbol`
- `POST /api/light-houses-grid/timeframes`
- `DELETE /api/light-houses-grid/timeframes/:timeframe`

### WebSocket Endpoint

- `GET /ws/light-houses-grid` via upgrade

### Snapshot Shape

The worker publishes a full snapshot containing:

- `status`
- `count`
- `generated_at`
- `feed_status`
- `feed_message`
- `config`
- `supported_timeframes`
- `timeframes`
- `rows`

Each row includes:

- `id`
- `symbol`
- `last_price`
- `metrics[timeframe]`

Each metric includes:

- `open_time`
- `close`
- `close_raw`
- `rsi_raw`
- `rsi_class`
- `vi_gap_pct_raw`
- `vi_gap_pct_class`
- `bands`
- `signature`

## Workflow Analysis

### Startup Workflow

1. Worker loads local config JSON.
2. Worker seeds historical klines from Binance REST for each symbol-timeframe pair.
3. Worker builds an initial snapshot.
4. Worker opens one combined Binance market-stream websocket.
5. Worker begins receiving kline updates.
6. Worker recomputes indicators and broadcasts updates.

### Update Workflow

For each inbound Binance kline message:

1. Parse message
2. Update the relevant candle in memory
3. Rebuild indicators for the relevant symbol-timeframe
4. Rebuild the entire board snapshot
5. Serialize the entire snapshot to JSON
6. Broadcast the entire snapshot to every connected client

Important consequence:

- A single kline update for one symbol/timeframe causes a full-board recomputation and full-board rebroadcast.

### Config Change Workflow

When the user adds or removes a symbol/timeframe:

1. Browser posts to local API
2. Worker updates local config JSON
3. Worker tears down the current Binance feed
4. Worker reloads history for the new symbol/timeframe set
5. Worker reconnects Binance websocket with the new stream set
6. Worker resumes broadcasting

## State Management

The worker is stateful.

State held in memory:

- Config
- Candle arrays per symbol-timeframe
- Browser websocket connections
- Current feed status
- Current serialized snapshot

State persisted locally:

- `data/light_houses_grid.config.json`

Implications:

- The app is not currently stateless.
- Horizontal scaling is not safe without redesign.
- Running multiple worker replicas would fragment config and websocket state.

## Security Review

Current security posture is acceptable for local/private use only.

### Current Risks

- No authentication on config-changing endpoints
- No authorization model
- `Access-Control-Allow-Origin: *`
- No rate limiting
- No CSRF protection
- No TLS termination in the Node process
- Local JSON file is writable by the app at runtime

### Deployment Implication

Before public cloud exposure, at minimum add:

- Authentication for config writes
- Reverse proxy TLS
- IP restrictions or private network access if internal-only
- Request logging and rate limiting

## Operational Requirements

### Runtime

- Node.js 24+
- Stable outbound internet access to Binance REST and websocket endpoints
- One long-running process
- Ability to write to `data/light_houses_grid.config.json`

### Network

The worker requires outbound access to:

- `https://fapi.binance.com`
- `wss://fstream.binance.com`

The worker exposes inbound local/public services on:

- HTTP API port
- Browser websocket upgrade port

### Process Management

Recommended in production:

- `systemd`, `pm2`, or ECS service supervision
- Automatic restart on crash
- Log rotation
- Health checks

### Reverse Proxy

Recommended if internet-facing:

- Nginx or ALB for TLS termination
- Optional websocket proxying
- Header normalization

## Scalability Characteristics

### Compute

Per inbound message, the worker performs:

- One candle upsert
- Indicator recalculation
- Full snapshot serialization
- Broadcast to all clients

This is inexpensive at small scale but grows quickly because the full snapshot is rebuilt and retransmitted for every update.

### Memory

Memory use is modest for small-to-medium symbol counts.

Stored candle count is approximately:

`symbols * timeframes * 240`

Example:

- 20 symbols
- 3 timeframes
- 240 candles

Total candles stored:

- `20 * 3 * 240 = 14,400 candles`

This is small enough for a single Node process. Memory is not the primary bottleneck.

### Primary Bottleneck

The primary bottleneck is outbound network egress, followed by repeated JSON serialization and broadcast fan-out.

## Bandwidth Analysis

### Binance Inbound Stream Count

The worker subscribes to:

`number_of_symbols * number_of_timeframes`

Example configurations:

- 2 symbols x 3 timeframes = 6 streams
- 3 symbols x 3 timeframes = 9 streams
- 20 symbols x 3 timeframes = 60 streams

### Binance Inbound Update Rate

Binance documents kline update speed as `250ms`, which is up to:

- `4 updates/second/stream`

Upper-bound inbound event rate:

`streams * 4`

Examples:

- 6 streams -> up to 24 updates/s
- 9 streams -> up to 36 updates/s
- 60 streams -> up to 240 updates/s

This is an upper bound, not a guarantee. Low-liquidity symbols may update less frequently.

### Current Measured Snapshot Size

Measured from the running local worker:

- Full JSON snapshot size: about `8,075 bytes`

Important note:

- That measured snapshot was taken from a live worker with `3 symbols` and `3 timeframes`.
- Snapshot size scales roughly linearly with rows and timeframe metrics.

### Current Broadcast Model

The worker broadcasts the full snapshot to every browser client for every inbound Binance message.

This makes outbound traffic approximately:

`snapshot_size * inbound_update_rate * connected_clients`

### Example 1: Current-like 3 Symbols x 3 Timeframes

Assumptions:

- 3 symbols
- 3 timeframes
- 9 Binance streams
- 36 updates/s upper bound
- 8,075-byte snapshot
- 1 connected browser

Approximate browser egress:

- `8,075 * 36 = 290,700 bytes/s`
- about `0.291 MB/s`
- about `25.1 GB/day`
- about `753 GB/month`

With 5 connected browsers:

- about `3.77 TB/month`

### Example 2: 20 Symbols x 3 Timeframes

Using rough linear extrapolation from the current snapshot:

- Approximate snapshot size: about `54 KB`
- Streams: `60`
- Upper bound: `240 updates/s`

Approximate browser egress for one client:

- `~54 KB * 240 = ~12.9 MB/s`
- roughly `> 1 TB/day`

This configuration is not cost-efficient in the current architecture.

### Inbound Bandwidth vs Outbound Bandwidth

Inbound Binance traffic is usually much smaller than outbound browser traffic.

Why:

- Inbound messages are incremental per symbol-timeframe.
- Outbound messages are full-board snapshots to each client.

Conclusion:

- Cloud cost risk is driven much more by browser-facing egress than by Binance ingress.

## Cost Drivers

### Biggest Cost Drivers

1. Internet egress to browser clients
2. Load balancer processed bytes if using ALB
3. Always-on compute
4. Observability/storage overhead

### Not a Major Cost Driver

- Local config file storage
- Historical candle memory footprint
- Binance ingress itself

## AWS Deployment Options

### Option A: Single EC2 Instance + Reverse Proxy

Recommended for first cloud deployment if the app must remain close to current architecture.

Why it fits:

- Single-process stateful design
- Local config file persistence
- No need for horizontal scaling yet
- Lowest platform overhead

Recommended shape:

- One small Linux instance
- Nginx reverse proxy
- `systemd` or `pm2`
- TLS certificate
- Security group restricted to expected users

Pros:

- Lowest operational complexity
- Lowest fixed monthly platform overhead
- Easy filesystem persistence
- Easy debugging

Cons:

- Single-instance failure domain
- Manual patching and operations
- No built-in autoscaling

### Option B: ECS Fargate + ALB

Good only if managed operations matter more than cost.

Why it is less attractive right now:

- The service is stateful
- Local file config does not scale cleanly
- ALB adds fixed cost
- ALB processed-byte pricing rises with websocket traffic
- Fargate compute is usually more expensive than a small VM for always-on workloads

Pros:

- Managed compute lifecycle
- Easy rolling deploys
- Health-checked service model

Cons:

- Higher fixed cost
- ALB cost plus processed-byte cost
- Still needs redesign for multi-replica correctness

### Option C: App Runner / Lambda

Not recommended for the current design.

Reasons:

- Long-lived upstream and downstream websocket behavior
- Stateful in-memory candle storage
- Local mutable config file

## AWS Pricing Inputs Used

The following current public pricing references were used:

- EC2 billing is per second for Linux instances, and AWS provides 100 GB/month free data transfer out aggregated across services.
- Application Load Balancer example pricing shows:
  - `$0.0225/hour` fixed ALB charge
  - `$0.008/LCU-hour`
- Fargate Linux/ARM example pricing in `us-east-1` shows:
  - `$0.0000089944 per vCPU-second`
  - `$0.0000009889 per GB-second`

## Rough AWS Cost Estimates

These are rough architecture-level estimates, not a final AWS quote.

### 1. Fargate Always-On Compute Only

Using the published Linux/ARM Fargate rates in `us-east-1`:

#### Small task: 0.25 vCPU / 0.5 GB

Approximate monthly compute:

- CPU: about `$5.83`
- Memory: about `$1.28`
- Total: about `$7.11/month`

#### Medium task: 0.5 vCPU / 1 GB

Approximate monthly compute:

- CPU: about `$11.66`
- Memory: about `$2.56`
- Total: about `$14.22/month`

#### Larger task: 1 vCPU / 2 GB

Approximate monthly compute:

- CPU: about `$23.31`
- Memory: about `$5.13`
- Total: about `$28.44/month`

These figures exclude:

- ALB
- CloudWatch
- internet egress

### 2. ALB Fixed Monthly Baseline

Using the public ALB example pricing:

- Fixed ALB charge alone:
  - `$0.0225/hour`
  - about `$16.20/month`

ALB processed-byte LCUs add more cost on top of that.

### 3. ALB Approximation for the Current Broadcast Model

Using the current-like scenario:

- about `25.1 GB/day`
- about `1.05 GB/hour`

Since AWS documents 1 LCU as `1 GB/hour` of processed bytes for EC2 targets, that is roughly:

- about `1.05 LCU/hour`
- LCU cost: `1.05 * $0.008 = $0.0084/hour`
- about `$6.05/month` in byte-driven ALB LCU cost

Plus the ALB fixed charge:

- about `$22.25/month`

This is for roughly one highly active client in the current measured shape.

### 4. Internet Egress

AWS documents:

- First `100 GB/month` internet egress is free, aggregated across AWS services.

The exact paid egress rate is region- and tier-dependent and should be confirmed in AWS Pricing Calculator before budgeting.

However, the architectural takeaway is clear:

- For this app, browser egress can dominate compute cost very quickly.

If the app pushes roughly `753 GB/month` to one client, even modest paid egress rates can easily exceed the monthly compute charge.

### Practical Cost Conclusion

For the current architecture:

- A small EC2 deployment is likely the cheapest production option.
- Fargate + ALB is operationally cleaner but may become disproportionately expensive because of fixed ALB cost plus websocket byte processing.
- If the app will have multiple active viewers or larger symbol lists, network cost and architecture inefficiency will likely outweigh compute cost.

## Technical Risks

### Risk 1: Full-Snapshot Broadcast Amplification

Severity: High

- Every inbound kline event causes a full-board rebroadcast.
- Costs and load grow with:
  - symbols
  - timeframes
  - active viewers

### Risk 2: No Multi-Instance Safety

Severity: High

- Local file config
- In-memory state
- No shared state or coordination

### Risk 3: Unprotected Write Endpoints

Severity: High if public

- Anyone with access could modify runtime config.

### Risk 4: No Output Compression or Throttling

Severity: Medium to High

- Full JSON snapshots are sent repeatedly without compression.

## Recommendations Before Cloud Deployment

### Minimum Changes

These should be considered before public or semi-public AWS deployment:

1. Add auth for symbol/timeframe mutation endpoints.
2. Put the service behind TLS.
3. Restrict access to trusted users or a VPN/private network.
4. Add structured logging and basic monitoring.
5. Restart the worker under a supervisor.

### Strongly Recommended Performance Changes

These have the highest ROI:

1. Throttle browser broadcasts.
   Example: max 1 update every 500ms or 1s per board.

2. Send delta updates instead of full snapshots.
   Example: only send the changed symbol + timeframe metric payload.

3. Decouple ingestion from presentation.
   Example:
   - ingest process
   - state store
   - presentation websocket service

4. Add optional viewer-side polling mode for low-priority consumers.

5. Consider per-client subscriptions.
   Example:
   - only selected symbols
   - only selected timeframes

### If Multi-Instance Deployment Is Needed Later

Redesign would likely require:

- Shared config store such as DynamoDB or RDS
- Shared live state or event bus
- Redis/ElastiCache or another pub/sub layer
- Stateless frontend broadcaster instances

## Recommended AWS Deployment Strategy

### Recommendation for Initial Cloud Trial

Use:

- One small EC2 instance
- Nginx
- `systemd` or `pm2`
- CloudWatch agent or lightweight log shipping

Reason:

- Cheapest path for a stateful, single-process websocket app
- Avoids ALB fixed cost and LCU byte amplification
- Matches the current architecture with minimal redesign

### Recommendation if the App Must Scale

Do not scale the current design directly.

First implement:

- throttled updates
- delta broadcasts
- auth
- shared state strategy

Then reassess ECS/Fargate or another managed platform.

## Decision Guidance

### Worth Deploying As-Is?

Yes, if:

- user count is very small
- symbol count stays low
- deployment is private/internal
- operational simplicity is more important than scale

No, if:

- many viewers will watch simultaneously
- symbol count may grow substantially
- bandwidth cost sensitivity is high
- public internet exposure is required without auth changes

## Source References

Official Binance docs:

- https://developers.binance.com/legacy-docs/derivatives/usds-margined-futures/websocket-market-streams/Kline-Candlestick-Streams

Official AWS docs:

- https://aws.amazon.com/ec2/pricing/on-demand/
- https://aws.amazon.com/elasticloadbalancing/pricing/
- https://aws.amazon.com/fargate/pricing/

## Appendix: Current Native Grid Defaults

Current local defaults in the code:

- Symbols:
  - `BTCUSDT`
  - `ETHUSDT`
- Timeframes:
  - `15m`
  - `1h`
  - `4h`
- Browser polling fallback:
  - `5000ms`
- Reconnect interval:
  - `3000ms`

## Appendix: Key Technical Findings

If a short summary is needed for an architecture review, use this:

- The app is stateful.
- The app is simple to run on one machine.
- The app recalculates and rebroadcasts too much.
- Outbound browser traffic is the main scaling problem.
- Compute cost is usually not the first issue.
- EC2 is the most sensible first AWS target.
- Fargate + ALB is possible but likely not cost-efficient yet.
