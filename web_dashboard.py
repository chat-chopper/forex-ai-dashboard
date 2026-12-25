import argparse
import csv
import json
import mimetypes
import time
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import MetaTrader5 as mt5
import pandas as pd

from backtester_v9 import (
    ATR_SL,
    ATR_TP,
    TIMEFRAME,
    get_signal,
    prepare_data,
)


ROOT = Path(__file__).resolve().parent
SYMBOLS = [
    "XAUUSD",
    "USDJPY",
    "EURUSD",
    "GBPUSD",
    "Boom 100 Index",
    "Crash 100 Index",
]
BACKTEST_FILES = {
    "XAUUSD": ROOT / "XAUUSD_v9_trades.csv",
    "Boom 100 Index": ROOT / "Boom_100_Index_v9_trades.csv",
}
PAPER_FILE = ROOT / "paper_trades_v9.csv"
DEMO_ORDER_LOG = ROOT / "demo_orders_v9.csv"
CANDLE_COUNT = 200
CACHE_SECONDS = 60
LIVE_MIN_ACCURACY = 50.0
MAX_DEMO_VOLUME = 0.01
CACHE = {}
DEMO_ORDER_ENABLED = False


def json_response(handler, payload, status=200):
    body = json.dumps(payload, default=str).encode("utf-8")
    handler.send_response(status)
    handler.send_header("Content-Type", "application/json; charset=utf-8")
    handler.send_header("Content-Length", str(len(body)))
    handler.send_header("Cache-Control", "no-store")
    handler.send_header("Access-Control-Allow-Origin", "*")
    handler.end_headers()
    handler.wfile.write(body)


def append_demo_order(order):
    fieldnames = [
        "time",
        "symbol",
        "direction",
        "volume",
        "price",
        "sl",
        "tp",
        "ticket",
        "retcode",
        "comment",
    ]
    write_header = not DEMO_ORDER_LOG.exists()

    with DEMO_ORDER_LOG.open("a", newline="", encoding="utf-8") as file:
        writer = csv.DictWriter(file, fieldnames=fieldnames)

        if write_header:
            writer.writeheader()

        writer.writerow(order)


def send_file(handler, filename):
    path = ROOT / filename

    if not path.exists():
        handler.send_error(404)
        return

    content_type = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
    body = path.read_bytes()

    handler.send_response(200)
    handler.send_header("Content-Type", content_type)
    handler.send_header("Content-Length", str(len(body)))
    handler.end_headers()
    handler.wfile.write(body)


def metrics_from_csv(path):
    if not path.exists():
        return {
            "available": False,
            "trades": 0,
            "wins": 0,
            "losses": 0,
            "breakeven": 0,
            "win_rate": 0,
            "loss_rate": 0,
            "net_R": 0,
            "expectancy_R": 0,
            "profit_factor": None,
            "max_drawdown_R": 0,
        }

    trades = pd.read_csv(path)

    if "result_R" not in trades.columns or trades.empty:
        return {
            "available": True,
            "trades": 0,
            "wins": 0,
            "losses": 0,
            "breakeven": 0,
            "win_rate": 0,
            "loss_rate": 0,
            "net_R": 0,
            "expectancy_R": 0,
            "profit_factor": None,
            "max_drawdown_R": 0,
        }

    results = pd.to_numeric(trades["result_R"], errors="coerce").dropna()
    total = len(results)
    wins = int((results > 0).sum())
    losses = int((results < 0).sum())
    breakeven = int((results == 0).sum())
    gross_profit = float(results[results > 0].sum())
    gross_loss = abs(float(results[results < 0].sum()))

    profit_factor = (
        gross_profit / gross_loss
        if gross_loss > 0
        else None
    )

    equity = pd.concat(
        [pd.Series([0]), results.cumsum()],
        ignore_index=True,
    )
    running_peak = equity.cummax()
    drawdown = equity - running_peak

    return {
        "available": True,
        "trades": total,
        "wins": wins,
        "losses": losses,
        "breakeven": breakeven,
        "win_rate": round(wins / total * 100, 2) if total else 0,
        "loss_rate": round(losses / total * 100, 2) if total else 0,
        "net_R": round(float(results.sum()), 4),
        "expectancy_R": round(float(results.mean()), 4) if total else 0,
        "profit_factor": (
            round(profit_factor, 4)
            if profit_factor is not None
            else None
        ),
        "max_drawdown_R": round(float(abs(drawdown.min())), 4),
    }


def signal_analysis(row, signal):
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

    ema_bias = "bullish" if row["ema20"] > row["ema50"] else "bearish"
    macd_bias = "bullish" if row["macd"] > row["macd_signal"] else "bearish"
    rsi_bias = "bullish" if row["rsi"] > 50 else "bearish"

    return (
        "WAIT: indicators are not aligned. "
        f"EMA is {ema_bias}, MACD is {macd_bias}, "
        f"and RSI is {rsi_bias}."
    )


