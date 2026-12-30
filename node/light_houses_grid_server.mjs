import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

const DEFAULT_HOST = process.env.LH_GRID_HOST || '0.0.0.0';
const DEFAULT_PORT = Number.parseInt(process.env.LH_GRID_PORT || '8787', 10);
const CONFIG_PATH = process.env.LH_GRID_CONFIG || path.join(projectRoot, 'data', 'light_houses_grid.config.json');
const BINANCE_REST_URL = process.env.LH_GRID_BINANCE_REST_URL || 'https://fapi.binance.com/fapi/v1/klines';
const BINANCE_WS_BASE = process.env.LH_GRID_BINANCE_WS_URL || 'wss://fstream.binance.com/market/stream?streams=';
/*
 * Native indicator calculation parameters.
 *
 * HISTORY_LIMIT controls how many historical candles are loaded from Binance
 * when the worker starts or when symbols/timeframes change. MAX_CANDLES is
 * the in-memory retention per symbol-timeframe after live updates arrive.
 *
 * RSI_PERIOD, VORTEX_PERIOD, BOLLINGER_PERIOD, and BOLLINGER_MULTIPLIER are
 * the indicator formula inputs. If a period is expanded, keep HISTORY_LIMIT
 * and MAX_CANDLES larger than the biggest required lookback. Vortex needs
 * period + 1 candles, Bollinger needs period candles, and RSI needs enough
 * candles to smooth reliably.
 *
 * SMA_PERIOD is currently defined for parity/future use, but it is not
 * rendered by the native grid at the moment.
 */
const HISTORY_LIMIT = 200;
const MAX_CANDLES = 240;
const RECONNECT_MS = 3000;
const RSI_PERIOD = 14;
const VORTEX_PERIOD = 21;
const SMA_PERIOD = 59;
const BOLLINGER_PERIOD = 59;
const BOLLINGER_MULTIPLIER = 2;
const DISPLAY_TIMEZONE = 'America/Guatemala';
const SUPPORTED_INTERVALS = [
    '1m',
    '3m',
    '5m',
    '15m',
    '30m',
    '1h',
    '2h',
    '4h',
    '6h',
    '8h',
    '12h',
    '1d',
    '3d',
    '1w',
    '1M',
];
const DEFAULT_CONFIG = {
    symbols: ['BTCUSDT', 'ETHUSDT'],
    timeframes: ['4h', '1h', '15m'],
};
const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const timeFormatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: DISPLAY_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
});
const dateTimeFormatter = new Intl.DateTimeFormat('sv-SE', {
    timeZone: DISPLAY_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
});

const state = {
    config: {
        symbols: [...DEFAULT_CONFIG.symbols],
        timeframes: [...DEFAULT_CONFIG.timeframes],
    },
    series: new Map(),
    clients: new Set(),
    marketSocket: null,
    reconnectTimer: null,
    refreshChain: Promise.resolve(),
    feedVersion: 0,
    feedStatus: 'idle',
    feedMessage: 'Waiting for startup.',
    snapshot: null,
};

function getCorsHeaders() {
    return {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
    };
}

function sendJson(response, statusCode, payload) {
    response.writeHead(statusCode, {
        'Content-Type': 'application/json; charset=UTF-8',
        ...getCorsHeaders(),
    });
    response.end(JSON.stringify(payload));
}

function sendNoContent(response) {
    response.writeHead(204, getCorsHeaders());
    response.end();
}

function normalizeSymbol(symbol) {
    return String(symbol || '')
        .trim()
        .toUpperCase();
}

function normalizeTimeframe(timeframe) {
    return String(timeframe || '').trim();
}

function isValidSymbol(symbol) {
    return /^[A-Z0-9]{2,20}$/.test(symbol);
}

function isValidTimeframe(timeframe) {
    return SUPPORTED_INTERVALS.includes(timeframe);
}

