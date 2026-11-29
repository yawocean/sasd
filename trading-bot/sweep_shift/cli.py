"""Command line: backtest, compare entry modes, tune in-sample, make synthetic data."""
from __future__ import annotations

import argparse
import itertools
import sys
from dataclasses import replace
from datetime import time

from .backtest import run_backtest, split_days, write_log
from .bars import group_by_day, load_csv, synthetic_bars, write_csv
from .news import load_news
from .params import INSTRUMENTS, Params
from .report import format_full, summarize, table

DISCLAIMER = ("Research / paper trading only. Not financial advice. "
              "Backtests are hypothetical and do not predict live results.")


def _common(ap: argparse.ArgumentParser) -> None:
    ap.add_argument("--data", required=True, help="CSV of 5m bars: timestamp,open,high,low,close[,volume]")
    ap.add_argument("--news", help="CSV of high-impact events: datetime,event[,impact]")
    ap.add_argument("--tz", default="America/New_York", help="zone for naive timestamps")
    ap.add_argument("--label", choices=["open", "close"], default="open",
                    help="whether bar timestamps mark the bar open or close")
    ap.add_argument("--instrument", choices=sorted(INSTRUMENTS), default="MNQ")
    ap.add_argument("--mode", choices=["A", "B"], default="A")
    ap.add_argument("--entry-fib", type=float, default=0.705)
    ap.add_argument("--risk-pct", type=float, default=0.5)
    ap.add_argument("--equity", type=float, default=50_000.0)
    ap.add_argument("--commission", type=float, help="USD per contract per side (default: per instrument)")
    ap.add_argument("--slippage-ticks", type=int, default=1)
    ap.add_argument("--breakeven", action="store_true", help="move stop to breakeven at +1R")
    ap.add_argument("--partial", action="store_true", help="take 50%% at EQ of the PSH-PSL range")
    ap.add_argument("--trade-news-days", action="store_true",
                    help="do NOT skip high-impact days (blackout still applies)")
    ap.add_argument("--no-eq-filter", action="store_true", help="variant: allow entries on either side of EQ")
    ap.add_argument("--target-r", type=float, help="variant: fixed R-multiple target instead of opposite level")
    ap.add_argument("--window-end", default="11:00", help="HH:MM, last bar open for new setups (exclusive)")
    ap.add_argument("--hard-flat", default="11:30", help="HH:MM, flatten at bar ending at/after this time")
    ap.add_argument("--fvg-confirm", type=int, default=2, help="FVG may form up to BOS + n bars")
    ap.add_argument("--preset", choices=["spec", "v1"], default="spec",
                    help="v1 = research pick: A, no EQ filter, 2R target, window 11:15, flat 12:00, fvg+4")
    ap.add_argument("--split", type=float, default=0.7,
                    help="in-sample fraction of days (0 or 1 = no split)")


def _hm(s: str) -> time:
    h, m = s.split(":")
    return time(int(h), int(m))


def _params(a) -> Params:
    p = Params(instrument=a.instrument, entry_mode=a.mode, entry_fib=a.entry_fib,
               risk_pct=a.risk_pct, starting_equity=a.equity, commission_per_side=a.commission,
               slippage_ticks=a.slippage_ticks, breakeven_at_1r=a.breakeven,
               partial_at_range_eq=a.partial, skip_news_days=not a.trade_news_days,
               eq_filter=not a.no_eq_filter, target_r=a.target_r, window_end=_hm(a.window_end),
               hard_flat=_hm(a.hard_flat), fvg_confirm_bars=a.fvg_confirm)
    if a.preset == "v1":
        p = replace(p, entry_mode="A", eq_filter=False, target_r=2.0, window_end=time(11, 15),
                    hard_flat=time(12, 0), fvg_confirm_bars=4)
    p.validate()
    return p


def _load(a):
    days = group_by_day(load_csv(a.data, tz=a.tz, label=a.label))
    news = load_news(a.news, tz=a.tz) if a.news else []
    if not a.news:
        print("WARNING: no --news calendar given, so CPI/NFP/FOMC days are NOT skipped.\n", file=sys.stderr)
    return days, news


def _splits(a, days):
    all_days = sorted(days)
    if 0 < a.split < 1:
        is_d, oos_d = split_days(all_days, a.split)
        return [("in-sample", is_d), ("out-of-sample", oos_d)]
    return [("all data", all_days)]


def cmd_backtest(a) -> None:
    days, news = _load(a)
    p = _params(a)
    all_records = []
    for name, ds in _splits(a, days):
        res = run_backtest(days, p, news, ds)
        all_records.extend(res.records)
        label = f"{name}: {ds[0]} .. {ds[-1]}" if ds else name
        print(format_full(f"{label} | mode {p.entry_mode}"
                          + (f" fib {p.entry_fib}" if p.entry_mode == "B" else ""), res))
        print()
    if a.log:
        write_log(all_records, a.log)
        print(f"setup log written to {a.log}")