def get_symbol_data(symbol):
    if not mt5.symbol_select(symbol, True):
        raise RuntimeError(f"Could not select {symbol}.")

    rates = mt5.copy_rates_from_pos(
        symbol,
        TIMEFRAME,
        0,
        CANDLE_COUNT,
    )

    if rates is None or len(rates) < 60:
        raise RuntimeError(f"Not enough M15 data for {symbol}.")

    df = pd.DataFrame(rates)
    df["time"] = pd.to_datetime(df["time"], unit="s")
    current_candle = df.iloc[-1]
    df = df.iloc[:-1].copy()
    df = prepare_data(df)

    latest = df.iloc[-1]
    tick = mt5.symbol_info_tick(symbol)

    if tick is None:
        raise RuntimeError(f"Could not read current tick for {symbol}.")

    raw_signal = get_signal(latest)
    accuracy = None

    if symbol in BACKTEST_FILES:
        accuracy = metrics_from_csv(
            BACKTEST_FILES[symbol]
        )["win_rate"]

    signal = raw_signal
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

    atr = float(latest["atr"])
    entry = float(tick.ask if signal == 1 else tick.bid)

    stop = None
    target = None

    if signal == 1:
        stop = entry - atr * ATR_SL
        target = entry + atr * ATR_TP
    elif signal == -1:
        stop = entry + atr * ATR_SL
        target = entry - atr * ATR_TP

    chart = []

    for _, row in df.tail(60).iterrows():
        chart.append({
            "time": row["time"].isoformat(),
            "open": float(row["open"]),
            "high": float(row["high"]),
            "low": float(row["low"]),
            "close": float(row["close"]),
            "ema20": float(row["ema20"]),
            "ema50": float(row["ema50"]),
        })

    chart.append({
        "time": current_candle["time"].isoformat(),
        "open": float(current_candle["open"]),
        "high": float(current_candle["high"]),
        "low": float(current_candle["low"]),
        "close": float(current_candle["close"]),
        "ema20": float(latest["ema20"]),
        "ema50": float(latest["ema50"]),
        "live": True,
    })

    signal_name = {
        -1: "SELL",
        0: "WAIT",
        1: "BUY",
    }[signal]

    return {
        "symbol": symbol,
        "candle_time": latest["time"].isoformat(),
        "close": round(float(latest["close"]), 5),
        "bid": round(float(tick.bid), 5),
        "ask": round(float(tick.ask), 5),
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
        "ema20": round(float(latest["ema20"]), 5),
        "ema50": round(float(latest["ema50"]), 5),
        "macd": round(float(latest["macd"]), 6),
        "macd_signal": round(float(latest["macd_signal"]), 6),
        "rsi": round(float(latest["rsi"]), 2),
        "atr": round(atr, 5),
        "stop": round(stop, 5) if stop is not None else None,
        "target": round(target, 5) if target is not None else None,
        "accuracy": accuracy,
        "accuracy_gate": LIVE_MIN_ACCURACY,
        "analysis": analysis,
        "chart": chart,
    }


def get_overview():
    now = time.time()
    cached = CACHE.get("overview")

    if cached and now - cached[0] < CACHE_SECONDS:
        return cached[1]

    signals = []

    for symbol in SYMBOLS:
        try:
            signals.append(get_symbol_data(symbol))
        except Exception as error:
            signals.append({
                "symbol": symbol,
                "error": str(error),
            })

    backtests = {}

    for symbol, path in BACKTEST_FILES.items():
        backtests[symbol] = metrics_from_csv(path)

    for signal in signals:
        symbol = signal.get("symbol")

        if symbol in backtests:
            signal["accuracy"] = backtests[symbol]["win_rate"]
        else:
            signal["accuracy"] = None

    overview = {
        "generated_at": datetime.now().isoformat(),
        "demo_order_enabled": DEMO_ORDER_ENABLED,
        "signals": signals,
        "backtests": backtests,
        "paper": metrics_from_csv(PAPER_FILE),
    }

    CACHE["overview"] = (now, overview)
    return overview


