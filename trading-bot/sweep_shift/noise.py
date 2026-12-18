"""Intraday momentum with a noise area (after Zarattini, Aziz & Barbon, 2024, "Beat the Market").

For each time-of-day t, sigma(t) = mean over the last `lookback` days of |close(t)/open - 1|.
Band: upper = max(open, prev_close) * (1 + mult*sigma), lower = min(open, prev_close) * (1 - mult*sigma).
At each check time (every `check_every` minutes from 10:00): close above upper -> long,
below lower -> short (flip allowed). Exit when price crosses back through the stop
(max(upper, VWAP) for longs, min(lower, VWAP) for shorts) at a check, or at 15:55.
Sized so a 1-sigma move risks `risk_pct` of equity (capped by leverage). Costs per side.
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import date, time

from .bars import Bar
from .params import INSTRUMENTS

OPEN, CLOSE = 9 * 60 + 30, 16 * 60


@dataclass(frozen=True)
class NoiseParams:
    instrument: str = "MNQ"
    tick_size: float = 0.25
    lookback: int = 14
    mult: float = 1.0
    check_every: int = 30
    first_check: int = 10 * 60
    exit_min: int = 15 * 60 + 55
    risk_pct: float = 0.5
    max_leverage: float = 4.0
    slippage_ticks: int = 1
    starting_equity: float = 50_000.0

    @property
    def pv(self): return INSTRUMENTS[self.instrument][0]

    @property
    def comm(self): return INSTRUMENTS[self.instrument][1]


def _m(b: Bar) -> int:
    return b.ts.hour * 60 + b.ts.minute


def run_noise(bars_by_day: dict[date, list[Bar]], p: NoiseParams, days=None):
    """Returns (trades, days_tested). Each trade dict has result_R, pnl, entry_time, exit_reason."""
    all_days = sorted(bars_by_day)
    moves: dict[date, dict[int, float]] = {}
    closes: dict[date, float] = {}
    for d in all_days:
        rth = [b for b in bars_by_day[d] if OPEN <= _m(b) < CLOSE]
        if len(rth) < 70:
            continue
        o = rth[0].open
        moves[d] = {_m(b) + 5: abs(b.close / o - 1) for b in rth}
        closes[d] = rth[-1].close
    valid = [d for d in all_days if d in moves]
    want = set(days) if days is not None else set(valid)
    equity, trades, tested = p.starting_equity, [], []
    slip = p.slippage_ticks * p.tick_size
    for k, d in enumerate(valid):
        if k < p.lookback or d not in want:
            continue
        hist = valid[k - p.lookback:k]
        rth = [b for b in bars_by_day[d] if OPEN <= _m(b) < CLOSE]
        o, pc = rth[0].open, closes[hist[-1]]
        tested.append(d)
        pos, entry, qty, risk_d, entry_t, pnl_day = 0, 0.0, 0, 0.0, None, []
        vol = vwap_num = 0.0
        for b in rth:
            typ = (b.high + b.low + b.close) / 3
            w = b.volume or 1.0
            vol += w; vwap_num += typ * w
            vwap = vwap_num / vol
            t = _m(b) + 5                                   # bar close time
            if t > p.exit_min + 5:
                break
            sig = sum(moves[h].get(t, 0) for h in hist) / p.lookback
            up = max(o, pc) * (1 + p.mult * sig)
            lo = min(o, pc) * (1 - p.mult * sig)
            last_bar = t >= p.exit_min + 5 or b is rth[-1]
            check = t >= p.first_check and (t - OPEN) % p.check_every == 0
            px = b.close

            def close_pos(reason):
                nonlocal pos
                adj = px - pos * slip
                pnl = (adj - entry) * pos * p.pv * qty - p.comm * qty
                pnl_day.append(pnl)
                trades.append({"date": d.isoformat(), "entry_time": entry_t, "exit_reason": reason,
                               "result_R": (pnl - p.comm * qty) / risk_d if risk_d else 0.0, "pnl": pnl - p.comm * qty,
                               "direction": "LONG" if pos == 1 else "SHORT"})
                pos = 0

            if pos and last_bar:
                close_pos("close")
                break
            if pos and check:
                stop = max(up, vwap) if pos == 1 else min(lo, vwap)
                if (pos == 1 and px < stop) or (pos == -1 and px > stop):
                    close_pos("stop")
            if check and not last_bar:
                want_dir = 1 if px > up else -1 if px < lo else 0
                if want_dir and want_dir != pos:
                    if pos:
                        close_pos("flip")
                    risk_pts = max(sig * o * p.mult, p.tick_size * 4)
                    qty = min(math.floor(equity * p.risk_pct / 100 / (risk_pts * p.pv)),
                              math.floor(equity * p.max_leverage / (px * p.pv)))
                    if qty >= 1:
                        pos, entry = want_dir, px + want_dir * slip
                        risk_d = qty * risk_pts * p.pv
                        entry_t = b.ts.isoformat()
        equity += sum(pnl_day)
    return trades, tested