function timeframeToMinutes(timeframe) {
    const match = /^(\d+)([mhdwM])$/.exec(timeframe);

    if (!match) {
        return Number.MAX_SAFE_INTEGER;
    }

    const amount = Number.parseInt(match[1], 10);
    const unit = match[2];
    const multipliers = {
        m: 1,
        h: 60,
        d: 60 * 24,
        w: 60 * 24 * 7,
        M: 60 * 24 * 30,
    };

    return amount * (multipliers[unit] || Number.MAX_SAFE_INTEGER);
}

function sortTimeframes(timeframes) {
    return [...timeframes].sort((left, right) => timeframeToMinutes(left) - timeframeToMinutes(right));
}

function sortSymbols(symbols) {
    return [...symbols].sort((left, right) => left.localeCompare(right));
}

function uniqueList(values) {
    return [...new Set(values)];
}

function formatPrice(value) {
    if (!Number.isFinite(value)) {
        return '-';
    }

    const decimals = Math.abs(value) > 0 && Math.abs(value) < 1 ? 6 : 4;
    return value.toFixed(decimals);
}

function formatTime(value) {
    if (!Number.isFinite(value)) {
        return '-';
    }

    return timeFormatter.format(new Date(value));
}

function formatGeneratedAt(value = Date.now()) {
    if (!Number.isFinite(value)) {
        return '-';
    }

    return dateTimeFormatter.format(new Date(value)).replace(',', '');
}

function serializeValue(value) {
    if (!Number.isFinite(value)) {
        return '-';
    }

    return value.toFixed(8);
}

function toNumber(value) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
}

/*
 * Native visual range notes.
 *
 * These classifiers only choose CSS classes for the browser. They do not
 * change the RSI, VI Gap, or Bollinger formulas above.
 *
 * RSI thresholds:
 * - over_bought_max: RSI >= 75
 * - over_bought:     RSI >= 70 and < 75
 * - high:            RSI >= 60 and < 70
 * - neutral:         RSI > 40 and < 60
 * - low:             RSI < 40 and > 30
 * - over_sold:       RSI <= 30 and > 25
 * - over_sold_max:   RSI <= 25
 *
 * VI Gap thresholds are percentages:
 * - vi_bull_max: VI Gap >= 50
 * - vi_bull:     VI Gap >= 40 and < 50
 * - vi_bear_max: VI Gap <= -50
 * - vi_bear:     VI Gap <= -40 and > -50
 *
 * To widen a visual range, move its boundary toward the neighboring range.
 * Keep max checks before regular checks so stronger classes keep priority.
 * If class names change, update the matching CSS selectors too.
 */
function getRsiClass(rsi) {
    if (!Number.isFinite(rsi)) {
        return '';
    }

    if (rsi >= 75) {
        return 'over_bought_max';
    }
    if (rsi >= 70) {
        return 'over_bought';
    }
    if (rsi >= 60) {
        return 'high';
    }
    if (rsi > 40 && rsi < 60) {
        return 'neutral';
    }
    if (rsi <= 25) {
        return 'over_sold_max';
    }
    if (rsi <= 30) {
        return 'over_sold';
    }
    if (rsi < 40) {
        return 'low';
    }

    return '';
}

function getViGapClass(value) {
    if (!Number.isFinite(value)) {
        return '';
    }

    if (value >= 50) {
        return 'vi_bull_max';
    }
    if (value >= 40) {
        return 'vi_bull';
    }
    if (value <= -50) {
        return 'vi_bear_max';
    }
    if (value <= -40) {
        return 'vi_bear';
    }

    return '';
}

function clamp(value, minimum, maximum) {
    return Math.max(minimum, Math.min(maximum, value));
}

function getBandStatus(lower, upper, close) {
    if (![lower, upper, close].every(Number.isFinite)) {
        return 'missing';
    }

    let safeLower = lower;
    let safeUpper = upper;

    if (safeUpper < safeLower) {
        [safeLower, safeUpper] = [safeUpper, safeLower];
    }

    if (close < safeLower) {
        return 'below';
    }
    if (close > safeUpper) {
        return 'above';
    }

    return 'inside';
}

