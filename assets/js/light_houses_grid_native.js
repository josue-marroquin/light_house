document.addEventListener('DOMContentLoaded', function () {
    const refreshMs = 5000;
    const reconnectMs = 3000;
    const tooltipSelector = '[data-bs-toggle="tooltip"]';
    const body = document.body;
    const apiBase = body.dataset.lightHousesGridApiBase || 'http://127.0.0.1:8787/api/light-houses-grid';
    const websocketUrl = body.dataset.lightHousesGridWebsocketUrl || 'ws://127.0.0.1:8787/ws/light-houses-grid';
    const cardsElement = document.getElementById('lightHousesGridCards');
    const statusElement = document.getElementById('lightHousesGridStatus');
    const updatedAtElement = document.getElementById('lightHousesGridUpdatedAt');
    const configMetaElement = document.getElementById('lightHousesGridConfigMeta');
    const symbolForm = document.getElementById('lightHousesSymbolForm');
    const symbolInput = document.getElementById('lightHousesSymbolInput');
    const symbolList = document.getElementById('lightHousesSymbolList');
    const timeframeDropdown = document.getElementById('lightHousesTimeframeDropdown');
    const timeframeMenu = document.getElementById('lightHousesTimeframeMenu');
    const timeframeList = document.getElementById('lightHousesTimeframeList');
    let previousRowsBySymbol = {};
    let socket = null;
    let pollingTimer = null;
    let reconnectTimer = null;
    let hasLiveFeed = false;

    function escapeHtml(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function formatRsiValue(value) {
        return Number.isFinite(value) ? value.toFixed(2) : '-';
    }

    function formatGapValue(value) {
        return Number.isFinite(value) ? String(Math.round(value)) : '-';
    }

    function formatBandPositionValue(bands) {
        if (!bands || bands.position_pct == null || bands.position_pct === '') {
            return '-';
        }

        return `${Number(bands.position_pct).toFixed(2)}%`;
    }

    function buildBandTooltip(bands) {
        if (!bands || bands.position_pct == null || bands.position_pct === '') {
            return 'Band data unavailable';
        }

        return `Close: ${bands.close} | Lower: ${bands.lower} | Mid: ${bands.mid} | Upper: ${bands.upper} | Position: ${Number(bands.position_pct).toFixed(2)}%`;
    }

    function getBandStateClass(bands) {
        if (!bands || bands.position_pct == null || bands.position_pct === '') {
            return 'is-empty';
        }

        const position = Math.max(0, Math.min(100, Number(bands.position_pct)));

        if (bands.status === 'above') {
            return 'is-above';
        }
        if (bands.status === 'below') {
            return 'is-below';
        }
        if (position >= 80) {
            return 'is-near-upper';
        }
        if (position <= 20) {
            return 'is-near-lower';
        }

        return 'is-neutral';
    }

    function disposeTooltips() {
        if (!window.bootstrap || !window.bootstrap.Tooltip) {
            return;
        }

        document.querySelectorAll(tooltipSelector).forEach(function (element) {
            const instance = window.bootstrap.Tooltip.getInstance(element);
            if (instance) {
                instance.dispose();
            }
        });
    }

    function activateTooltips() {
        if (!window.bootstrap || !window.bootstrap.Tooltip) {
            return;
        }

        document.querySelectorAll(tooltipSelector).forEach(function (element) {
            new window.bootstrap.Tooltip(element, { trigger: 'hover focus' });
        });
    }

    function buildSnapshot(rows) {
        const snapshot = {};

        rows.forEach(function (row) {
            if (row && row.symbol) {
                snapshot[row.symbol] = row;
            }
        });

        return snapshot;
    }

    function hasFieldUpdate(previousMetric, metric, valueKey, classKey) {
        if (!previousMetric && !metric) {
            return false;
        }

        const previousValue = previousMetric ? previousMetric[valueKey] : null;
        const nextValue = metric ? metric[valueKey] : null;
        if (previousValue !== nextValue) {
            return true;
        }

        if (!classKey) {
            return false;
        }

        const previousClass = previousMetric ? previousMetric[classKey] : '';
        const nextClass = metric ? metric[classKey] : '';
        return previousClass !== nextClass;
    }

    function getCardUpdates(row, timeframes) {
        const previousRow = previousRowsBySymbol[row.symbol];
        const hasPreviousRows = Object.keys(previousRowsBySymbol).length > 0;
        const updates = {};
        let hasAnyUpdates = false;

        timeframes.forEach(function (timeframe) {
            const key = timeframe.key;
            const previousMetric = previousRow && previousRow.metrics ? previousRow.metrics[key] : null;
            const metric = row.metrics ? row.metrics[key] : null;
            const timeframeUpdates = {
                rsi: hasPreviousRows && hasFieldUpdate(previousMetric, metric, 'rsi_raw', 'rsi_class'),
                gap: hasPreviousRows && hasFieldUpdate(previousMetric, metric, 'vi_gap_pct_raw', 'vi_gap_pct_class'),
                band: hasPreviousRows && (((previousMetric && previousMetric.bands ? previousMetric.bands.signature : '') !== (metric && metric.bands ? metric.bands.signature : ''))),
            };

            timeframeUpdates.any = timeframeUpdates.rsi || timeframeUpdates.gap || timeframeUpdates.band;
            hasAnyUpdates = hasAnyUpdates || timeframeUpdates.any;
            updates[key] = timeframeUpdates;
        });

        updates.card = hasAnyUpdates;
        return updates;
    }

    function buildMetricCell(displayValue, classNames, isUpdated, tooltip) {
        const finalClasses = ['metric-cell'].concat(classNames || []);

        if (isUpdated) {
            finalClasses.push('is-updated');
        }

        const safeTooltip = tooltip
            ? ` data-bs-toggle="tooltip" data-bs-placement="top" data-bs-custom-class="grid-tooltip" data-bs-title="${escapeHtml(tooltip)}"`
            : '';

        return `<div class="${escapeHtml(finalClasses.join(' '))}"${safeTooltip}><span class="metric-value-text">${escapeHtml(displayValue)}</span></div>`;
    }

    function buildColumnHeader(timeframe) {
        return `
            <div class="matrix-col-head tf-${escapeHtml(timeframe.key.replace(/[^a-zA-Z0-9]/g, '-'))}">
                <div class="matrix-col-label">${escapeHtml(timeframe.label)}</div>
                <div class="matrix-col-time">${escapeHtml(timeframe.open_time || '-')}</div>
            </div>
        `;
    }

    function buildRowLabel(label) {
        return `<div class="matrix-row-label">${escapeHtml(label)}</div>`;
    }

    function buildCard(row, timeframes) {
        const updates = getCardUpdates(row, timeframes);
        const cardClass = row.symbol_class ? ' is-active' : '';
        const updatedClass = updates.card ? ' is-updated' : '';
        const columnCount = Math.max(timeframes.length, 1);

        const rsiCells = timeframes.map(function (timeframe) {
            const metric = row.metrics && row.metrics[timeframe.key] ? row.metrics[timeframe.key] : null;
            const timeframeUpdates = updates[timeframe.key] || {};
            return buildMetricCell(
                formatRsiValue(metric ? metric.rsi_raw : null),
                ['metric-rsi', metric && metric.rsi_class ? metric.rsi_class : ''],
                Boolean(timeframeUpdates.rsi)
            );
        }).join('');

        const gapCells = timeframes.map(function (timeframe) {
            const metric = row.metrics && row.metrics[timeframe.key] ? row.metrics[timeframe.key] : null;
            const timeframeUpdates = updates[timeframe.key] || {};
            return buildMetricCell(
                formatGapValue(metric ? metric.vi_gap_pct_raw : null),
                ['metric-gap', metric && metric.vi_gap_pct_class ? metric.vi_gap_pct_class : ''],
                Boolean(timeframeUpdates.gap)
            );
        }).join('');

        const bandCells = timeframes.map(function (timeframe) {
            const metric = row.metrics && row.metrics[timeframe.key] ? row.metrics[timeframe.key] : null;
            const timeframeUpdates = updates[timeframe.key] || {};
            return buildMetricCell(
                formatBandPositionValue(metric ? metric.bands : null),
                ['metric-band', getBandStateClass(metric ? metric.bands : null)],
                Boolean(timeframeUpdates.band),
                buildBandTooltip(metric ? metric.bands : null)
            );
        }).join('');

        return `
            <article class="lh-symbol-card${cardClass}${updatedClass}">
                <div class="lh-symbol-card-header">
                    <div class="lh-symbol-order">${escapeHtml(row.id)}</div>
                    <div class="lh-symbol-title">${escapeHtml(row.symbol)}</div>
                    <div class="lh-symbol-close">${escapeHtml(row.last_price || '-')}</div>
                </div>
                <div class="lh-symbol-matrix-wrap">
                    <div class="lh-symbol-matrix" style="--lh-timeframe-count: ${columnCount};">
                        <div class="matrix-corner"></div>
                        ${timeframes.map(buildColumnHeader).join('')}
                        ${buildRowLabel('RSI')}
                        ${rsiCells}
                        ${buildRowLabel('VI Gap')}
                        ${gapCells}
                        ${buildRowLabel('BB%')}
                        ${bandCells}
                    </div>
                </div>
            </article>
        `;
    }

    function renderEmpty(message, className) {
        const safeClass = className ? ` ${className}` : '';
        disposeTooltips();
        cardsElement.innerHTML = `<div class="lh-grid-empty${safeClass}">${escapeHtml(message)}</div>`;
    }

    function renderCards(rows, timeframes) {
        if (!Array.isArray(rows) || rows.length === 0) {
            renderEmpty('No signal boards available.', 'is-error');
            return;
        }

        disposeTooltips();
        cardsElement.innerHTML = rows.map(function (row) {
            return buildCard(row, timeframes);
        }).join('');
        activateTooltips();
        previousRowsBySymbol = buildSnapshot(rows);
    }

    function setStatus(message, statusClass) {
        statusElement.classList.remove('is-loading', 'is-ok', 'is-error');
        if (statusClass) {
            statusElement.classList.add(statusClass);
        }
        statusElement.textContent = message;
    }

    function getStatusClass(feedStatus) {
        if (feedStatus === 'live') {
            return 'is-ok';
        }
        if (feedStatus === 'error' || feedStatus === 'degraded') {
            return 'is-error';
        }
        return 'is-loading';
    }

    function renderConfig(payload) {
        const symbols = payload && payload.config && Array.isArray(payload.config.symbols) ? payload.config.symbols : [];
        const timeframes = payload && payload.config && Array.isArray(payload.config.timeframes) ? payload.config.timeframes : [];
        const supportedTimeframes = payload && Array.isArray(payload.supported_timeframes) ? payload.supported_timeframes : [];
        const activeTimeframes = new Set(timeframes);

        configMetaElement.textContent = `Tracking ${symbols.length} symbol${symbols.length === 1 ? '' : 's'} across ${timeframes.length} timeframe${timeframes.length === 1 ? '' : 's'}.`;

        symbolList.innerHTML = symbols.map(function (symbol) {
            return `
                <div class="lh-chip">
                    <span>${escapeHtml(symbol)}</span>
                    <button type="button" data-remove-symbol="${escapeHtml(symbol)}" aria-label="Remove ${escapeHtml(symbol)}">
                        <i class="bi bi-x-lg"></i>
                    </button>
                </div>
            `;
        }).join('');

        timeframeList.innerHTML = timeframes.map(function (timeframe) {
            return `
                <div class="lh-chip lh-chip--timeframe">
                    <span>${escapeHtml(timeframe)}</span>
                    <button type="button" data-remove-timeframe="${escapeHtml(timeframe)}" aria-label="Remove ${escapeHtml(timeframe)}">
                        <i class="bi bi-x-lg"></i>
                    </button>
                </div>
            `;
        }).join('');

        timeframeDropdown.textContent = supportedTimeframes.length
            ? `Available timeframes (${timeframes.length} active)`
            : 'No timeframes available';

        timeframeMenu.innerHTML = supportedTimeframes.length
            ? supportedTimeframes.map(function (timeframe) {
                const isActive = activeTimeframes.has(timeframe);
                const itemClasses = ['dropdown-item', 'lh-dropdown-item'];

                if (isActive) {
                    itemClasses.push('is-active');
                }

                return `
                    <button
                        type="button"
                        class="${escapeHtml(itemClasses.join(' '))}"
                        data-add-timeframe="${escapeHtml(timeframe)}"
                        ${isActive ? 'disabled' : ''}
                    >
                        <span>${escapeHtml(timeframe)}</span>
                        <span class="lh-dropdown-badge">${isActive ? 'Added' : 'Available'}</span>
                    </button>
                `;
            }).join('')
            : '<div class="lh-dropdown-empty">No supported timeframes returned by the worker.</div>';
    }

    function applyPayload(response, sourceLabel) {
        if (!response || response.status !== 'ok' || !Array.isArray(response.rows) || !Array.isArray(response.timeframes)) {
            return false;
        }

        renderCards(response.rows, response.timeframes);
        renderConfig(response);
        updatedAtElement.textContent = response.generated_at || '-';

        const parts = [];
        if (sourceLabel) {
            parts.push(sourceLabel);
        }
        if (response.feed_message) {
            parts.push(response.feed_message);
        }
        parts.push(`${response.count || 0} symbols`);
        parts.push(`${response.timeframes.length} timeframes`);
        setStatus(parts.join(' | '), getStatusClass(response.feed_status));
        return true;
    }

    function normalizePayload(rawPayload) {
        let payload = rawPayload;

        if (typeof payload === 'string') {
            try {
                payload = JSON.parse(payload);
            } catch (error) {
                return null;
            }
        }

        if (payload && payload.status === 'ok' && Array.isArray(payload.rows)) {
            return payload;
        }

        return null;
    }

    function stopPolling() {
        if (pollingTimer) {
            window.clearInterval(pollingTimer);
            pollingTimer = null;
        }
    }

    function ensurePolling() {
        if (pollingTimer) {
            return;
        }

        pollingTimer = window.setInterval(function () {
            loadGrid('HTTP refresh');
        }, refreshMs);
    }

    function scheduleReconnect() {
        if (reconnectTimer) {
            return;
        }

        reconnectTimer = window.setTimeout(function () {
            reconnectTimer = null;
            connectWebSocket();
        }, reconnectMs);
    }

    async function loadGrid(sourceLabel) {
        setStatus(`${sourceLabel || 'HTTP refresh'} in progress...`, 'is-loading');

        try {
            const response = await fetch(apiBase, {
                method: 'GET',
                cache: 'no-store',
            });
            const payload = await response.json();

            if (!applyPayload(payload, sourceLabel || 'HTTP refresh')) {
                renderEmpty('Unable to load symbol boards.', 'is-error');
                setStatus('Refresh failed', 'is-error');
            }
        } catch (error) {
            renderEmpty('Error loading symbol boards.', 'is-error');
            setStatus('Refresh failed', 'is-error');
        }
    }

    async function requestConfigChange(method, path, body, pendingMessage) {
        setStatus(pendingMessage, 'is-loading');

        try {
            const response = await fetch(`${apiBase}${path}`, {
                method: method,
                headers: {
                    'Content-Type': 'application/json',
                },
                body: body ? JSON.stringify(body) : undefined,
            });
            const payload = await response.json();

            if (!response.ok || payload.status !== 'ok') {
                const message = payload && payload.message ? payload.message : 'Config update failed.';
                setStatus(message, 'is-error');
                return;
            }

            applyPayload(payload, 'Config update');
        } catch (error) {
            setStatus('Config update failed.', 'is-error');
        }
    }

    function connectWebSocket() {
        if (!websocketUrl || !window.WebSocket) {
            setStatus('Live feed unavailable. Using HTTP refresh.', 'is-loading');
            ensurePolling();
            return;
        }

        if (socket && (socket.readyState === window.WebSocket.OPEN || socket.readyState === window.WebSocket.CONNECTING)) {
            return;
        }

        setStatus('Connecting to live feed...', 'is-loading');
        socket = new window.WebSocket(websocketUrl);

        socket.addEventListener('open', function () {
            setStatus('Live feed connected. Waiting for broadcast...', 'is-loading');
            ensurePolling();
        });

        socket.addEventListener('message', function (event) {
            const payload = normalizePayload(event.data);

            if (!payload) {
                setStatus('Unsupported live payload. Using HTTP refresh.', 'is-error');
                if (!hasLiveFeed) {
                    loadGrid('HTTP refresh');
                }
                ensurePolling();
                return;
            }

            hasLiveFeed = true;
            stopPolling();
            applyPayload(payload, 'Live feed');
        });

        socket.addEventListener('error', function () {
            setStatus('Live feed error. Using HTTP refresh.', 'is-error');
            ensurePolling();
        });

        socket.addEventListener('close', function () {
            socket = null;
            hasLiveFeed = false;
            setStatus('Live feed disconnected. Reconnecting...', 'is-loading');
            loadGrid('HTTP refresh');
            ensurePolling();
            scheduleReconnect();
        });
    }

    symbolForm.addEventListener('submit', function (event) {
        event.preventDefault();
        const symbol = symbolInput.value.trim().toUpperCase();

        if (!symbol) {
            return;
        }

        symbolInput.value = '';
        requestConfigChange('POST', '/symbols', { symbol: symbol }, `Adding ${symbol}...`);
    });

    timeframeMenu.addEventListener('click', function (event) {
        const button = event.target.closest('button[data-add-timeframe]');
        if (!button || button.disabled) {
            return;
        }

        const timeframe = button.getAttribute('data-add-timeframe');
        if (!timeframe) {
            return;
        }

        requestConfigChange('POST', '/timeframes', { timeframe: timeframe }, `Adding ${timeframe}...`);
    });

    symbolList.addEventListener('click', function (event) {
        const button = event.target.closest('button[data-remove-symbol]');
        if (!button) {
            return;
        }

        const symbol = button.getAttribute('data-remove-symbol');
        if (!symbol) {
            return;
        }

        requestConfigChange('DELETE', `/symbols/${encodeURIComponent(symbol)}`, null, `Removing ${symbol}...`);
    });

    timeframeList.addEventListener('click', function (event) {
        const button = event.target.closest('button[data-remove-timeframe]');
        if (!button) {
            return;
        }

        const timeframe = button.getAttribute('data-remove-timeframe');
        if (!timeframe) {
            return;
        }

        requestConfigChange('DELETE', `/timeframes/${encodeURIComponent(timeframe)}`, null, `Removing ${timeframe}...`);
    });

    loadGrid('Initial load');
    ensurePolling();
    connectWebSocket();
});
