"""TJR-style liquidity-pool model (mechanical reconstruction, see README).

Pools: previous day RTH high/low, Asia (prev 20:00-24:00 ET), London (02:00-05:00),
NY AM (09:30-12:00), each usable only after it has formed. A sweep = a wick through a
pool with a close back inside; the pool then counts as "taken" (no longer a target) but
can be swept again, deeper, which restarts the setup (as in Sweep & Shift). A close
beyond the pool breaks it for good (no more setups from it). Then the usual
BOS + displacement -> FVG -> entry, stop beyond the sweep wick, target = nearest
untaken pool on the other side that gives >= min_rr, else a fixed-R fallback.
"""
from __future__ import annotations

from dataclasses import dataclass, replace
from datetime import date, datetime, time

from .bars import Bar
from .params import Params
from .strategy import LONG, SHORT, Session


@dataclass
class Pool:
    price: float
    side: int          # +1 = buy-side liquidity (a high), -1 = sell-side (a low)
    name: str
    active_from: time  # pool exists only from this time on (same day)
    taken: bool = False   # traded through at least once: no longer a target
    broken: bool = False  # a bar closed beyond it: no more sweeps from it


def _hl(bars: list[Bar], start: time, end: time):
    sel = [b for b in bars if start <= b.ts.time() < end]
    if not sel:
        return None
    return max(b.high for b in sel), min(b.low for b in sel)


def build_pools(day_bars: list[Bar], prev_bars: list[Bar], window_start: time) -> list[Pool]:
    pools: list[Pool] = []

    def add(hl, name, active):
        if hl is not None and active <= window_start:
            pools.append(Pool(hl[0], 1, name + "H", active))
            pools.append(Pool(hl[1], -1, name + "L", active))

    add(_hl(prev_bars, time(9, 30), time(16, 0)), "PD", time(0, 0))
    add(_hl(prev_bars, time(20, 0), time(23, 59, 59)), "Asia", time(0, 0))
    add(_hl(day_bars, time(2, 0), time(5, 0)), "London", time(5, 0))
    add(_hl(day_bars, time(9, 30), time(12, 0)), "NYAM", time(12, 0))
    return pools


class PoolSession(Session):
    def __init__(self, params: Params, equity: float, blackouts=(), pools: list[Pool] | None = None):
        super().__init__(params, equity, blackouts)
        self.pools = pools or []
        highs = [p.price for p in self.pools if p.side == 1]
        lows = [p.price for p in self.pools if p.side == -1]
        # only used for logging and for the IDLE "have levels" check
        self.psh = max(highs) if highs else None
        self.psl = min(lows) if lows else None
        self._swept: Pool | None = None

    def _active(self, bar: Bar):
        t = bar.ts.time()
        return [p for p in self.pools if not p.broken and p.active_from <= t]

    def _sweep_dir(self, bar: Bar) -> int:
        m = self.p.min_sweep_ticks * self._tick
        act = self._active(bar)
        lows = [p for p in act if p.side == -1 and bar.low < p.price - m and bar.close > p.price]
        highs = [p for p in act if p.side == 1 and bar.high > p.price + m and bar.close < p.price]
        if lows and highs:
            return 0
        if lows:
            self._swept = min(lows, key=lambda p: p.price)
            return LONG
        if highs:
            self._swept = max(highs, key=lambda p: p.price)
            return SHORT
        return 0

    def _start_setup(self, i, bar, d):
        super()._start_setup(i, bar, d)
        rec = self._rec if self._rec is not None else (self.records[-1] if self.records else None)
        if rec is not None and self._swept is not None:
            rec["level"] = self._swept.name

    def _pick_target(self, planned: float, risk: float):
        d = self.dir
        t = self.bars[-1].ts.time()
        need = self.p.min_rr * risk
        cands = [p.price for p in self.pools
                 if not p.taken and p.active_from <= t and p.side == d and d * (p.price - planned) >= need - 1e-9]
        if cands:
            return min(cands, key=lambda x: d * (x - planned))
        if self.p.target_r is not None:
            return planned + d * self.p.target_r * risk
        return None

    def on_bar(self, bar: Bar) -> None:
        super().on_bar(bar)
        t = bar.ts.time()
        for p in self.pools:
            if p.active_from <= t:
                if (p.side == 1 and bar.high > p.price) or (p.side == -1 and bar.low < p.price):
                    p.taken = True
                if (p.side == 1 and bar.close > p.price) or (p.side == -1 and bar.close < p.price):
                    p.broken = True


# trading windows (levels come from the pools, so there is no premarket range)
#          name       window start  window end   hard flat
TJR_WINDOWS = [
    ("london", time(3, 0), time(5, 0), time(6, 0)),
    ("ny_am", time(9, 30), time(11, 30), time(12, 0)),
    ("ny_pm", time(13, 30), time(15, 30), time(15, 55)),
]


def tjr_sessions(base: Params, windows=TJR_WINDOWS) -> list[Params]:
    return [replace(base, session_name=n, premarket_start=a, premarket_end=a,
                    window_start=a, window_end=b, hard_flat=c)
            for n, a, b, c in windows]


def pool_factory(sp: Params, equity: float, blackouts, day: date, day_bars: list[Bar], prev_bars: list[Bar]):
    return PoolSession(sp, equity, blackouts, build_pools(day_bars, prev_bars, sp.window_start))
