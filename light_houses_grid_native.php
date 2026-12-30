<?php
function light_houses_grid_public_host() {
    $configuredHost = getenv("LH_GRID_PUBLIC_HOST");
    if ($configuredHost !== false && trim($configuredHost) !== "") {
        return trim($configuredHost);
    }

    $requestHost = $_SERVER["HTTP_HOST"] ?? "127.0.0.1";
    $requestHost = trim($requestHost);

    if (preg_match("/^\\[(.+)\\](?::\\d+)?$/", $requestHost, $matches)) {
        return "[" . $matches[1] . "]";
    }

    return preg_replace("/:\\d+$/", "", $requestHost);
}

$lightHousesGridHost = light_houses_grid_public_host();
$lightHousesGridPort = getenv("LH_GRID_PUBLIC_PORT") ?: "8787";
$lightHousesGridApiBase = "http://{$lightHousesGridHost}:{$lightHousesGridPort}/api/light-houses-grid";
$lightHousesGridWebsocketUrl = "ws://{$lightHousesGridHost}:{$lightHousesGridPort}/ws/light-houses-grid";
?>
<!DOCTYPE html>
<html lang="es">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Light Houses Grid Native</title>
    <link href="https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/css/bootstrap.min.css" rel="stylesheet">
    <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/bootstrap-icons@1.13.1/font/bootstrap-icons.min.css">
    <link href="assets/css/light_houses_grid_native.css" rel="stylesheet">
</head>
<body
    data-light-houses-grid-api-base="<?= htmlspecialchars($lightHousesGridApiBase, ENT_QUOTES, 'UTF-8') ?>"
    data-light-houses-grid-websocket-url="<?= htmlspecialchars($lightHousesGridWebsocketUrl, ENT_QUOTES, 'UTF-8') ?>"
>
    <div class="lh-board-shell">
        <header class="lh-board-hero">
            <div>
                <div class="lh-board-kicker">Native Kline Grid</div>
                <h1 class="lh-board-title"><i class="bi bi-grid-3x3-gap-fill"></i> Light Houses Grid Native</h1>
                <div class="lh-board-subtitle">Node.js consumes live klines, computes indicators, and updates each symbol board directly from the feed.</div>
            </div>
            <div class="lh-board-meta">
                <div id="lightHousesGridStatus" class="lh-board-status is-loading">Waiting for the Node worker...</div>
                <div class="lh-board-updated">Last update: <span id="lightHousesGridUpdatedAt">-</span></div>
                <div class="lh-board-helper">Worker command: <span>npm run light-houses-grid</span></div>
            </div>
        </header>

        <section class="lh-control-panel">
            <article class="lh-control-card">
                <div class="lh-control-heading">Symbols</div>
                <form id="lightHousesSymbolForm" class="lh-quick-form">
                    <input
                        id="lightHousesSymbolInput"
                        class="lh-quick-input"
                        type="text"
                        placeholder="Add symbol, ex. SOLUSDT"
                        autocomplete="off"
                    >
                    <button class="lh-quick-button" type="submit">Add</button>
                </form>
                <div id="lightHousesSymbolList" class="lh-chip-list"></div>
            </article>

            <article class="lh-control-card">
                <div class="lh-control-heading">Timeframes</div>
                <div class="dropdown lh-dropdown">
                    <button
                        id="lightHousesTimeframeDropdown"
                        class="lh-dropdown-button dropdown-toggle"
                        type="button"
                        data-bs-toggle="dropdown"
                        data-bs-auto-close="outside"
                        aria-expanded="false"
                    >
                        Loading timeframes...
                    </button>
                    <div id="lightHousesTimeframeMenu" class="dropdown-menu lh-dropdown-menu" aria-labelledby="lightHousesTimeframeDropdown">
                        <div class="lh-dropdown-empty">Waiting for supported timeframes...</div>
                    </div>
                </div>
                <div id="lightHousesTimeframeList" class="lh-chip-list"></div>
            </article>

            <article class="lh-control-card lh-control-card--meta">
                <div class="lh-control-heading">Live Config</div>
                <div id="lightHousesGridConfigMeta" class="lh-config-meta">Waiting for the live snapshot...</div>
                <div class="lh-config-note">Config changes are persisted in <span>data/light_houses_grid.config.json</span>.</div>
            </article>
        </section>

        <section id="lightHousesGridCards" class="lh-symbol-grid">
            <div class="lh-grid-empty">Loading signal grid...</div>
        </section>
    </div>

    <script src="https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/js/bootstrap.bundle.min.js"></script>
    <script src="assets/js/light_houses_grid_native.js"></script>
</body>
</html>
