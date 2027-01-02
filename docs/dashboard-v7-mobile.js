const signalGrid = document.querySelector("#signal-grid");
const metricsGrid = document.querySelector("#metrics-grid");
const statusText = document.querySelector("#status-text");
const statusDot = document.querySelector(".status-dot");
const refreshButton = document.querySelector("#refresh-button");
const notificationButton = document.querySelector("#notification-button");
const notificationStatus = document.querySelector("#notification-status");
const notificationToast = document.querySelector("#notification-toast");
const chartSymbol = document.querySelector("#chart-symbol");
const chartTitle = document.querySelector("#chart-title");
const marketWatchBody = document.querySelector("#market-watch-body");
const analysisHeading = document.querySelector("#analysis-heading");
const analysisText = document.querySelector("#analysis-text");
const analysisValues = document.querySelector("#analysis-values");

const SNAPSHOT_BASE = "./data";
const DERIV_SYMBOLS = {
    "Boom 100 Index": "BOOM100",
    "Crash 100 Index": "CRASH100",
    "Boom 500 Index": "BOOM500",
    "Crash 500 Index": "CRASH500",
    "Volatility 75 Index": "R_75",
    "Volatility 100 Index": "R_100",
    "Volatility 75 (1s) Index": "1HZ75V",
    "Volatility 100 (1s) Index": "1HZ100V",
};
const DERIV_CHART_CACHE_MS = 60_000;

let selectedSymbol = "XAUUSD";
let toastTimer = null;
let syntheticChartsLoading = false;
let overviewSignals = [];
let syntheticSignals = [];
const derivChartCache = new Map();
const pendingDerivCharts = new Map();

function escapeHtml(value) {
    return String(value)
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;");
}

function formatNumber(value, places = 2) {
    if (value === null || value === undefined || Number.isNaN(value)) {
        return "N/A";
    }
    return Number(value).toFixed(places);
}

async function readJsonResponse(response) {
    const text = await response.text();

    try {
        return JSON.parse(text);
    } catch {
        throw new Error(
            `Live API returned a non-JSON response (HTTP ${response.status}).`
        );
    }
}

function signalClass(signal) {
    return signal.toLowerCase();
}

function showToast(message, signal = "") {
    notificationToast.textContent = message;
    notificationToast.className = `toast show ${signal.toLowerCase()}`;

    if (toastTimer) {
        clearTimeout(toastTimer);
    }

    toastTimer = setTimeout(() => {
        notificationToast.className = "toast";
    }, 6000);
}

function updateNotificationStatus() {
    if (!("Notification" in window)) {
        notificationButton.disabled = true;
        notificationButton.textContent = "Notifications unavailable";
        notificationStatus.textContent = "Browser does not support notifications";
        return;
    }

    if (Notification.permission === "granted") {
        notificationButton.textContent = "Entry alerts enabled";
        notificationStatus.textContent = "Browser notifications on";
        return;
    }

    if (Notification.permission === "denied") {
        notificationButton.disabled = true;
        notificationButton.textContent = "Notifications blocked";
        notificationStatus.textContent = "Allow notifications in browser settings";
        return;
    }

    notificationButton.textContent = "Enable entry alerts";
    notificationStatus.textContent = "Notifications off";
}

async function enableNotifications() {
    if (!("Notification" in window)) {
        showToast("Browser notifications are not supported.");
        return;
    }

    const permission = await Notification.requestPermission();
    updateNotificationStatus();

    if (permission === "granted") {
        showToast("Entry alerts enabled.");
    } else {
        showToast("Entry alerts were not enabled.");
    }
}

function loadNotificationKeys() {
    try {
        return JSON.parse(
            localStorage.getItem("darrellNotificationKeys") || "{}"
        );
    } catch (error) {
        showToast("Could not read saved alert state.");
        return {};
    }
}

function saveNotificationKeys(keys) {
    try {
        localStorage.setItem(
            "darrellNotificationKeys",
            JSON.stringify(keys)
        );
    } catch (error) {
        showToast("Could not save alert state.");
    }
}