function getBandPositionPercent(lower, upper, close) {
    if (![lower, upper, close].every(Number.isFinite)) {
        return null;
    }

    let safeLower = lower;
    let safeUpper = upper;

    if (safeUpper < safeLower) {
        [safeLower, safeUpper] = [safeUpper, safeLower];
    }

    if (safeUpper === safeLower) {
        return 50;
    }

    return Number((((close - safeLower) / (safeUpper - safeLower)) * 100).toFixed(2));
}

function buildBandPayload(lower, mid, upper, close) {
    const position = getBandPositionPercent(lower, upper, close);

    return {
        lower: formatPrice(lower),
        mid: formatPrice(mid),
        upper: formatPrice(upper),
        close: formatPrice(close),
        position_pct: position === null ? null : position.toFixed(2),
        status: getBandStatus(lower, upper, close),
        signature: [
            serializeValue(lower),
            serializeValue(mid),
            serializeValue(upper),
            serializeValue(close),
        ].join('|'),
    };
}

function calculateRsi(candles, period = RSI_PERIOD) {
    if (!Array.isArray(candles) || candles.length < 2) {
        return null;
    }

    const closes = candles.map((candle) => candle.close).filter(Number.isFinite);
    if (closes.length < 2) {
        return null;
    }

    const alpha = 1 / period;
    let averageGain = 0;
    let averageLoss = 0;

    for (let index = 1; index < closes.length; index += 1) {
        const delta = closes[index] - closes[index - 1];
        const gain = delta > 0 ? delta : 0;
        const loss = delta < 0 ? -delta : 0;

        if (index === 1) {
            averageGain = gain;
            averageLoss = loss;
            continue;
        }

        averageGain = (alpha * gain) + ((1 - alpha) * averageGain);
        averageLoss = (alpha * loss) + ((1 - alpha) * averageLoss);
    }

    if (averageLoss === 0) {
        return averageGain === 0 ? 50 : 100;
    }

    const relativeStrength = averageGain / averageLoss;
    return 100 - (100 / (1 + relativeStrength));
}

function calculateBollingerBands(candles, period = BOLLINGER_PERIOD, multiplier = BOLLINGER_MULTIPLIER) {
    if (!Array.isArray(candles) || candles.length < period) {
        return {
            lower: null,
            mid: null,
            upper: null,
        };
    }

    const closes = candles.slice(-period).map((candle) => candle.close);
    const mean = closes.reduce((total, close) => total + close, 0) / closes.length;
    const variance = closes.reduce((total, close) => total + ((close - mean) ** 2), 0) / closes.length;
    const deviation = Math.sqrt(variance);

    return {
        lower: mean - (deviation * multiplier),
        mid: mean,
        upper: mean + (deviation * multiplier),
    };
}

