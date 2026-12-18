"""Opening Range Breakout (after Zarattini & Aziz, 2023, "Can Day Trading Really Be Profitable?").

Every day: take the first `or_minutes` after 09:30 ET. If that range closed up -> long, down ->
short, flat -> no trade. Enter at the open of the next bar. Stop at the other end of the opening
range ("or") or a fraction of the 14-day ATR ("atr"). Target `target_r` x risk (10R ~ hold to the
close), otherwise exit at the close of the 15:55 bar. Same costs model as the main engine:
slippage ticks on every fill and commission per contract per side. Stop is assumed hit first if a
bar touches both stop and target.
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import date, time, timedelta

from .bars import Bar
from .params import INSTRUMENTS

RTH_OPEN, RTH_CLOSE = time(9, 30), time(16, 0)


@dataclass(frozen=True)
class ORBParams:
    instrument: str = "MNQ"
    tick_size: float = 0.25
    bar_minutes: int = 5
    or_minutes: int = 5
    stop_mode: str = "or"          # "or" (other side of opening range) or "atr"
    atr_frac: float = 0.10         # stop distance = atr_frac * ATR14 when stop_mode == "atr"
    target_r: float | None = 10.0  # None = no target, exit at the close
    exit_time: time = time(15, 55)  # exit at the close of the bar that opens at this time
    risk_pct: float = 0.5
    max_leverage: float = 4.0      # notional cap (contracts * price * point value <= equity * this)
    slippage_ticks: int = 1
    commission_per_side: float | None = None
    starting_equity: float = 50_000.0
    max_missing_bars: int = 2

    @property
    def point_value(self) -> float:
        return INSTRUMENTS[self.instrument][0]

    @property
    def commission(self) -> float:
        return self.commission_per_side if self.commission_per_side is not None else INSTRUMENTS[self.instrument][1]


def _rth(bars: list[Bar]) -> list[Bar]:
    return [b for b in bars if RTH_OPEN <= b.ts.time() < RTH_CLOSE]


def daily_atr(bars_by_day: dict[date, list[Bar]], n: int = 14) -> dict[date, float | None]:
    """ATR(n) known before each day's open (true range of RTH sessions)."""
    out, trs, prev_close = {}, [], None
    for d in sorted(bars_by_day):
        rth = _rth(bars_by_day[d])
        out[d] = sum(trs[-n:]) / n if len(trs) >= n else None
        if not rth:
            continue
        hi, lo, cl = max(b.high for b in rth), min(b.low for b in rth), rth[-1].close
        tr = hi - lo if prev_close is None else max(hi - lo, abs(hi - prev_close), abs(lo - prev_close))
        trs.append(tr)
        prev_close = cl
    return out


def run_orb_day(day_bars: list[Bar], p: ORBParams, equity: float, atr: float | None) -> dict | None:
    """Simulate one day. Returns a trade record, a skip record, or None if the day has no session."""
    rth = _rth(day_bars)
    if not rth:
        return None
    d = rth[0].ts.date()
    # completeness check
    have = {b.ts.time() for b in rth}
    t, missing = rth[0].ts.replace(hour=9, minute=30), 0
    while t.time() < RTH_CLOSE:
        if t.time() not in have:
            missing += 1
        t += timedelta(minutes=p.bar_minutes)
    if missing > p.max_missing_bars:
        return {"date": d.isoformat(), "skip_reason": "data_gap"}

    n_or = max(1, p.or_minutes // p.bar_minutes)
    if len(rth) <= n_or:
        return {"date": d.isoformat(), "skip_reason": "short_day"}
    orb = rth[:n_or]
    o, c = orb[0].open, orb[-1].close
    hi, lo = max(b.high for b in orb), min(b.low for b in orb)
    if c == o:
        return {"date": d.isoformat(), "skip_reason": "doji"}
    dirn = 1 if c > o else -1
    entry_bar = rth[n_or]
    planned = entry_bar.open
    if p.stop_mode == "atr":
        if not atr:
            return {"date": d.isoformat(), "skip_reason": "no_atr"}
        stop = planned - dirn * p.atr_frac * atr
    else:
        stop = lo if dirn == 1 else hi
    risk = dirn * (planned - stop)
    if risk <= 0:
        return {"date": d.isoformat(), "skip_reason": "gap_through_stop"}
    pv = p.point_value
    qty = math.floor(equity * p.risk_pct / 100 / (risk * pv) + 1e-9)
    qty = min(qty, math.floor(equity * p.max_leverage / (planned * pv)))
    if qty < 1:
        return {"date": d.isoformat(), "skip_reason": "size_zero"}
    slip = p.slippage_ticks * p.tick_size
    fill = planned + dirn * slip
    target = planned + dirn * p.target_r * risk if p.target_r else None

    exit_px, reason, exit_bar = None, None, None
    for k, b in enumerate(rth[n_or:]):
        if (b.low <= stop) if dirn == 1 else (b.high >= stop):
            gap = (b.open < stop) if dirn == 1 else (b.open > stop)
            exit_px, reason = (b.open if gap and k > 0 else stop), "stop"
        elif target is not None and ((b.high >= target) if dirn == 1 else (b.low <= target)):
            gap = (b.open > target) if dirn == 1 else (b.open < target)
            exit_px, reason = (b.open if gap and k > 0 else target), "target"
        elif b.ts.time() >= p.exit_time:
            exit_px, reason = b.close, "close"
        if reason:
            exit_bar = b
            break
    if reason is None:
        exit_bar = rth[-1]
        exit_px, reason = exit_bar.close, "end_of_data"
    adj = exit_px - dirn * slip
    pnl = (adj - fill) * dirn * pv * qty - 2 * p.commission * qty
    risk_dollars = qty * risk * pv
    return {
        "date": d.isoformat(), "session": f"orb{p.or_minutes}", "direction": "LONG" if dirn == 1 else "SHORT",
        "entry_time": entry_bar.ts.isoformat(), "entry": fill, "stop": stop, "target": target or "",
        "contracts": qty, "exit_time": exit_bar.ts.isoformat(), "exit_reason": reason,
        "result_R": pnl / risk_dollars, "pnl": pnl, "skip_reason": "",
    }


def run_orb(bars_by_day: dict[date, list[Bar]], p: ORBParams, days: list[date] | None = None):
    """Returns (trades, records, days_tested)."""
    atrs = daily_atr(bars_by_day)
    equity = p.starting_equity
    trades, records, tested = [], [], []
    for d in sorted(days if days is not None else bars_by_day):
        rec = run_orb_day(bars_by_day.get(d, []), p, equity, atrs.get(d))
        if rec is None:
            continue
        tested.append(d)
        records.append(rec)
        if not rec["skip_reason"]:
            trades.append(rec)
            equity += rec["pnl"]
    return trades, records, tested