function notifyEntries(signals) {
    const keys = loadNotificationKeys();
    let changed = false;

    signals.forEach((item) => {
        if (
            item.error ||
            (item.signal !== "BUY" && item.signal !== "SELL")
        ) {
            return;
        }

        const entryKey = `${item.candle_time}:${item.signal}`;

        if (keys[item.symbol] === entryKey) {
            return;
        }

        keys[item.symbol] = entryKey;
        changed = true;

        const message =
            `${item.symbol} ${item.signal} entry found at ` +
            `${formatNumber(item.close, 5)}. ` +
            `Stop ${formatNumber(item.stop, 5)}, ` +
            `target ${formatNumber(item.target, 5)}.`;

        showToast(message, item.signal);

        if (
            "Notification" in window &&
            Notification.permission === "granted"
        ) {
            new Notification("CHAT CHOPPER — Entry found", {
                body: message,
                tag: `${item.symbol}-${entryKey}`,
            });
        }
    });

    if (changed) {
        saveNotificationKeys(keys);
    }
}

function renderMarketWatch(signals) {
    if (signals.length === 0) {
        marketWatchBody.innerHTML =
            '<tr><td colspan="6" class="loading">Loading market data...</td></tr>';
        return;
    }

    marketWatchBody.innerHTML = signals.map((item) => {
        const source = DERIV_SYMBOLS[item.symbol] ? "Deriv M15" : "Static snapshot";

        if (item.error) {
            return `
                <tr>
                    <th scope="row">${escapeHtml(item.symbol)}</th>
                    <td class="error">${escapeHtml(item.error)}</td>
                    <td>—</td>
                    <td>Unavailable</td>
                    <td>${source}</td>
                    <td>Unavailable</td>
                </tr>
            `;
        }

        const candleTime = item.candle_time
            ? item.candle_time.replace("T", " ").replace("+00:00", " UTC")
            : "Unavailable";

        return `
            <tr>
                <th scope="row">${escapeHtml(item.symbol)}</th>
                <td class="market-watch-price">${formatNumber(item.close, 5)}</td>
                <td><span class="signal ${signalClass(item.signal)}">${escapeHtml(item.signal)}</span></td>
                <td>${escapeHtml(item.signal_status || "Unavailable")}</td>
                <td>${source}</td>
                <td>${escapeHtml(candleTime)}</td>
            </tr>
        `;
    }).join("");
}

function renderSignals(signals) {
    signalGrid.innerHTML = signals.map((item) => {
        if (item.error) {
            return `
                <article class="card">
                    <h3>${escapeHtml(item.symbol)}</h3>
                    <p class="error">${escapeHtml(item.error)}</p>
                </article>
            `;
        }

        const stop = item.stop === null ? "N/A" : formatNumber(item.stop, 5);
        const target = item.target === null ? "N/A" : formatNumber(item.target, 5);
        const levels = item.signal === "WAIT" ? "" : `
            <span>SL / TP</span>
            <span>${stop} / ${target}</span>
        `;
        const status = item.signal === "WAIT"
            ? ""
            : `<span>Signal status</span><span>${escapeHtml(item.signal_status)}</span>`;

        return `
            <article class="card">
                <h3>${escapeHtml(item.symbol)}</h3>
                <span class="signal ${signalClass(item.signal)}">${escapeHtml(item.signal)}</span>
                <div class="price">${formatNumber(item.close, 5)}</div>
                <div class="details">
                    <span>Bid / Ask</span>
                    <span>${formatNumber(item.bid, 5)} / ${formatNumber(item.ask, 5)}</span>
                    <span>EMA 20 / 50</span>
                    <span>${formatNumber(item.ema20, 5)} / ${formatNumber(item.ema50, 5)}</span>
                    <span>MACD / Signal</span>
                    <span>${formatNumber(item.macd, 6)} / ${formatNumber(item.macd_signal, 6)}</span>
                    <span>RSI</span>
                    <span>${formatNumber(item.rsi, 2)}</span>
                    <span>ATR</span>
                    <span>${formatNumber(item.atr, 5)}</span>
                    ${status}
                    ${levels}
                    <span>Candle</span>
                    <span>${escapeHtml(item.candle_time
                        ? item.candle_time.replace("T", " ")
                        : "Unavailable")}</span>
                </div>
            </article>
        `;
    }).join("");
}