function calculateVortexGapPercent(candles, period = VORTEX_PERIOD) {
    if (!Array.isArray(candles) || candles.length < period + 1) {
        return null;
    }

    const highs = candles.map((candle) => candle.high);
    const lows = candles.map((candle) => candle.low);
    const closes = candles.map((candle) => candle.close);
    const trueRanges = [];
    const positiveMovements = [];
    const negativeMovements = [];

    for (let index = 0; index < candles.length; index += 1) {
        if (index === 0) {
            trueRanges.push(NaN);
            positiveMovements.push(NaN);
            negativeMovements.push(NaN);
            continue;
        }

        const trueRange = Math.max(
            highs[index] - lows[index],
            Math.abs(highs[index] - closes[index - 1]),
            Math.abs(lows[index] - closes[index - 1])
        );
        const vmPlus = Math.abs(highs[index] - lows[index - 1]);
        const vmMinus = Math.abs(lows[index] - highs[index - 1]);

        trueRanges.push(trueRange);
        positiveMovements.push(vmPlus);
        negativeMovements.push(vmMinus);
    }

    let viPlus = null;
    let viMinus = null;

    for (let index = period; index < candles.length; index += 1) {
        const trSlice = trueRanges.slice(index - period + 1, index + 1);
        const plusSlice = positiveMovements.slice(index - period + 1, index + 1);
        const minusSlice = negativeMovements.slice(index - period + 1, index + 1);

        if ([...trSlice, ...plusSlice, ...minusSlice].some((value) => !Number.isFinite(value))) {
            continue;
        }

        const trueRangeSum = trSlice.reduce((total, value) => total + value, 0);
        if (trueRangeSum === 0) {
            continue;
        }

        viPlus = plusSlice.reduce((total, value) => total + value, 0) / trueRangeSum;
        viMinus = minusSlice.reduce((total, value) => total + value, 0) / trueRangeSum;
    }

    if (!Number.isFinite(viPlus) || !Number.isFinite(viMinus)) {
        return null;
    }

    const average = (viPlus + viMinus) / 2;
    if (average === 0) {
        return null;
    }

    const viGap = viPlus - viMinus;
    return (viGap / average) * 100;
}

function buildMetricPayload(symbol, timeframe) {
    const candles = state.series.get(`${symbol}|${timeframe}`) || [];
    const latest = candles[candles.length - 1] || null;
    const rsi = calculateRsi(candles, RSI_PERIOD);
    const viGap = calculateVortexGapPercent(candles, VORTEX_PERIOD);
    const bands = calculateBollingerBands(candles, BOLLINGER_PERIOD, BOLLINGER_MULTIPLIER);
    const bandPayload = buildBandPayload(
        bands.lower,
        bands.mid,
        bands.upper,
        latest ? latest.close : null
    );

    return {
        timeframe,
        open_time: formatTime(latest ? latest.openTime : NaN),
        close: formatPrice(latest ? latest.close : NaN),
        close_raw: latest ? latest.close : null,
        rsi_raw: Number.isFinite(rsi) ? rsi : null,
        rsi_class: getRsiClass(rsi),
        vi_gap_pct_raw: Number.isFinite(viGap) ? viGap : null,
        vi_gap_pct_class: getViGapClass(viGap),
        bands: bandPayload,
        signature: [
            serializeValue(rsi),
            getRsiClass(rsi),
            serializeValue(viGap),
            getViGapClass(viGap),
            bandPayload.signature,
            latest ? String(latest.openTime) : '-',
        ].join('|'),
    };
}

function buildSnapshot() {
    const timeframes = sortTimeframes(state.config.timeframes);
    const symbols = sortSymbols(state.config.symbols);
    const rows = symbols.map((symbol, index) => {
        const metrics = {};

        timeframes.forEach((timeframe) => {
            metrics[timeframe] = buildMetricPayload(symbol, timeframe);
        });

        const fastestMetric = timeframes
            .map((timeframe) => metrics[timeframe])
            .find((metric) => metric && metric.close_raw !== null);

        return {
            id: index + 1,
            symbol,
            symbol_class: '',
            last_price: fastestMetric ? fastestMetric.close : '-',
            last_price_raw: fastestMetric ? fastestMetric.close_raw : null,
            metrics,
        };
    });

    const timeframePayload = timeframes.map((timeframe) => {
        const firstMetric = rows
            .map((row) => row.metrics[timeframe])
            .find((metric) => metric && metric.open_time && metric.open_time !== '-');

        return {
            key: timeframe,
            label: timeframe,
            open_time: firstMetric ? firstMetric.open_time : '-',
        };
    });

    return {
        status: 'ok',
        count: rows.length,
        generated_at: formatGeneratedAt(),
        feed_status: state.feedStatus,
        feed_message: state.feedMessage,
        config: {
            symbols,
            timeframes,
        },
        supported_timeframes: [...SUPPORTED_INTERVALS],
        timeframes: timeframePayload,
        rows,
    };
}

