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
    """True if more than p.max_missing_bars bar slots between levels start and hard flat are missing."""
    if not day_bars:
        return True
    d = day_bars[0].ts.date()
    tz = day_bars[0].ts.tzinfo
    have = {b.ts.time() for b in day_bars}
    t = datetime.combine(d, p.premarket_start, tzinfo=tz)
    end = datetime.combine(d, p.hard_flat, tzinfo=tz)
    missing = 0
    while t < end:
        if t.time() not in have:
            missing += 1
            if missing > p.max_missing_bars:
                return True
        t += timedelta(minutes=p.bar_minutes)
    return False


def run_backtest(bars_by_day: dict[date, list[Bar]], params: Params,
                 news: list[NewsEvent] | None = None,
                 days: list[date] | None = None,
                 sessions: list[Params] | None = None,
                 session_factory=None) -> BacktestResult:
    """Run one Session per configured session per day (default: just `params`).

    Day-level rules (news skip, weekly pause, daily loss stop, equity) come from `params`.
    Sessions on the same day run in list order and must not overlap in time.
    """
    sessions = sessions or [params]
    for sp in (params, *sessions):
        sp.validate()
    news_days = by_day(news or [])
    res = BacktestResult(params=params)
    equity = params.starting_equity
    week_r: dict[tuple[int, int], float] = {}

    all_days = sorted(bars_by_day)
    prev_of = {d: (all_days[k - 1] if k else None) for k, d in enumerate(all_days)}
    for day in sorted(days if days is not None else bars_by_day):
        dbars = bars_by_day.get(day, [])
        prev_bars = bars_by_day.get(prev_of.get(day), []) if prev_of.get(day) else []
        if not any(sp.premarket_start <= b.ts.time() < sp.hard_flat for sp in sessions for b in dbars):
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
        blackouts = blackout_windows(events, params.blackout_before_min, params.blackout_after_min)
        day_r = 0.0
        for sp in sessions:
            if day_r <= -params.max_daily_loss_r:
                res.skipped_days.append((day, "daily_loss_stop"))
                break
            if week_r.get(wk, 0.0) <= -params.max_weekly_loss_r:
                res.skipped_days.append((day, "weekly_loss_pause"))
                break
            if _has_gap(dbars, sp):
                res.skipped_days.append((day, "data_gap"))
                continue
            sess = (session_factory(sp, equity, blackouts, day, dbars, prev_bars) if session_factory
                    else Session(sp, equity, blackouts))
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
                day_r += sess.trade.result_r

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