function metricCard(title, metrics) {
    if (!metrics.available) {
        return `
            <article class="card">
                <h3>${escapeHtml(title)}</h3>
                <p class="loading">No history file available.</p>
            </article>
        `;
    }

    return `
        <article class="card">
            <h3>${escapeHtml(title)}</h3>
            <div class="metric win">${formatNumber(metrics.win_rate, 2)}%</div>
            <p>Win rate (${metrics.wins} wins)</p>
            <div class="metric loss">${formatNumber(metrics.loss_rate, 2)}%</div>
            <p>Loss rate (${metrics.losses} losses)</p>
            <div class="details">
                <span>Trades</span><span>${metrics.trades}</span>
                <span>Breakeven</span><span>${metrics.breakeven}</span>
                <span>Net R</span><span>${formatNumber(metrics.net_R, 4)}</span>
                <span>Expectancy R</span><span>${formatNumber(metrics.expectancy_R, 4)}</span>
                <span>Profit factor</span><span>${formatNumber(metrics.profit_factor, 4)}</span>
                <span>Max drawdown R</span><span>${formatNumber(metrics.max_drawdown_R, 4)}</span>
            </div>
        </article>
    `;
}

function renderMetrics(data) {
    const cards = [
        metricCard("XAUUSD V9 Backtest", data.backtests.XAUUSD),
        metricCard("Boom 100 V9 Backtest", data.backtests["Boom 100 Index"]),
        metricCard("Paper Trades", data.paper),
    ];
    metricsGrid.innerHTML = cards.join("");
}

function drawChart(chart, canvas = document.querySelector("#price-chart")) {
    const context = canvas.getContext("2d");
    const rect = canvas.getBoundingClientRect();
    const ratio = window.devicePixelRatio || 1;

    canvas.width = rect.width * ratio;
    canvas.height = rect.height * ratio;
    context.scale(ratio, ratio);

    const width = rect.width;
    const height = rect.height;
    const padding = 34;
    const values = chart.flatMap((point) => [
        point.high,
        point.low,
        point.ema20,
        point.ema50,
    ]);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const range = max - min || 1;

    context.clearRect(0, 0, width, height);
    context.strokeStyle = "#26344a";
    context.lineWidth = 1;

    for (let i = 0; i <= 5; i += 1) {
        const y = padding + (height - padding * 2) * i / 5;
        context.beginPath();
        context.moveTo(padding, y);
        context.lineTo(width - padding, y);
        context.stroke();
    }

    const candleSpacing = (width - padding * 2) / chart.length;
    const candleWidth = Math.min(10, candleSpacing * 0.62);

    chart.forEach((point, index) => {
        const x = padding + candleSpacing * (index + 0.5);
        const openY = padding + (height - padding * 2) * (max - point.open) / range;
        const highY = padding + (height - padding * 2) * (max - point.high) / range;
        const lowY = padding + (height - padding * 2) * (max - point.low) / range;
        const closeY = padding + (height - padding * 2) * (max - point.close) / range;
        const bullish = point.close >= point.open;

        context.strokeStyle = point.live
            ? "#ffffff"
            : bullish ? "#32d5a4" : "#ff6577";
        context.lineWidth = point.live ? 1.5 : 1;
        context.beginPath();
        context.moveTo(x, highY);
        context.lineTo(x, lowY);
        context.stroke();

        context.fillStyle = bullish ? "#32d5a4" : "#ff6577";
        context.fillRect(
            x - candleWidth / 2,
            Math.min(openY, closeY),
            candleWidth,
            Math.max(2, Math.abs(closeY - openY))
        );
    });

    function line(key, color) {
        context.strokeStyle = color;
        context.lineWidth = 2;
        context.beginPath();

        chart.forEach((point, index) => {
            const x = padding + candleSpacing * (index + 0.5);
            const y = padding + (height - padding * 2) * (max - point[key]) / range;

            if (index === 0) {
                context.moveTo(x, y);
            } else {
                context.lineTo(x, y);
            }
        });

        context.stroke();
    }

    line("ema20", "#32d5a4");
    line("ema50", "#f7c84b");
}