def _variants():
    return [("A push-out", dict(entry_mode="A")),
            ("B 0.62", dict(entry_mode="B", entry_fib=0.62)),
            ("B 0.705", dict(entry_mode="B", entry_fib=0.705)),
            ("B 0.79", dict(entry_mode="B", entry_fib=0.79))]


def cmd_compare(a) -> None:
    days, news = _load(a)
    base = _params(a)
    rows = []
    for name, ds in _splits(a, days):
        for vname, over in _variants():
            res = run_backtest(days, replace(base, **over), news, ds)
            s = summarize(res.trades, res.days_tested)
            rows.append([name, vname, s["trades"], f"{100 * s['win_rate']:.1f}%", s["expectancy_R"],
                         s["total_R"], s["max_dd_R"], s["trades_per_month"]])
    print(table(["sample", "entry", "trades", "win", "exp R", "total R", "maxDD R", "per month"], rows))


GRID = {
    "swing_n": [2, 3],
    "bos_timeout": [8, 12, 16],
    "disp_mult": [1.0, 1.2, 1.5],
    "pullback_timeout": [6, 10, 14],
}


def cmd_optimize(a) -> None:
    days, news = _load(a)
    base = _params(a)
    if not 0 < a.split < 1:
        sys.exit("optimize needs --split between 0 and 1")
    is_d, oos_d = split_days(sorted(days), a.split)
    keys = list(GRID)
    results = []
    for combo in itertools.product(*(GRID[k] for k in keys)):
        p = replace(base, **dict(zip(keys, combo)))
        s = summarize(run_backtest(days, p, news, is_d).trades, is_d)
        results.append((s, combo))
    eligible = [r for r in results if r[0]["trades"] >= a.min_trades]
    if not eligible:
        sys.exit(f"no combination reached {a.min_trades} in-sample trades; get more data or lower --min-trades")
    eligible.sort(key=lambda r: r[0]["expectancy_R"], reverse=True)
    print(f"Top in-sample combinations ({is_d[0]} .. {is_d[-1]}). Big swings between neighbours = fragile.")
    print(table([*keys, "trades", "exp R", "maxDD R"],
                [[*c, s["trades"], s["expectancy_R"], s["max_dd_R"]] for s, c in eligible[:10]]))
    best = dict(zip(keys, eligible[0][1]))
    oos = run_backtest(days, replace(base, **best), news, oos_d)
    print(f"\nChosen on in-sample only: {best}")
    print(format_full(f"UNTOUCHED out-of-sample: {oos_d[0]} .. {oos_d[-1]}", oos))


def cmd_convert(a) -> None:
    from .convert import convert
    n_in, n_out = convert(a.input, a.out, a.format, a.tz, a.label, 5, a.in_minutes, a.histdata_tz)
    print(f"read {n_in} bars from {len(a.input)} file(s), wrote {n_out} 5m bars to {a.out}")


def cmd_alerts(a) -> None:
    from .fomc import fomc_events
    from .live import (ConsoleNotifier, ListNotifier, MultiNotifier, NtfyNotifier, SignalBot,
                       TelegramNotifier, fetch_yahoo, replay, run_live)
    from .presets import silver_bullet, v1

    base = Params(instrument=a.instrument, risk_pct=a.risk_pct, starting_equity=a.equity)
    if a.strategy == "v1":
        sessions = [v1(base)]
    elif a.strategy == "silver_bullet":
        base = replace(base, max_daily_loss_r=2.0)
        sessions = silver_bullet(base)
    else:
        sessions = [base]
    news = load_news(a.news, tz=a.tz) if a.news else fomc_events()

    targets = []
    if a.ntfy_topic:
        targets.append(NtfyNotifier(a.ntfy_topic, a.ntfy_server))
    if a.telegram_chat:
        targets.append(TelegramNotifier(a.telegram_chat))
    notifier = MultiNotifier(*targets)
    if not targets and not a.replay:
        print("WARNING: no --ntfy-topic or --telegram-chat given, alerts only print here.\n")

    if a.test_notify:
        notifier.send("Sweep&Shift test", "If you see this on your phone, alerts work.", "high", "white_check_mark")
        return

    label = a.symbol.replace("=F", "")
    if a.replay:
        sink = ListNotifier() if a.quiet else ConsoleNotifier()
        bot = SignalBot(sessions, base, sink, a.equity, news, verbose=a.verbose, symbol_label=label)
        bars = load_csv(a.replay, tz=a.tz)
        if a.replay_from:
            bars = [b for b in bars if b.ts.date().isoformat() >= a.replay_from]
        if a.replay_to:
            bars = [b for b in bars if b.ts.date().isoformat() <= a.replay_to]
        replay(bot, bars)
        if a.quiet:
            for t, m, _ in sink.sent:
                print(f"{t}: {m}")
        return

    bot = SignalBot(sessions, base, notifier, a.equity, news, verbose=a.verbose, symbol_label=label)
    print(f"Signal bot: {a.strategy} on {a.symbol} (free Yahoo data, ~10 min delayed). Ctrl+C to stop.")
    try:
        run_live(bot, lambda: fetch_yahoo(a.symbol), a.interval)
    except KeyboardInterrupt:
        print("stopped")