function pushSnapshot() {
    state.snapshot = buildSnapshot();
    broadcastSnapshot();
    return state.snapshot;
}

function broadcastSnapshot() {
    const payload = JSON.stringify(state.snapshot || buildSnapshot());

    state.clients.forEach((client) => {
        if (client.destroyed) {
            state.clients.delete(client);
            return;
        }

        try {
            client.write(encodeWebSocketFrame(payload));
        } catch (error) {
            state.clients.delete(client);
            client.destroy();
        }
    });
}

function encodeWebSocketFrame(payload) {
    const body = Buffer.from(payload);

    if (body.length < 126) {
        return Buffer.concat([
            Buffer.from([0x81, body.length]),
            body,
        ]);
    }

    if (body.length < 65536) {
        const header = Buffer.alloc(4);
        header[0] = 0x81;
        header[1] = 126;
        header.writeUInt16BE(body.length, 2);
        return Buffer.concat([header, body]);
    }

    const header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(body.length), 2);
    return Buffer.concat([header, body]);
}

async function ensureConfig() {
    try {
        const file = await fs.readFile(CONFIG_PATH, 'utf8');
        const parsed = JSON.parse(file);
        state.config = sanitizeConfig(parsed);
    } catch (error) {
        if (error && error.code !== 'ENOENT') {
            console.error('Failed to read config file:', error);
        }

        state.config = sanitizeConfig(DEFAULT_CONFIG);
        await persistConfig();
    }

    pushSnapshot();
}

function sanitizeConfig(rawConfig) {
    const symbols = sortSymbols(uniqueList((rawConfig.symbols || DEFAULT_CONFIG.symbols).map(normalizeSymbol).filter(isValidSymbol)));
    const timeframes = sortTimeframes(uniqueList((rawConfig.timeframes || DEFAULT_CONFIG.timeframes).map(normalizeTimeframe).filter(isValidTimeframe)));

    return {
        symbols: symbols.length ? symbols : [...DEFAULT_CONFIG.symbols],
        timeframes: timeframes.length ? timeframes : [...DEFAULT_CONFIG.timeframes],
    };
}

async function persistConfig() {
    const payload = JSON.stringify({
        symbols: sortSymbols(state.config.symbols),
        timeframes: sortTimeframes(state.config.timeframes),
    }, null, 2);

    await fs.writeFile(CONFIG_PATH, `${payload}\n`, 'utf8');
}

function closeMarketSocket() {
    if (state.reconnectTimer) {
        clearTimeout(state.reconnectTimer);
        state.reconnectTimer = null;
    }

    if (!state.marketSocket) {
        return;
    }

    state.marketSocket.__expectedClose = true;
    try {
        state.marketSocket.close();
    } catch (error) {
        console.error('Failed to close market socket:', error);
    }
    state.marketSocket = null;
}

function getStreamUrl() {
    const streams = [];

    state.config.symbols.forEach((symbol) => {
        state.config.timeframes.forEach((timeframe) => {
            streams.push(`${symbol.toLowerCase()}@kline_${timeframe}`);
        });
    });

    return `${BINANCE_WS_BASE}${streams.join('/')}`;
}

async function fetchHistoryFor(symbol, timeframe) {
    const url = new URL(BINANCE_REST_URL);
    url.searchParams.set('symbol', symbol);
    url.searchParams.set('interval', timeframe);
    url.searchParams.set('limit', String(HISTORY_LIMIT));

    const response = await fetch(url);
    if (!response.ok) {
        throw new Error(`History request failed for ${symbol} ${timeframe} (${response.status})`);
    }

    const payload = await response.json();
    const candles = Array.isArray(payload)
        ? payload.map((entry) => ({
            openTime: toNumber(entry[0]),
            open: toNumber(entry[1]),
            high: toNumber(entry[2]),
            low: toNumber(entry[3]),
            close: toNumber(entry[4]),
            closeTime: toNumber(entry[6]),
            isClosed: true,
        })).filter((entry) => [entry.openTime, entry.open, entry.high, entry.low, entry.close].every(Number.isFinite))
        : [];

    state.series.set(`${symbol}|${timeframe}`, candles.slice(-MAX_CANDLES));
}