function exponentialMovingAverage(values, period) {
    const alpha = 2 / (period + 1);
    let average = values[0];

    return values.map((value, index) => {
        if (index > 0) {
            average = alpha * value + (1 - alpha) * average;
        }

        return average;
    });
}

function relativeStrengthIndex(values, period = 14) {
    const result = Array(values.length).fill(null);

    if (values.length <= period) {
        return result;
    }

    let averageGain = 0;
    let averageLoss = 0;

    for (let index = 1; index <= period; index += 1) {
        const change = values[index] - values[index - 1];
        averageGain += Math.max(change, 0);
        averageLoss += Math.max(-change, 0);
    }

    averageGain /= period;
    averageLoss /= period;

    function value() {
        return averageLoss === 0
            ? 100
            : 100 - (100 / (1 + averageGain / averageLoss));
    }

    result[period] = value();

    for (let index = period + 1; index < values.length; index += 1) {
        const change = values[index] - values[index - 1];
        averageGain = (
            averageGain * (period - 1) + Math.max(change, 0)
        ) / period;
        averageLoss = (
            averageLoss * (period - 1) + Math.max(-change, 0)
        ) / period;
        result[index] = value();
    }

    return result;
}

function averageTrueRange(candles, period = 14) {
    const result = Array(candles.length).fill(null);

    if (candles.length < period) {
        return result;
    }

    const trueRanges = candles.map((candle, index) => {
        if (index === 0) {
            return candle.high - candle.low;
        }

        const previousClose = candles[index - 1].close;
        return Math.max(
            candle.high - candle.low,
            Math.abs(candle.high - previousClose),
            Math.abs(candle.low - previousClose)
        );
    });
    let average = trueRanges.slice(0, period)
        .reduce((total, range) => total + range, 0) / period;
    result[period - 1] = average;

    for (let index = period; index < candles.length; index += 1) {
        average = (
            average * (period - 1) + trueRanges[index]
        ) / period;
        result[index] = average;
    }

    return result;
}

function deriveSyntheticSignal(symbol, candles) {
    const closedCandles = candles.slice(0, -1);
    const closes = closedCandles.map((candle) => candle.close);
    const ema20 = exponentialMovingAverage(closes, 20);
    const ema50 = exponentialMovingAverage(closes, 50);
    const ema12 = exponentialMovingAverage(closes, 12);
    const ema26 = exponentialMovingAverage(closes, 26);
    const macd = ema12.map((value, index) => value - ema26[index]);
    const macdSignal = exponentialMovingAverage(macd, 9);
    const rsi = relativeStrengthIndex(closes);
    const atr = averageTrueRange(closedCandles);
    const index = closedCandles.length - 1;
    const latest = closedCandles[index];

    if (
        !latest
        || [ema20[index], ema50[index], macd[index], macdSignal[index], rsi[index], atr[index]]
            .some((value) => !Number.isFinite(value))
    ) {
        throw new Error(`Not enough closed candles to calculate ${symbol} signals.`);
    }

    let score = 0;
    score += ema20[index] > ema50[index] ? 1 : -1;
    score += macd[index] > macdSignal[index] ? 1 : -1;
    score += rsi[index] > 50 ? 1 : -1;
    const signalCode = score >= 3 ? 1 : score <= -3 ? -1 : 0;
    const signal = signalCode === 1 ? "BUY" : signalCode === -1 ? "SELL" : "WAIT";
    const entry = latest.close;
    const stop = signalCode === 1
        ? entry - atr[index] * 1.5
        : signalCode === -1 ? entry + atr[index] * 1.5 : null;
    const target = signalCode === 1
        ? entry + atr[index] * 2
        : signalCode === -1 ? entry - atr[index] * 2 : null;
    const analysis = signalCode === 0
        ? `WAIT: indicators are not aligned. EMA is ${
            ema20[index] > ema50[index] ? "bullish" : "bearish"
        }, MACD is ${
            macd[index] > macdSignal[index] ? "bullish" : "bearish"
        }, and RSI is ${rsi[index] > 50 ? "bullish" : "bearish"}.`
        : "BLOCKED: raw V9 signal found, but no synthetic-index backtest accuracy is available.";

    return {
        symbol,
        candle_time: latest.time,
        close: latest.close,
        bid: null,
        ask: null,
        signal,
        signal_code: signalCode,
        approved: false,
        signal_status: signalCode === 0 ? "WAIT" : "UNVALIDATED — no backtest",
        ema20: ema20[index],
        ema50: ema50[index],
        macd: macd[index],
        macd_signal: macdSignal[index],
        rsi: rsi[index],
        atr: atr[index],
        stop,
        target,
        accuracy: null,
        accuracy_gate: 90,
        analysis,
    };
}

