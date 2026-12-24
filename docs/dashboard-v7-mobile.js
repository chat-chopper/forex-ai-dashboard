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
const analysisHeading = document.querySelector("#analysis-heading");
const analysisText = document.querySelector("#analysis-text");
const analysisValues = document.querySelector("#analysis-values");

const API_BASE = "https://tigers-scientific-louis-contractors.trycloudflare.com";

let selectedSymbol = "XAUUSD";
let toastTimer = null;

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
        const accuracy = item.accuracy === null
            ? "N/A"
            : `${formatNumber(item.accuracy, 2)}%`;
        const levels = item.signal === "WAIT" ? "" : `
            <span>SL / TP</span>
            <span>${stop} / ${target}</span>
        `;
        const orderButton = item.signal === "WAIT" ? "" : `
            <button
                class="demo-order-button"
                type="button"
                data-symbol="${escapeHtml(item.symbol)}"
                data-signal-code="${item.signal_code}"
            >
                Place demo order
            </button>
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
                    <span>Historical accuracy</span>
                    <span>${accuracy}</span>
                    <span>Approval gate</span>
                    <span>80% minimum</span>
                    ${status}
                    ${levels}
                    ${orderButton}
                    <span>Candle</span>
                    <span>${escapeHtml(item.candle_time.replace("T", " "))}</span>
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

function drawChart(chart) {
    const canvas = document.querySelector("#price-chart");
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

async function loadChart(symbol) {
    selectedSymbol = symbol;
    chartTitle.textContent = `${symbol} M15`;

    try {
        const response = await fetch(
            `${API_BASE}/api/chart?symbol=${encodeURIComponent(symbol)}`
        );
        const data = await readJsonResponse(response);

        if (!response.ok) {
            throw new Error(data.error || "Chart request failed.");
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
        analysisHeading.textContent = "Chart unavailable";
        analysisText.textContent = error.message;
    }
}

async function loadOverview() {
    statusText.textContent = "Refreshing...";
    statusDot.classList.remove("online");

    try {
        const response = await fetch(`${API_BASE}/api/overview`);
        const data = await readJsonResponse(response);

        if (!response.ok) {
            throw new Error(data.error || "Overview request failed.");
        }

        renderSignals(data.signals);
        renderMetrics(data);
        notifyEntries(data.signals);
        statusText.textContent = `Updated ${new Date(data.generated_at).toLocaleTimeString()}`;
        statusDot.classList.add("online");
        await loadChart(selectedSymbol);
    } catch (error) {
        signalGrid.innerHTML = `<div class="card error">${escapeHtml(error.message)}</div>`;
        statusText.textContent = "Connection error";
    }
}

async function placeDemoOrder(symbol, signalCode) {
    const direction = signalCode === 1 ? "BUY" : "SELL";

    if (!window.confirm(
        `Place a 0.01-lot demo ${direction} order for ${symbol}?`
    )) {
        return;
    }

    try {
        const response = await fetch(`${API_BASE}/api/place_demo_order`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
            },
            body: JSON.stringify({
                confirm: true,
                symbol,
                signal_code: signalCode,
                volume: 0.01,
            }),
        });
        const data = await readJsonResponse(response);

        if (!response.ok) {
            throw new Error(data.error || "Demo order failed.");
        }

        showToast(
            `Demo ${data.direction} placed. Ticket ${data.ticket}.`,
            data.direction
        );
        await loadOverview();
    } catch (error) {
        showToast(error.message);
    }
}

refreshButton.addEventListener("click", loadOverview);
notificationButton.addEventListener("click", enableNotifications);
chartSymbol.addEventListener("change", (event) => loadChart(event.target.value));
signalGrid.addEventListener("click", (event) => {
    const button = event.target.closest(".demo-order-button");

    if (!button) {
        return;
    }

    placeDemoOrder(
        button.dataset.symbol,
        Number(button.dataset.signalCode)
    );
});

updateNotificationStatus();
loadOverview();
setInterval(loadOverview, 60000);
setInterval(() => loadChart(selectedSymbol), 5000);