function connectMarketSocket(version) {
    const streamUrl = getStreamUrl();
    if (!streamUrl.endsWith('=')) {
        state.feedStatus = 'connecting';
        state.feedMessage = `Connecting ${state.config.symbols.length} symbols across ${state.config.timeframes.length} timeframes.`;
        pushSnapshot();
    }

    const socket = new WebSocket(streamUrl);
    state.marketSocket = socket;

    socket.addEventListener('open', () => {
        if (version !== state.feedVersion) {
            socket.close();
            return;
        }

        state.feedStatus = 'live';
        state.feedMessage = `Live klines active for ${state.config.symbols.length} symbols across ${state.config.timeframes.length} timeframes.`;
        pushSnapshot();
    });

    socket.addEventListener('message', (event) => {
        if (version !== state.feedVersion) {
            return;
        }

        try {
            const payload = JSON.parse(event.data);
            const data = payload && payload.data ? payload.data : payload;
            const kline = data && data.k ? data.k : null;

            if (!kline || !data.s || !kline.i) {
                return;
            }

            upsertCandle(data.s, kline.i, {
                openTime: toNumber(kline.t),
                closeTime: toNumber(kline.T),
                open: toNumber(kline.o),
                high: toNumber(kline.h),
                low: toNumber(kline.l),
                close: toNumber(kline.c),
                isClosed: Boolean(kline.x),
            });

            state.feedStatus = 'live';
            state.feedMessage = `Live update: ${data.s} ${kline.i}`;
            pushSnapshot();
        } catch (error) {
            console.error('Failed to process market payload:', error);
        }
    });

    socket.addEventListener('error', () => {
        if (version !== state.feedVersion) {
            return;
        }

        state.feedStatus = 'error';
        state.feedMessage = 'Live kline feed error. Waiting to reconnect.';
        pushSnapshot();
    });

    socket.addEventListener('close', () => {
        if (version !== state.feedVersion || socket.__expectedClose) {
            return;
        }

        state.feedStatus = 'reconnecting';
        state.feedMessage = 'Live kline feed disconnected. Reconnecting.';
        pushSnapshot();

        if (!state.reconnectTimer) {
            state.reconnectTimer = setTimeout(() => {
                state.reconnectTimer = null;
                queueRefresh('Reconnecting live kline feed').catch((error) => {
                    console.error('Reconnect failed:', error);
                });
            }, RECONNECT_MS);
        }
    });
}

function upsertCandle(symbol, timeframe, candle) {
    if (![candle.openTime, candle.open, candle.high, candle.low, candle.close].every(Number.isFinite)) {
        return;
    }

    const key = `${symbol}|${timeframe}`;
    const candles = state.series.get(key) ? [...state.series.get(key)] : [];
    const lastCandle = candles[candles.length - 1];

    if (lastCandle && lastCandle.openTime === candle.openTime) {
        candles[candles.length - 1] = candle;
    } else {
        candles.push(candle);
    }

    state.series.set(key, candles.slice(-MAX_CANDLES));
}