function chartFromDerivCandles(rawCandles, symbol) {
    if (!Array.isArray(rawCandles)) {
        throw new Error("Deriv did not return candle data.");
    }

    const candles = rawCandles.flatMap((candle) => {
        const epoch = Number(candle.epoch);
        const values = [
            Number(candle.open),
            Number(candle.high),
            Number(candle.low),
            Number(candle.close),
        ];

        if (
            !Number.isFinite(epoch)
            || Math.abs(epoch) > 8.64e12
            || values.some((value) => !Number.isFinite(value))
        ) {
            return [];
        }

        return [{
            time: new Date(epoch * 1000).toISOString(),
            open: values[0],
            high: values[1],
            low: values[2],
            close: values[3],
        }];
    });

    if (candles.length < 60) {
        throw new Error("Deriv returned fewer than 60 M15 candles.");
    }

    const closes = candles.map((candle) => candle.close);
    const ema20 = exponentialMovingAverage(closes, 20);
    const ema50 = exponentialMovingAverage(closes, 50);

    const chart = candles.slice(-60).map((candle, index) => {
        const valueIndex = candles.length - 60 + index;

        return {
            ...candle,
            ema20: ema20[valueIndex],
            ema50: ema50[valueIndex],
        };
    });

    return {
        chart,
        signal: deriveSyntheticSignal(symbol, candles),
    };
}

async function fetchDerivCharts(symbols) {
    const requestedSymbols = Array.from(new Set(symbols));

    if (requestedSymbols.length === 0) {
        return new Map();
    }

    if (requestedSymbols.some((symbol) => !DERIV_SYMBOLS[symbol])) {
        throw new Error("No live chart source is configured for a requested symbol.");
    }

    return new Promise((resolve, reject) => {
        const socket = new WebSocket(
            "wss://api.derivws.com/trading/v1/options/ws/public"
        );
        const pending = new Map();
        const results = new Map();
        let settled = false;
        const timeout = setTimeout(() => {
            finish(reject, new Error("Deriv chart request timed out."));
        }, 15000);

        function finish(handler, value) {
            if (settled) {
                return;
            }

            settled = true;
            clearTimeout(timeout);
            handler(value);
            socket.close();
        }

        socket.addEventListener("open", () => {
            for (let index = 0; index < requestedSymbols.length; index += 1) {
                const symbol = requestedSymbols[index];
                const reqId = index + 1;
                pending.set(reqId, symbol);

                try {
                    socket.send(JSON.stringify({
                        ticks_history: DERIV_SYMBOLS[symbol],
                        adjust_start_time: 1,
                        count: 100,
                        end: "latest",
                        granularity: 900,
                        req_id: reqId,
                        style: "candles",
                    }));
                } catch (error) {
                    finish(reject, error);
                    return;
                }
            }
        });

        socket.addEventListener("message", (event) => {
            let response;

            try {
                response = JSON.parse(event.data);
            } catch {
                finish(reject, new Error("Deriv returned invalid chart data."));
                return;
            }

            const symbol = pending.get(response.req_id);

            if (!symbol) {
                return;
            }

            pending.delete(response.req_id);

            if (response.error) {
                results.set(symbol, {
                    error: response.error.message || "Deriv rejected the chart request.",
                });
            } else if (response.msg_type !== "candles") {
                results.set(symbol, {
                    error: "Deriv returned an unexpected chart response.",
                });
            } else {
                try {
                    results.set(
                        symbol,
                        chartFromDerivCandles(response.candles, symbol)
                    );
                } catch (error) {
                    results.set(symbol, { error: error.message });
                }
            }

            if (pending.size === 0 && results.size === requestedSymbols.length) {
                finish(resolve, results);
            }
        });

        socket.addEventListener("error", () => {
            finish(reject, new Error("Could not connect to Deriv for chart data."));
        });

        socket.addEventListener("close", () => {
            if (!settled) {
                finish(reject, new Error("Deriv closed the chart connection."));
            }
        });
    });
}