def place_demo_order(symbol, signal_code, volume):
    if not DEMO_ORDER_ENABLED:
        raise PermissionError(
            "Demo order mode is disabled. Start the server with --demo-orders."
        )

    account = mt5.account_info()

    if account is None:
        raise RuntimeError("Could not read MetaTrader account information.")

    if account.trade_mode != mt5.ACCOUNT_TRADE_MODE_DEMO:
        raise PermissionError(
            "Demo order blocked: the active account is not demo."
        )

    if symbol not in SYMBOLS:
        raise ValueError("Unsupported symbol.")

    if signal_code not in (1, -1):
        raise ValueError("Only BUY or SELL signals can place a demo order.")

    if volume <= 0 or volume > MAX_DEMO_VOLUME:
        raise ValueError(
            f"Demo volume must be between 0 and {MAX_DEMO_VOLUME}."
        )

    latest = get_symbol_data(symbol)

    if latest["signal_code"] != signal_code:
        raise RuntimeError(
            "The live signal changed. Refresh and confirm the new signal."
        )

    tick = mt5.symbol_info_tick(symbol)

    if tick is None:
        raise RuntimeError(f"Could not read current tick for {symbol}.")

    order_type = (
        mt5.ORDER_TYPE_BUY
        if signal_code == 1
        else mt5.ORDER_TYPE_SELL
    )
    price = tick.ask if signal_code == 1 else tick.bid

    request = {
        "action": mt5.TRADE_ACTION_DEAL,
        "symbol": symbol,
        "volume": volume,
        "type": order_type,
        "price": price,
        "sl": latest["stop"],
        "tp": latest["target"],
        "deviation": 20,
        "magic": 909,
        "comment": "DARRELL THE BOT DEMO",
        "type_filling": mt5.ORDER_FILLING_IOC,
    }

    result = mt5.order_send(request)

    if result is None:
        raise RuntimeError(f"Demo order failed: {mt5.last_error()}")

    order = {
        "time": datetime.now().isoformat(),
        "symbol": symbol,
        "direction": "BUY" if signal_code == 1 else "SELL",
        "volume": volume,
        "price": price,
        "sl": latest["stop"],
        "tp": latest["target"],
        "ticket": result.order,
        "retcode": result.retcode,
        "comment": result.comment,
    }
    append_demo_order(order)

    if result.retcode != mt5.TRADE_RETCODE_DONE:
        raise RuntimeError(
            f"Demo order rejected: {result.retcode} {result.comment}"
        )

    return {
        "success": True,
        "ticket": result.order,
        "retcode": result.retcode,
        "symbol": symbol,
        "direction": order["direction"],
        "volume": volume,
        "price": price,
        "sl": latest["stop"],
        "tp": latest["target"],
    }


class DashboardHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/":
            send_file(self, "dashboard.html")
            return

        if path in {
            "/dashboard.html",
            "/dashboard.css",
            "/dashboard.js",
        }:
            send_file(self, path.lstrip("/"))
            return

        if path == "/api/overview":
            json_response(self, get_overview())
            return

        if path == "/api/chart":
            symbol = parse_qs(parsed.query).get("symbol", [""])[0]

            if symbol not in SYMBOLS:
                json_response(
                    self,
                    {"error": "Unsupported symbol."},
                    status=400,
                )
                return

            try:
                json_response(self, get_symbol_data(symbol))
            except Exception as error:
                json_response(
                    self,
                    {"error": str(error)},
                    status=500,
                )
            return

        self.send_error(404)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_POST(self):
        parsed = urlparse(self.path)

        if parsed.path != "/api/place_demo_order":
            self.send_error(404)
            return

        content_length = int(self.headers.get("Content-Length", "0"))

        if content_length <= 0:
            json_response(
                self,
                {"error": "Request body is required."},
                status=400,
            )
            return

        try:
            payload = json.loads(
                self.rfile.read(content_length).decode("utf-8")
            )
        except (json.JSONDecodeError, UnicodeDecodeError):
            json_response(
                self,
                {"error": "Invalid JSON request."},
                status=400,
            )
            return

        if not isinstance(payload, dict):
            json_response(
                self,
                {"error": "Request body must be a JSON object."},
                status=400,
            )
            return

        if payload.get("confirm") is not True:
            json_response(
                self,
                {"error": "Explicit confirmation is required."},
                status=400,
            )
            return

        try:
            result = place_demo_order(
                payload.get("symbol"),
                int(payload.get("signal_code")),
                float(payload.get("volume", 0.01)),
            )
            json_response(self, result)
        except (
            PermissionError,
            TypeError,
            ValueError,
            RuntimeError,
        ) as error:
            json_response(
                self,
                {"error": str(error)},
                status=400,
            )

    def log_message(self, format, *args):
        print(f"{self.address_string()} - {format % args}")


def parse_args():
    parser = argparse.ArgumentParser(
        description="Serve the DARRELL THE BOT dashboard. No live orders are sent."
    )
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument(
        "--demo-orders",
        action="store_true",
        help="Enable demo order placement. Live orders remain disabled.",
    )
    return parser.parse_args()


def main():
    global DEMO_ORDER_ENABLED

    args = parse_args()
    DEMO_ORDER_ENABLED = args.demo_orders

    if not mt5.initialize():
        raise RuntimeError(f"MT5 connection failed: {mt5.last_error()}")

    try:
        server = ThreadingHTTPServer(
            (args.host, args.port),
            DashboardHandler,
        )
        print(
            "Dashboard running at "
            f"http://{args.host}:{args.port}"
        )
        print(
            "Demo orders enabled."
            if DEMO_ORDER_ENABLED
            else "Demo order mode disabled."
        )
        print("Live orders remain disabled.")
        server.serve_forever()
    finally:
        mt5.shutdown()


if __name__ == "__main__":
    main()