def cmd_synth(a) -> None:
    bars = synthetic_bars(days=a.days, seed=a.seed)
    write_csv(bars, a.out)
    print(f"wrote {len(bars)} synthetic bars ({a.days} days) to {a.out}. Random walk: for testing code only.")


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser(prog="sweep_shift", description="Sweep & Shift strategy. " + DISCLAIMER)
    sub = ap.add_subparsers(dest="cmd", required=True)

    b = sub.add_parser("backtest", help="run the strategy and print stats")
    _common(b)
    b.add_argument("--log", help="write every setup (traded or not) to this CSV")
    b.set_defaults(fn=cmd_backtest)

    c = sub.add_parser("compare", help="Mode A vs Mode B at 0.62 / 0.705 / 0.79")
    _common(c)
    c.set_defaults(fn=cmd_compare)

    o = sub.add_parser("optimize", help="grid search on in-sample, report untouched out-of-sample")
    _common(o)
    o.add_argument("--min-trades", type=int, default=30)
    o.set_defaults(fn=cmd_optimize)

    v = sub.add_parser("convert", help="merge vendor exports (Dukascopy web, HistData, generic) into 5m ET CSV")
    v.add_argument("--input", nargs="+", required=True, help="one or more files, e.g. monthly downloads")
    v.add_argument("--out", required=True)
    v.add_argument("--format", choices=["auto", "dukascopy", "histdata", "generic"], default="auto")
    v.add_argument("--tz", default="America/New_York", help="zone for naive timestamps (generic / Dukascopy 'Local time')")
    v.add_argument("--label", choices=["open", "close"], default="open")
    v.add_argument("--in-minutes", type=int, default=1, help="bar size of the input (generic format only)")
    v.add_argument("--histdata-tz", default="America/New_York",
                   help="clock of HistData files; NSXUSD follows New York time, use EST for a fixed UTC-5 clock")
    v.set_defaults(fn=cmd_convert)

    al = sub.add_parser("alerts", help="phone alert bot: signals only, never places orders")
    al.add_argument("--strategy", choices=["v1", "spec", "silver_bullet"], default="v1",
                    help="v1 = research pick (default). silver_bullet = 3 windows/day, EXPERIMENTAL, not yet backtested")
    al.add_argument("--symbol", default="NQ=F", help="Yahoo symbol (NQ=F, ES=F)")
    al.add_argument("--instrument", choices=sorted(INSTRUMENTS), default="MNQ", help="contract used for sizing")
    al.add_argument("--equity", type=float, default=50_000.0, help="your (paper) account size for sizing")
    al.add_argument("--risk-pct", type=float, default=0.5)
    al.add_argument("--ntfy-topic", help="ntfy topic name (pick a long random one)")
    al.add_argument("--ntfy-server", default="https://ntfy.sh")
    al.add_argument("--telegram-chat", help="Telegram chat id (token from TELEGRAM_TOKEN env var)")
    al.add_argument("--news", help="CSV of high-impact events (default: built-in FOMC 2023-2026)")
    al.add_argument("--tz", default="America/New_York")
    al.add_argument("--verbose", action="store_true", help="also alert on sweeps and armed setups")
    al.add_argument("--interval", type=int, default=60, help="seconds between data polls")
    al.add_argument("--test-notify", action="store_true", help="send one test push and exit")
    al.add_argument("--replay", help="CSV of 5m bars: run them through the bot to preview alerts")
    al.add_argument("--replay-from", help="YYYY-MM-DD")
    al.add_argument("--replay-to", help="YYYY-MM-DD")
    al.add_argument("--quiet", action="store_true", help=argparse.SUPPRESS)
    al.set_defaults(fn=cmd_alerts)

    s = sub.add_parser("synth", help="write synthetic random-walk data for testing")
    s.add_argument("--out", required=True)
    s.add_argument("--days", type=int, default=120)
    s.add_argument("--seed", type=int, default=7)
    s.set_defaults(fn=cmd_synth)

    a = ap.parse_args(argv)
    print(DISCLAIMER + "\n", file=sys.stderr)
    a.fn(a)


if __name__ == "__main__":
    main()