async function fetchDerivChart(symbol) {
    const cached = derivChartCache.get(symbol);

    if (cached && Date.now() - cached.fetchedAt < DERIV_CHART_CACHE_MS) {
        return cached;
    }

    const pending = pendingDerivCharts.get(symbol);

    if (pending) {
        return pending;
    }

    const request = fetchDerivCharts([symbol]).then((results) => {
        const result = results.get(symbol);

        if (!result || result.error) {
            throw new Error(
                result ? result.error : "Deriv did not return this chart."
            );
        }

        derivChartCache.set(symbol, { ...result, fetchedAt: Date.now() });
        return result;
    });

    pendingDerivCharts.set(symbol, request);

    try {
        return await request;
    } finally {
        pendingDerivCharts.delete(symbol);
    }
}

async function loadSyntheticCharts() {
    if (syntheticChartsLoading) {
        return;
    }

    syntheticChartsLoading = true;
    const cards = document.querySelectorAll(".synthetic-chart-card");

    cards.forEach((card) => {
        const status = card.querySelector(".chart-status");
        status.textContent = "Loading live chart...";
        status.classList.remove("error");
    });

    try {
        const results = await fetchDerivCharts(Object.keys(DERIV_SYMBOLS));
        const updatedAt = Date.now();
        const nextSignals = [];

        cards.forEach((card) => {
            const symbol = card.dataset.symbol;
            const status = card.querySelector(".chart-status");
            const result = results.get(symbol);

            if (!result || result.error) {
                status.textContent = result
                    ? result.error
                    : "Deriv did not return this chart.";
                status.classList.add("error");
                nextSignals.push({
                    symbol,
                    error: result
                        ? result.error
                        : "Deriv did not return this chart.",
                });
                return;
            }

            derivChartCache.set(symbol, {
                ...result,
                fetchedAt: updatedAt,
            });
            drawChart(result.chart, card.querySelector("canvas"));
            status.textContent = `Updated ${new Date(updatedAt).toLocaleTimeString()}`;
            nextSignals.push(result.signal);
        });
        syntheticSignals = nextSignals;
        renderSignals([...overviewSignals, ...syntheticSignals]);
        renderMarketWatch([...overviewSignals, ...syntheticSignals]);
    } catch (error) {
        syntheticSignals = Array.from(cards, (card) => ({
            symbol: card.dataset.symbol,
            error: error.message,
        }));
        cards.forEach((card) => {
            const status = card.querySelector(".chart-status");
            status.textContent = error.message;
            status.classList.add("error");
        });
        renderSignals([...overviewSignals, ...syntheticSignals]);
        renderMarketWatch([...overviewSignals, ...syntheticSignals]);
    } finally {
        syntheticChartsLoading = false;
    }
}

