"""Day-by-day backtest with risk limits (spec sections 8, 12)."""
from __future__ import annotations

import csv
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from pathlib import Path

from .bars import Bar
from .news import NewsEvent, blackout_windows, by_day
from .params import Params
from .strategy import LOG_FIELDS, Session


@dataclass
class BacktestResult:
    params: Params
    records: list[dict] = field(default_factory=list)
    trades: list[dict] = field(default_factory=list)
    skipped_days: list[tuple[date, str]] = field(default_factory=list)
    days_tested: list[date] = field(default_factory=list)
    final_equity: float = 0.0


def _has_gap(day_bars: list[Bar], p: Params) -> bool:
    """True if any 5m slot between premarket start and hard-flat is missing."""
    if not day_bars:
        return True
    d = day_bars[0].ts.date()
    tz = day_bars[0].ts.tzinfo
    have = {b.ts.time() for b in day_bars}
    t = datetime.combine(d, p.premarket_start, tzinfo=tz)
    end = datetime.combine(d, p.hard_flat, tzinfo=tz)
    while t < end:
        if t.time() not in have:
            return True
        t += timedelta(minutes=p.bar_minutes)
    return False


def run_backtest(bars_by_day: dict[date, list[Bar]], params: Params,
                 news: list[NewsEvent] | None = None,
                 days: list[date] | None = None) -> BacktestResult:
    params.validate()
    news_days = by_day(news or [])
    res = BacktestResult(params=params)
    equity = params.starting_equity
    week_r: dict[tuple[int, int], float] = {}

    for day in sorted(days if days is not None else bars_by_day):
        dbars = bars_by_day.get(day, [])
        if not any(params.premarket_start <= b.ts.time() < params.hard_flat for b in dbars):
            continue                                  # not a session day (weekend, holiday)
        res.days_tested.append(day)
        wk = tuple(day.isocalendar()[:2])
        if week_r.get(wk, 0.0) <= -params.max_weekly_loss_r:
            res.skipped_days.append((day, "weekly_loss_pause"))
            continue
        events = news_days.get(day, [])
        if params.skip_news_days and events:
            res.skipped_days.append((day, "news_day:" + "/".join(e.name for e in events)))
            continue
        if _has_gap(dbars, params):
            res.skipped_days.append((day, "data_gap"))
            continue

        sess = Session(params, equity,
                       blackout_windows(events, params.blackout_before_min, params.blackout_after_min))
        for b in dbars:
            sess.on_bar(b)
            if sess.done:
                break
        sess.finish()
        if sess.session_skip:
            res.skipped_days.append((day, sess.session_skip))
        res.records.extend(sess.records)
        if sess.trade is not None:
            res.trades.extend(r for r in sess.records if r["entry"] != "")
            equity += sess.trade.pnl
            week_r[wk] = week_r.get(wk, 0.0) + sess.trade.result_r
        # max_daily_loss_r: with max 1 trade per session a single full stop (~ -1R)
        # already ends the day, so no extra check is needed here.

    res.final_equity = equity
    return res


def split_days(days: list[date], frac: float) -> tuple[list[date], list[date]]:
    days = sorted(days)
    k = int(len(days) * frac)
    return days[:k], days[k:]


def write_log(records: list[dict], path: str | Path) -> None:
    with open(path, "w", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=LOG_FIELDS)
        w.writeheader()
        for r in records:
            w.writerow(r)