async function refreshFeed(reason) {
    const version = state.feedVersion + 1;
    state.feedVersion = version;
    closeMarketSocket();

    state.feedStatus = 'syncing';
    state.feedMessage = reason;

    const activeKeys = new Set();
    state.config.symbols.forEach((symbol) => {
        state.config.timeframes.forEach((timeframe) => {
            activeKeys.add(`${symbol}|${timeframe}`);
        });
    });

    [...state.series.keys()].forEach((key) => {
        if (!activeKeys.has(key)) {
            state.series.delete(key);
        }
    });

    pushSnapshot();

    const tasks = [];
    state.config.symbols.forEach((symbol) => {
        state.config.timeframes.forEach((timeframe) => {
            tasks.push(fetchHistoryFor(symbol, timeframe));
        });
    });

    const results = await Promise.allSettled(tasks);
    const failed = results.filter((result) => result.status === 'rejected');

    if (version !== state.feedVersion) {
        return state.snapshot;
    }

    if (failed.length > 0) {
        state.feedStatus = 'degraded';
        state.feedMessage = `Loaded with ${failed.length} history fetch error${failed.length === 1 ? '' : 's'}.`;
    } else {
        state.feedStatus = 'connecting';
        state.feedMessage = 'Historical klines loaded. Opening live stream.';
    }

    pushSnapshot();
    connectMarketSocket(version);
    return state.snapshot;
}

function queueRefresh(reason) {
    const run = state.refreshChain
        .catch(() => undefined)
        .then(() => refreshFeed(reason));

    state.refreshChain = run.catch(() => undefined);

    return run.catch((error) => {
        console.error('Feed refresh failed:', error);
        state.feedStatus = 'error';
        state.feedMessage = error instanceof Error ? error.message : 'Unknown live feed error.';
        pushSnapshot();
        throw error;
    });
}