async function loadChart(symbol) {
    selectedSymbol = symbol;
    chartTitle.textContent = `${symbol} M15`;

    try {
        if (DERIV_SYMBOLS[symbol]) {
            const market = await fetchDerivChart(symbol);

            if (symbol !== selectedSymbol) {
                return;
            }

            const { chart, signal } = market;

            drawChart(chart);
            analysisHeading.textContent = `${signal.signal} — ${symbol}`;
            analysisText.textContent = signal.analysis;
            analysisValues.innerHTML = `
                <dt>Last closed candle</dt><dd>${formatNumber(signal.close, 5)}</dd>
                <dt>EMA 20 / 50</dt><dd>${formatNumber(signal.ema20, 5)} / ${formatNumber(signal.ema50, 5)}</dd>
                <dt>MACD / Signal</dt><dd>${formatNumber(signal.macd, 6)} / ${formatNumber(signal.macd_signal, 6)}</dd>
                <dt>RSI</dt><dd>${formatNumber(signal.rsi, 2)}</dd>
                <dt>ATR</dt><dd>${formatNumber(signal.atr, 5)}</dd>
                <dt>Signal status</dt><dd>${escapeHtml(signal.signal_status)}</dd>
                <dt>SL / TP</dt><dd>${formatNumber(signal.stop, 5)} / ${formatNumber(signal.target, 5)}</dd>
                <dt>Data source</dt><dd>Deriv</dd>
            `;
            return;
        }

        const response = await fetch(
            `${SNAPSHOT_BASE}/charts/${encodeURIComponent(symbol)}.json?v=${Date.now()}`
        );
        const data = await readJsonResponse(response);

        if (!response.ok) {
            throw new Error(data.error || "Chart request failed.");
        }

        if (!data.chart || data.chart.length === 0) {
            throw new Error("No live snapshot is available for this symbol.");
        }

        drawChart(data.chart);
        analysisHeading.textContent = `${data.signal} — ${data.symbol}`;
        analysisText.textContent = data.analysis;
        const levels = data.signal === "WAIT" ? "" : `
            <dt>SL / TP</dt>
            <dd>${formatNumber(data.stop, 5)} / ${formatNumber(data.target, 5)}</dd>
        `;
        analysisValues.innerHTML = `
            <dt>Close</dt><dd>${formatNumber(data.close, 5)}</dd>
            <dt>EMA 20 / 50</dt><dd>${formatNumber(data.ema20, 5)} / ${formatNumber(data.ema50, 5)}</dd>
            <dt>MACD / Signal</dt><dd>${formatNumber(data.macd, 6)} / ${formatNumber(data.macd_signal, 6)}</dd>
            <dt>RSI</dt><dd>${formatNumber(data.rsi, 2)}</dd>
            <dt>ATR</dt><dd>${formatNumber(data.atr, 5)}</dd>
            ${levels}
        `;
    } catch (error) {
        if (symbol !== selectedSymbol) {
            return;
        }

        analysisHeading.textContent = "Chart unavailable";
        analysisText.textContent = error.message;
    }
}

async function loadOverview() {
    statusText.textContent = "Refreshing...";
    statusDot.classList.remove("online");

    try {
        const response = await fetch(
            `${SNAPSHOT_BASE}/overview.json?v=${Date.now()}`
        );
        const data = await readJsonResponse(response);

        if (!response.ok) {
            throw new Error(data.error || "Overview request failed.");
        }

        overviewSignals = data.signals.filter((item) => !DERIV_SYMBOLS[item.symbol]);
        renderSignals([...overviewSignals, ...syntheticSignals]);
        renderMarketWatch([...overviewSignals, ...syntheticSignals]);
        renderMetrics(data);
        notifyEntries(overviewSignals);
        statusText.textContent = `Updated ${new Date(data.generated_at).toLocaleTimeString()}`;
        statusDot.classList.add("online");
        await loadChart(selectedSymbol);
    } catch (error) {
        signalGrid.innerHTML = `<div class="card error">${escapeHtml(error.message)}</div>`;
        renderMarketWatch([...overviewSignals, ...syntheticSignals]);
        statusText.textContent = "Connection error";
    }
}

refreshButton.addEventListener("click", loadOverview);
notificationButton.addEventListener("click", enableNotifications);
chartSymbol.addEventListener("change", (event) => loadChart(event.target.value));

updateNotificationStatus();
loadOverview();
loadSyntheticCharts();
setInterval(loadOverview, 60000);
setInterval(loadSyntheticCharts, 60000);
setInterval(() => loadChart(selectedSymbol), 5000);
