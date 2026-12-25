import json
import math
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen


ROOT = Path(__file__).resolve().parents[1]
DATA_DIR = ROOT / "docs" / "data"
CHART_DIR = DATA_DIR / "charts"
METRICS_FILE = DATA_DIR / "metrics.json"
LIVE_MIN_ACCURACY = 50.0
ATR_SL = 1.5
ATR_TP = 2.0

MARKETS = {
    "XAUUSD": "GC=F",
    "USDJPY": "JPY=X",
    "EURUSD": "EURUSD=X",
    "GBPUSD": "GBPUSD=X",
}


def fetch_json(url):
    last_error = None

    for attempt in range(3):
        try:
            request = Request(
                url,
                headers={
                    "Accept": "application/json",
                    "User-Agent": "Mozilla/5.0",
                },
            )
            with urlopen(request, timeout=30) as response:
                return json.loads(response.read().decode("utf-8"))
        except (HTTPError, URLError, TimeoutError, json.JSONDecodeError) as error:
            last_error = error
            if attempt < 2:
                time.sleep(2 ** attempt)

    raise RuntimeError(f"Failed to fetch {url}: {last_error}")


def fetch_yahoo(symbol):
    query = urlencode({
        "interval": "15m",
        "range": "5d",
        "includePrePost": "false",
    })
    hosts = [
        "query2.finance.yahoo.com",
        "query1.finance.yahoo.com",
    ]

    last_error = None

    for host in hosts:
        url = f"https://{host}/v8/finance/chart/{symbol}?{query}"

        try:
            payload = fetch_json(url)
            result = payload["chart"]["result"][0]
            timestamps = result["timestamp"]
            quote = result["indicators"]["quote"][0]
            rows = []

            for index, timestamp in enumerate(timestamps):
                values = [
                    quote[key][index]
                    for key in ("open", "high", "low", "close")
                ]

                if any(value is None for value in values):
                    continue

                rows.append({
                    "time": datetime.fromtimestamp(
                        timestamp,
                        timezone.utc,
                    ).isoformat(),
                    "open": float(values[0]),
                    "high": float(values[1]),
                    "low": float(values[2]),
                    "close": float(values[3]),
                })

            if len(rows) < 60:
                raise RuntimeError(f"Not enough candles for {symbol}.")

            return rows, result["meta"]["regularMarketPrice"]
        except (KeyError, IndexError, TypeError, RuntimeError) as error:
            last_error = error

    raise RuntimeError(f"Could not read Yahoo data for {symbol}: {last_error}")


def ema_series(values, span):
    alpha = 2 / (span + 1)
    result = [float(values[0])]

    for value in values[1:]:
        result.append(alpha * value + (1 - alpha) * result[-1])

    return result


def rsi_series(values, period=14):
    result = [None] * len(values)
    gains = []
    losses = []

    for index in range(1, len(values)):
        change = values[index] - values[index - 1]
        gains.append(max(change, 0))
        losses.append(max(-change, 0))

    if len(gains) < period:
        return result

    average_gain = sum(gains[:period]) / period
    average_loss = sum(losses[:period]) / period
    result[period] = (
        100
        if average_loss == 0
        else 100 - (100 / (1 + average_gain / average_loss))
    )

    for index in range(period + 1, len(values)):
        gain = gains[index - 1]
        loss = losses[index - 1]
        average_gain = (average_gain * (period - 1) + gain) / period
        average_loss = (average_loss * (period - 1) + loss) / period
        result[index] = (
            100
            if average_loss == 0
            else 100 - (100 / (1 + average_gain / average_loss))
        )

    return result


def atr_series(rows, period=14):
    true_ranges = []

    for index, row in enumerate(rows):
        if index == 0:
            true_ranges.append(row["high"] - row["low"])
            continue

        previous_close = rows[index - 1]["close"]
        true_ranges.append(max(
            row["high"] - row["low"],
            abs(row["high"] - previous_close),
            abs(row["low"] - previous_close),
        ))

    result = [None] * len(rows)

    if len(true_ranges) < period:
        return result

    average = sum(true_ranges[:period]) / period
    result[period - 1] = average

    for index in range(period, len(rows)):
        average = (average * (period - 1) + true_ranges[index]) / period
        result[index] = average

    return result


def indicators(rows):
    closes = [row["close"] for row in rows]
    ema20 = ema_series(closes, 20)
    ema50 = ema_series(closes, 50)
    ema12 = ema_series(closes, 12)
    ema26 = ema_series(closes, 26)
    macd = [fast - slow for fast, slow in zip(ema12, ema26)]
    macd_signal = ema_series(macd, 9)
    rsi = rsi_series(closes)
    atr = atr_series(rows)

    return {
        "ema20": ema20,
        "ema50": ema50,
        "macd": macd,
        "macd_signal": macd_signal,
        "rsi": rsi,
        "atr": atr,
    }


def signal_analysis(latest, signal):
    if signal == 1:
        return (
            "BUY BIAS: EMA20 is above EMA50, MACD is above its signal, "
            "and RSI is above 50."
        )

    if signal == -1:
        return (
            "SELL BIAS: EMA20 is below EMA50, MACD is below its signal, "
            "and RSI is below 50."
        )

    ema_bias = "bullish" if latest["ema20"] > latest["ema50"] else "bearish"
    macd_bias = (
        "bullish"
        if latest["macd"] > latest["macd_signal"]
        else "bearish"
    )
    rsi_bias = "bullish" if latest["rsi"] > 50 else "bearish"

    return (
        "WAIT: indicators are not aligned. "
        f"EMA is {ema_bias}, MACD is {macd_bias}, "
        f"and RSI is {rsi_bias}."
    )