function handleUpgrade(request, socket) {
    const requestUrl = new URL(request.url || '/', `http://${request.headers.host || '127.0.0.1'}`);
    if (requestUrl.pathname !== '/ws/light-houses-grid') {
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
        socket.destroy();
        return;
    }

    const webSocketKey = request.headers['sec-websocket-key'];
    if (!webSocketKey) {
        socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
        socket.destroy();
        return;
    }

    const acceptValue = createHash('sha1')
        .update(`${webSocketKey}${WS_MAGIC}`)
        .digest('base64');

    socket.write([
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${acceptValue}`,
        '',
        '',
    ].join('\r\n'));

    socket.on('close', () => state.clients.delete(socket));
    socket.on('end', () => state.clients.delete(socket));
    socket.on('error', () => state.clients.delete(socket));
    socket.on('data', (chunk) => {
        if (chunk && chunk.length && (chunk[0] & 0x0f) === 0x08) {
            state.clients.delete(socket);
            socket.end(Buffer.from([0x88, 0x00]));
        }
    });

    state.clients.add(socket);
    socket.write(encodeWebSocketFrame(JSON.stringify(state.snapshot || buildSnapshot())));
}

async function readJsonBody(request) {
    const chunks = [];

    for await (const chunk of request) {
        chunks.push(chunk);
    }

    if (!chunks.length) {
        return {};
    }

    const body = Buffer.concat(chunks).toString('utf8');
    return body ? JSON.parse(body) : {};
}

async function handleApiRequest(request, response, requestUrl) {
    const { pathname } = requestUrl;

    if (request.method === 'GET' && pathname === '/health') {
        sendJson(response, 200, {
            status: 'ok',
            feed_status: state.feedStatus,
            feed_message: state.feedMessage,
        });
        return;
    }

    if (request.method === 'GET' && pathname === '/api/light-houses-grid') {
        sendJson(response, 200, state.snapshot || buildSnapshot());
        return;
    }

    if (request.method === 'GET' && pathname === '/api/light-houses-grid/config') {
        sendJson(response, 200, {
            status: 'ok',
            config: state.config,
            supported_timeframes: [...SUPPORTED_INTERVALS],
        });
        return;
    }

    if (request.method === 'POST' && pathname === '/api/light-houses-grid/symbols') {
        const body = await readJsonBody(request);
        const symbol = normalizeSymbol(body.symbol);

        if (!isValidSymbol(symbol)) {
            sendJson(response, 422, {
                status: 'error',
                message: 'Invalid symbol. Use a Binance symbol like BTCUSDT.',
            });
            return;
        }

        if (state.config.symbols.includes(symbol)) {
            sendJson(response, 200, state.snapshot || buildSnapshot());
            return;
        }

        state.config.symbols = sortSymbols([...state.config.symbols, symbol]);
        await persistConfig();
        await queueRefresh(`Added symbol ${symbol}.`);
        sendJson(response, 200, state.snapshot || buildSnapshot());
        return;
    }

    if (request.method === 'POST' && pathname === '/api/light-houses-grid/timeframes') {
        const body = await readJsonBody(request);
        const timeframe = normalizeTimeframe(body.timeframe);

        if (!isValidTimeframe(timeframe)) {
            sendJson(response, 422, {
                status: 'error',
                message: `Invalid timeframe. Supported values: ${SUPPORTED_INTERVALS.join(', ')}`,
            });
            return;
        }

        if (state.config.timeframes.includes(timeframe)) {
            sendJson(response, 200, state.snapshot || buildSnapshot());
            return;
        }

        state.config.timeframes = sortTimeframes([...state.config.timeframes, timeframe]);
        await persistConfig();
        await queueRefresh(`Added timeframe ${timeframe}.`);
        sendJson(response, 200, state.snapshot || buildSnapshot());
        return;
    }

    if (request.method === 'DELETE' && pathname.startsWith('/api/light-houses-grid/symbols/')) {
        const symbol = normalizeSymbol(decodeURIComponent(pathname.split('/').pop() || ''));

        if (!state.config.symbols.includes(symbol)) {
            sendJson(response, 404, {
                status: 'error',
                message: `Symbol ${symbol} is not in the grid.`,
            });
            return;
        }

        if (state.config.symbols.length === 1) {
            sendJson(response, 422, {
                status: 'error',
                message: 'Keep at least one symbol in the grid.',
            });
            return;
        }

        state.config.symbols = state.config.symbols.filter((item) => item !== symbol);
        await persistConfig();
        await queueRefresh(`Removed symbol ${symbol}.`);
        sendJson(response, 200, state.snapshot || buildSnapshot());
        return;
    }

    if (request.method === 'DELETE' && pathname.startsWith('/api/light-houses-grid/timeframes/')) {
        const timeframe = normalizeTimeframe(decodeURIComponent(pathname.split('/').pop() || ''));

        if (!state.config.timeframes.includes(timeframe)) {
            sendJson(response, 404, {
                status: 'error',
                message: `Timeframe ${timeframe} is not in the grid.`,
            });
            return;
        }

        if (state.config.timeframes.length === 1) {
            sendJson(response, 422, {
                status: 'error',
                message: 'Keep at least one timeframe in the grid.',
            });
            return;
        }

        state.config.timeframes = state.config.timeframes.filter((item) => item !== timeframe);
        await persistConfig();
        await queueRefresh(`Removed timeframe ${timeframe}.`);
        sendJson(response, 200, state.snapshot || buildSnapshot());
        return;
    }

    sendJson(response, 404, {
        status: 'error',
        message: 'Route not found.',
    });
}

const server = http.createServer(async (request, response) => {
    try {
        if (request.method === 'OPTIONS') {
            sendNoContent(response);
            return;
        }

        const requestUrl = new URL(request.url || '/', `http://${request.headers.host || `${DEFAULT_HOST}:${DEFAULT_PORT}`}`);
        await handleApiRequest(request, response, requestUrl);
    } catch (error) {
        console.error('Request handling failed:', error);
        sendJson(response, 500, {
            status: 'error',
            message: error instanceof Error ? error.message : 'Unknown server error.',
        });
    }
});

server.on('upgrade', (request, socket) => {
    try {
        handleUpgrade(request, socket);
    } catch (error) {
        console.error('Upgrade failed:', error);
        socket.destroy();
    }
});

await ensureConfig();

server.listen(DEFAULT_PORT, DEFAULT_HOST, () => {
    console.log(`Light Houses Grid server listening on http://${DEFAULT_HOST}:${DEFAULT_PORT}`);
    queueRefresh('Initial startup sync.').catch((error) => {
        console.error('Initial startup sync failed:', error);
    });
});
