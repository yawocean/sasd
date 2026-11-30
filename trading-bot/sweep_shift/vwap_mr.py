"""VWAP mean reversion (intraday). Research engine.

Session VWAP and the volume-weighted std-dev of typical price around it build bands
VWAP +/- k*sd. Between `start` and `last_entry`, a 5m close beyond a band fades back:
close > VWAP + k*sd -> short, close < VWAP - k*sd -> long, entered at that close.
Target = VWAP at entry time; stop = entry -/+ stop_sd*sd. Exit at 15:55 at the latest.
Stop assumed first if a bar touches both. One position at a time, `max_trades` per day.
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import date

from .bars import Bar
from .params import INSTRUMENTS

OPEN, CLOSE = 9 * 60 + 30, 16 * 60


@dataclass(frozen=True)
class VwapParams:
    instrument: str = "MNQ"
    tick_size: float = 0.25
    k: float = 2.0
    stop_sd: float = 1.0
    start: int = 10 * 60
    last_entry: int = 15 * 60 + 30
    exit_min: int = 15 * 60 + 55
    max_trades: int = 3
    min_sd_ticks: int = 8
    risk_pct: float = 0.5
    max_leverage: float = 4.0
    slippage_ticks: int = 1
    starting_equity: float = 50_000.0


def _m(b: Bar) -> int:
    return b.ts.hour * 60 + b.ts.minute


def run_vwap(bars_by_day: dict[date, list[Bar]], p: VwapParams, days=None):
    pv, comm = INSTRUMENTS[p.instrument]
    slip = p.slippage_ticks * p.tick_size
    equity, trades, tested = p.starting_equity, [], []
    for d in sorted(days if days is not None else bars_by_day):
        rth = [b for b in bars_by_day.get(d, []) if OPEN <= _m(b) < CLOSE]
        if len(rth) < 70:
            continue
        tested.append(d)
        sw = swp = swp2 = 0.0
        pos, n, entry, stop, tgt, qty, risk_d, et = 0, 0, 0, 0, 0, 0, 0, None
        for b in rth:
            t = _m(b) + 5
            if pos:
                hit_stop = b.low <= stop if pos == 1 else b.high >= stop
                hit_tgt = b.high >= tgt if pos == 1 else b.low <= tgt
                px, why = None, None
                if hit_stop: px, why = stop, "stop"
                elif hit_tgt: px, why = tgt, "target"
                elif t >= p.exit_min + 5: px, why = b.close, "close"
                if why:
                    pnl = (px - pos * slip - entry) * pos * pv * qty - 2 * comm * qty
                    trades.append({"date": d.isoformat(), "entry_time": et, "exit_reason": why,
                                   "result_R": pnl / risk_d, "pnl": pnl, "direction": "LONG" if pos == 1 else "SHORT"})
                    equity += pnl
                    pos = 0
            w = b.volume or 1.0
            tp = (b.high + b.low + b.close) / 3
            sw += w; swp += w * tp; swp2 += w * tp * tp
            vwap = swp / sw
            sd = math.sqrt(max(swp2 / sw - vwap * vwap, 0))
            if pos or n >= p.max_trades or not (p.start <= t <= p.last_entry) or sd < p.min_sd_ticks * p.tick_size:
                continue
            d_ = -1 if b.close > vwap + p.k * sd else 1 if b.close < vwap - p.k * sd else 0
            if not d_:
                continue
            entry_px = b.close
            risk = p.stop_sd * sd
            q = min(math.floor(equity * p.risk_pct / 100 / (risk * pv)), math.floor(equity * p.max_leverage / (entry_px * pv)))
            if q < 1:
                continue
            pos, n, qty = d_, n + 1, q
            entry = entry_px + d_ * slip
            stop, tgt = entry_px - d_ * risk, vwap
            risk_d, et = q * risk * pv, b.ts.isoformat()
    return trades, tested