def build_market(symbol, yahoo_symbol, metrics):
    rows, live_price = fetch_yahoo(yahoo_symbol)
    closed = rows[:-1]
    current = rows[-1]
    values = indicators(closed)
    latest = {
        "ema20": values["ema20"][-1],
        "ema50": values["ema50"][-1],
        "macd": values["macd"][-1],
        "macd_signal": values["macd_signal"][-1],
        "rsi": values["rsi"][-1],
        "atr": values["atr"][-1],
    }

    if any(value is None or not math.isfinite(value) for value in latest.values()):
        raise RuntimeError(f"Indicators are incomplete for {symbol}.")

    score = 0
    score += 1 if latest["ema20"] > latest["ema50"] else -1
    score += 1 if latest["macd"] > latest["macd_signal"] else -1
    score += 1 if latest["rsi"] > 50 else -1
    signal = 1 if score >= 3 else -1 if score <= -3 else 0
    accuracy = metrics["XAUUSD"]["win_rate"] if symbol == "XAUUSD" else None
    approved = (
        signal != 0
        and accuracy is not None
        and accuracy >= LIVE_MIN_ACCURACY
    )

    if signal == 0:
        analysis = signal_analysis(latest, signal)
    elif approved:
        analysis = signal_analysis(latest, signal)
    elif accuracy is None:
        analysis = (
            "LOW CONFIDENCE: raw V9 signal found, but no "
            "V9 backtest accuracy is available."
        )
    else:
        analysis = (
            "LOW CONFIDENCE: raw V9 signal found, but historical "
            f"accuracy {accuracy:.2f}% is below the "
            f"{LIVE_MIN_ACCURACY:.0f}% approval gate."
        )

    entry = float(live_price)
    stop = None
    target = None

    if signal == 1:
        stop = entry - latest["atr"] * ATR_SL
        target = entry + latest["atr"] * ATR_TP
    elif signal == -1:
        stop = entry + latest["atr"] * ATR_SL
        target = entry - latest["atr"] * ATR_TP

    chart = []

    for index, row in enumerate(closed[-60:], start=len(closed) - 60):
        chart.append({
            "time": row["time"],
            "open": row["open"],
            "high": row["high"],
            "low": row["low"],
            "close": row["close"],
            "ema20": values["ema20"][index],
            "ema50": values["ema50"][index],
        })

    chart.append({
        "time": current["time"],
        "open": current["open"],
        "high": current["high"],
        "low": current["low"],
        "close": float(live_price),
        "ema20": latest["ema20"],
        "ema50": latest["ema50"],
        "live": True,
    })

    signal_name = {-1: "SELL", 0: "WAIT", 1: "BUY"}[signal]

    return {
        "symbol": symbol,
        "candle_time": closed[-1]["time"],
        "close": round(closed[-1]["close"], 5),
        "bid": round(float(live_price), 5),
        "ask": round(float(live_price), 5),
        "signal": signal_name,
        "signal_code": signal,
        "approved": approved,
        "signal_status": (
            "APPROVED"
            if approved
            else "LOW CONFIDENCE"
            if signal != 0
            else "WAIT"
        ),
        "ema20": round(latest["ema20"], 5),
        "ema50": round(latest["ema50"], 5),
        "macd": round(latest["macd"], 6),
        "macd_signal": round(latest["macd_signal"], 6),
        "rsi": round(latest["rsi"], 2),
        "atr": round(latest["atr"], 5),
        "stop": round(stop, 5) if stop is not None else None,
        "target": round(target, 5) if target is not None else None,
        "accuracy": accuracy,
        "accuracy_gate": LIVE_MIN_ACCURACY,
        "analysis": analysis,
        "chart": chart,
    }


def unavailable_market(symbol):
    return {
        "symbol": symbol,
        "candle_time": None,
        "close": None,
        "bid": None,
        "ask": None,
        "signal": "WAIT",
        "signal_code": 0,
        "approved": False,
        "signal_status": "WAIT",
        "ema20": None,
        "ema50": None,
        "macd": None,
        "macd_signal": None,
        "rsi": None,
        "atr": None,
        "stop": None,
        "target": None,
        "accuracy": None,
        "accuracy_gate": LIVE_MIN_ACCURACY,
        "analysis": "Live snapshot unavailable for this synthetic index.",
        "chart": [],
    }


def write_json(path, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(payload, indent=2, ensure_ascii=True) + "\n",
        encoding="utf-8",
    )


def main():
    generated_at = datetime.now(timezone.utc).isoformat()
    metrics = json.loads(METRICS_FILE.read_text(encoding="utf-8"))
    markets = {}

    for symbol, yahoo_symbol in MARKETS.items():
        markets[symbol] = build_market(symbol, yahoo_symbol, metrics)

    markets["Boom 100 Index"] = unavailable_market("Boom 100 Index")
    markets["Crash 100 Index"] = unavailable_market("Crash 100 Index")

    overview = {
        "generated_at": generated_at,
        "source": "GitHub Actions static snapshot",
        "update_frequency": "Every 15 minutes",
        "signals": [
            markets[symbol]
            for symbol in (
                "XAUUSD",
                "USDJPY",
                "EURUSD",
                "GBPUSD",
                "Boom 100 Index",
                "Crash 100 Index",
            )
        ],
        "backtests": {
            "XAUUSD": metrics["XAUUSD"],
            "Boom 100 Index": metrics["Boom 100 Index"],
        },
        "paper": metrics["paper"],
    }

    write_json(DATA_DIR / "overview.json", overview)

    for symbol, market in markets.items():
        write_json(CHART_DIR / f"{symbol}.json", market)


if __name__ == "__main__":
    main()
