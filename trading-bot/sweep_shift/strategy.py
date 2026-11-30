"""Sweep & Shift session state machine (spec sections 4-7, 10, 11).

One Session instance per trading day. Feed it that day's 5m bars in order with
on_bar(); call finish() after the last bar. Fills are simulated on bar data:

* Mode A enters at the trigger bar's close.
* Mode B rests a limit at level(entry_fib); the limit price used on a bar is the
  one computed after the previous bar (no look-ahead). It follows point_0 until
  point_0 freezes.
* If a bar touches both stop and target, the stop is assumed hit first.
* On a Mode B fill bar only the stop is checked (the high may have printed
  before the fill).
* Every fill pays slippage_ticks adversely; commission is charged per side.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from datetime import datetime, timedelta

from .bars import Bar
from .params import Params

LONG, SHORT = 1, -1

IDLE = "IDLE"
WATCH_SWEEP = "WATCH_SWEEP"
WAIT_BOS = "WAIT_BOS"
MARK_ZONE = "MARK_ZONE"
WAIT_PULLBACK = "WAIT_PULLBACK"
WAIT_TRIGGER = "WAIT_TRIGGER"
IN_TRADE = "IN_TRADE"
DONE = "DONE"

LOG_FIELDS = [
    "date", "session", "direction", "PSH", "PSL", "sweep_time", "sweep_extreme", "bos_time",
    "structure_level", "fvg_top", "fvg_bottom", "fib_point_0", "fib_point_1",
    "pullback_depth_pct", "ifvg_confluence", "entry_mode", "entry_time", "entry",
    "stop", "target", "contracts", "planned_R", "result_R", "pnl", "exit_time",
    "exit_reason", "skip_reason", "level",
]


@dataclass
class FVG:
    top: float
    bottom: float
    middle_idx: int


@dataclass
class Trade:
    direction: int
    entry_time: datetime
    planned_entry: float
    fill: float
    stop: float
    initial_stop: float
    target: float
    contracts: int
    risk_dollars: float
    open_qty: int
    partial_level: float | None = None
    partial_done: bool = False
    be_done: bool = False
    pnl: float = 0.0
    reasons: list[str] = field(default_factory=list)
    exit_time: datetime | None = None

    @property
    def result_r(self) -> float:
        return self.pnl / self.risk_dollars


class Session:
    def __init__(self, params: Params, equity: float, blackouts=()):
        params.validate()
        self.p = params
        self.equity = equity
        self.blackouts = list(blackouts)
        self.bars: list[Bar] = []
        self.psh: float | None = None
        self.psl: float | None = None
        self.state = IDLE
        self.records: list[dict] = []
        self.trade: Trade | None = None
        self.session_skip: str | None = None
        self._rec: dict | None = None
        self._tick = params.tick_size
        self._slip = params.slippage_ticks * params.tick_size
        # per-setup working state
        self.dir = 0
        self.sweep_idx = self.bos_idx = self.mark_idx = -1
        self.p1 = self.p0 = self.structure = 0.0
        self.last_ext = -1
        self.frozen = False
        self.fvg: FVG | None = None
        self.pb_extreme: float | None = None
        self.limit_price: float | None = None

    # ------------------------------------------------------------------ public
    @property
    def done(self) -> bool:
        return self.state == DONE

    def on_bar(self, bar: Bar) -> None:
        p = self.p
        if self.bars and bar.ts <= self.bars[-1].ts:
            raise ValueError("bars must be strictly increasing in time")
        i = len(self.bars)
        self.bars.append(bar)
        t = bar.ts.time()

        if p.premarket_start <= t < p.premarket_end:
            self.psh = bar.high if self.psh is None else max(self.psh, bar.high)
            self.psl = bar.low if self.psl is None else min(self.psl, bar.low)
            return

        if self.state == IDLE:
            if t < p.window_start:
                return
            if self.psh is None:
                self.session_skip = "no_premarket_data"
                self.state = DONE
                return
            self.state = WATCH_SWEEP

        if self.state != DONE:
            self._step(i, bar)

        if self.state != DONE and self._bar_end(bar).time() >= p.hard_flat:
            self._flatten(bar)

    def finish(self) -> None:
        """End of data for the day."""
        if self.state == IN_TRADE and self.bars:
            last = self.bars[-1]
            self._exit(self.trade.open_qty, last.close, "end_of_data", self._bar_end(last))
        elif self._rec is not None:
            self._end_setup("end_of_data", DONE)
        self.state = DONE

    # ----------------------------------------------------------------- helpers
    def _bar_end(self, bar: Bar) -> datetime:
        return bar.ts + timedelta(minutes=self.p.bar_minutes)

    def _in_window(self, bar: Bar) -> bool:
        return self.p.window_start <= bar.ts.time() < self.p.window_end

    def _in_blackout(self, start: datetime, end: datetime) -> bool:
        return any(s <= end and start <= e for s, e in self.blackouts)

    def _sweep_dir(self, bar: Bar) -> int:
        m = self.p.min_sweep_ticks * self._tick
        low = bar.low < self.psl - m and bar.close > self.psl
        high = bar.high > self.psh + m and bar.close < self.psh
        if low and high:          # outside bar sweeping both sides: ambiguous, ignore
            return 0
        return LONG if low else SHORT if high else 0

    def _is_swing_high(self, i: int) -> bool:
        n, b = self.p.swing_n, self.bars
        if i - n < 0 or i + n >= len(b):
            return False
        return all(b[i].high > b[j].high for j in range(i - n, i + n + 1) if j != i)

    def _is_swing_low(self, i: int) -> bool:
        n, b = self.p.swing_n, self.bars
        if i - n < 0 or i + n >= len(b):
            return False
        return all(b[i].low < b[j].low for j in range(i - n, i + n + 1) if j != i)

    def _structure_level(self, sweep_idx: int, d: int) -> float | None:
        """Most recent swing (confirmed by the sweep bar) before the sweep."""
        n = self.p.swing_n
        for i in range(sweep_idx - n, n - 1, -1):
            if d == LONG and self._is_swing_high(i):
                return self.bars[i].high
            if d == SHORT and self._is_swing_low(i):
                return self.bars[i].low
        return None

    def _is_displacement(self, i: int) -> bool:
        prev = self.bars[max(0, i - self.p.disp_lookback):i]
        if not prev:
            return False
        avg = sum(b.body for b in prev) / len(prev)
        return self.bars[i].body >= self.p.disp_mult * avg

    def _breaks_p1(self, bar: Bar) -> bool:
        return bar.low < self.p1 if self.dir == LONG else bar.high > self.p1

    def _fib(self, r: float) -> float:
        return self.p0 - r * (self.p0 - self.p1)

    def _update_leg(self, i: int, bar: Bar) -> None:
        if self.frozen:
            return
        new = bar.high > self.p0 if self.dir == LONG else bar.low < self.p0
        if new:
            self.p0 = bar.high if self.dir == LONG else bar.low
            self.last_ext = i
        elif i - self.last_ext >= self.p.freeze_bars:
            self.frozen = True

    def _track_depth(self, bar: Bar) -> None:
        x = bar.low if self.dir == LONG else bar.high
        if self.pb_extreme is None:
            self.pb_extreme = x
        else:
            self.pb_extreme = min(self.pb_extreme, x) if self.dir == LONG else max(self.pb_extreme, x)

    def _find_fvg(self) -> FVG | None:
        b, d = self.bars, self.dir
        last_c = min(self.bos_idx + self.p.fvg_confirm_bars, len(b) - 1)
        min_size = self.p.min_fvg_ticks * self._tick - 1e-9
        best, best_dist = None, None
        for a in range(self.sweep_idx, last_c - 1):
            c = a + 2
            if d == LONG:
                bottom, top = b[a].high, b[c].low
            else:
                bottom, top = b[c].high, b[a].low
            if top - bottom >= min_size and top > bottom:
                dist = abs((a + 1) - self.bos_idx)
                if best_dist is None or dist < best_dist:
                    best, best_dist = FVG(top, bottom, a + 1), dist
        return best

    def _ifvg_confluence(self) -> bool:
        """Opposite-direction FVG formed before the sweep, later closed fully through."""
        b, d = self.bars, self.dir
        for a in range(0, self.sweep_idx - 2):
            c = a + 2
            if d == LONG and b[a].low > b[c].high:
                edge = b[a].low
                if any(b[k].close > edge for k in range(c + 1, self.bos_idx + 1)):
                    return True
            if d == SHORT and b[a].high < b[c].low:
                edge = b[a].high
                if any(b[k].close < edge for k in range(c + 1, self.bos_idx + 1)):
                    return True
        return False

    # ------------------------------------------------------------ setup records
    def _new_record(self, bar: Bar) -> dict:
        rec = dict.fromkeys(LOG_FIELDS, "")
        rec.update(date=bar.ts.date().isoformat(), session=self.p.session_name, direction="LONG" if self.dir == LONG else "SHORT",
                   PSH=self.psh, PSL=self.psl, sweep_time=bar.ts.isoformat(),
                   sweep_extreme=self.p1, entry_mode=self.p.entry_mode)
        return rec

    def _fill_rec_levels(self) -> None:
        rec = self._rec
        if rec is None or self.bos_idx < 0:
            return
        rec["fib_point_0"] = self.p0
        rec["fib_point_1"] = self.p1
        if self.pb_extreme is not None and self.p0 != self.p1:
            rec["pullback_depth_pct"] = round(100 * (self.p0 - self.pb_extreme) / (self.p0 - self.p1), 1)

    def _end_setup(self, reason: str | None, state: str) -> None:
        if self._rec is not None:
            if reason:
                self._rec["skip_reason"] = reason
            self._fill_rec_levels()
            self.records.append(self._rec)
            self._rec = None
        self.state = state

    def _skip(self, reason: str) -> bool:
        self._end_setup(reason, DONE)
        return False

    # ------------------------------------------------------------------ states
    def _step(self, i: int, bar: Bar) -> None:
        {
            WATCH_SWEEP: self._watch,
            WAIT_BOS: self._wait_bos,
            MARK_ZONE: self._mark_zone,
            WAIT_PULLBACK: self._wait_pullback,
            WAIT_TRIGGER: self._wait_trigger,
            IN_TRADE: self._manage,
        }[self.state](i, bar)

    def _watch(self, i: int, bar: Bar) -> None:
        if not self._in_window(bar):
            if bar.ts.time() >= self.p.window_end:
                self.state = DONE
            return
        d = self._sweep_dir(bar)
        if d:
            self._start_setup(i, bar, d)

    def _start_setup(self, i: int, bar: Bar, d: int) -> None:
        if self._rec is not None:
            self._end_setup("superseded_by_new_sweep", WATCH_SWEEP)
        self.dir = d
        self.sweep_idx = i
        self.bos_idx = self.mark_idx = -1
        self.p1 = bar.low if d == LONG else bar.high
        self.fvg = None
        self.pb_extreme = None
        self.limit_price = None
        self._rec = self._new_record(bar)
        self.structure = self._structure_level(i, d)
        if self.structure is None:
            self._end_setup("no_structure_level", WATCH_SWEEP)
            return
        self._rec["structure_level"] = self.structure
        self.state = WAIT_BOS

    def _wait_bos(self, i: int, bar: Bar) -> None:
        if not self._in_window(bar):
            self._end_setup("window_closed", DONE)
            return
        nd = self._sweep_dir(bar)
        if nd:                                   # most recent sweep wins
            self._start_setup(i, bar, nd)
            return
        if self._breaks_p1(bar):
            self._end_setup("sweep_extreme_broken", WATCH_SWEEP)
            return
        if i - self.sweep_idx > self.p.bos_timeout:
            self._end_setup("bos_timeout", WATCH_SWEEP)
            return
        closes_past = (bar.close > self.structure) if self.dir == LONG else (bar.close < self.structure)
        if closes_past and self._is_displacement(i):
            self.bos_idx = i
            self._rec["bos_time"] = bar.ts.isoformat()
            leg = self.bars[self.sweep_idx:i + 1]
            if self.dir == LONG:
                self.p0 = max(b.high for b in leg)
                self.last_ext = max(k for k, b in enumerate(leg) if b.high == self.p0) + self.sweep_idx
            else:
                self.p0 = min(b.low for b in leg)
                self.last_ext = max(k for k, b in enumerate(leg) if b.low == self.p0) + self.sweep_idx
            self.frozen = False
            self._rec["ifvg_confluence"] = self._ifvg_confluence()
            self.state = MARK_ZONE
            self._mark_zone(i, bar)

    def _mark_zone(self, i: int, bar: Bar) -> None:
        if i > self.bos_idx:
            if not self._in_window(bar):
                self._end_setup("window_closed", DONE)
                return
            if self._breaks_p1(bar):
                self._end_setup("sweep_extreme_broken", WATCH_SWEEP)
                self._watch(i, bar)
                return
            self._update_leg(i, bar)
        if i < self.bos_idx + self.p.fvg_confirm_bars:
            return
        fvg = self._find_fvg()
        if fvg is None:
            self._end_setup("no_fvg", WATCH_SWEEP)
            return
        self.fvg = fvg
        self._rec["fvg_top"] = fvg.top
        self._rec["fvg_bottom"] = fvg.bottom
        self.mark_idx = i
        self.state = WAIT_PULLBACK
        if self.p.entry_mode == "B":
            self.limit_price = self._fib(self.p.entry_fib)
        elif self.p.entry_mode == "C":
            self.limit_price = (fvg.top + fvg.bottom) / 2      # consequent encroachment (FVG 50%)

    def _wait_pullback(self, i: int, bar: Bar) -> None:
        if self.p.entry_mode in ("B", "C"):
            self._wait_limit(i, bar)
            return
        self._update_leg(i, bar)
        self._track_depth(bar)
        if self._breaks_p1(bar):
            self._end_setup("point_1_broken", DONE)
            return
        if not self._in_window(bar):
            self._end_setup("window_closed", DONE)
            return
        if i - self.mark_idx > self.p.pullback_timeout:
            self._end_setup("pullback_timeout", DONE)
            return
        touched = bar.low <= self.fvg.top if self.dir == LONG else bar.high >= self.fvg.bottom
        if touched:
            self.state = WAIT_TRIGGER
            self._check_trigger(i, bar)

    def _wait_trigger(self, i: int, bar: Bar) -> None:
        self._update_leg(i, bar)
        self._track_depth(bar)
        if self._breaks_p1(bar):
            self._end_setup("point_1_broken", DONE)
            return
        if not self._in_window(bar):
            self._end_setup("window_closed", DONE)
            return
        if i - self.mark_idx > self.p.pullback_timeout:
            self._end_setup("pullback_timeout", DONE)
            return
        self._check_trigger(i, bar)

    def _check_trigger(self, i: int, bar: Bar) -> None:
        out = bar.close > self.fvg.top if self.dir == LONG else bar.close < self.fvg.bottom
        if out:
            self._try_enter(bar.close, self._bar_end(bar))

    def _wait_limit(self, i: int, bar: Bar) -> None:
        d = self.dir
        if not self._in_window(bar):
            self._end_setup("window_closed", DONE)
            return
        if i - self.mark_idx > self.p.pullback_timeout:
            self._end_setup("pullback_timeout", DONE)
            return
        lim = self.limit_price
        touched = bar.low <= lim if d == LONG else bar.high >= lim
        gapped_through_p1 = bar.open <= self.p1 if d == LONG else bar.open >= self.p1
        blocked = self._in_blackout(bar.ts, self._bar_end(bar))
        if touched and not gapped_through_p1 and not blocked:
            self._track_depth(bar)
            planned = min(bar.open, lim) if d == LONG else max(bar.open, lim)
            if self._try_enter(planned, bar.ts):
                self._manage(i, bar, fill_bar=True)
            return
        self._track_depth(bar)
        if self._breaks_p1(bar):
            self._end_setup("point_1_broken", DONE)
            return
        self._update_leg(i, bar)
        if self.p.entry_mode == "B":
            self.limit_price = self._fib(self.p.entry_fib)

    # ------------------------------------------------------------------- trade
    def _pick_target(self, planned: float, risk: float) -> float | None:
        """Spec: opposite premarket level. Variant: fixed R multiple."""
        d = self.dir
        if self.p.target_r is not None:
            return planned + d * self.p.target_r * risk
        return self.psh if d == LONG else self.psl

    def _try_enter(self, planned: float, when: datetime) -> bool:
        p, d = self.p, self.dir
        eq = self._fib(0.5)
        if self.p.eq_filter and d * (eq - planned) <= 0:
            return self._skip("not_in_discount" if d == LONG else "not_in_premium")
        stop = self.p1 - d * p.stop_buffer
        risk = abs(planned - stop)
        target = self._pick_target(planned, risk)
        if target is None:
            return self._skip("no_target")
        reward = d * (target - planned)
        if risk <= 0 or reward + 1e-9 < p.min_rr * risk:
            return self._skip("rr_below_min")
        if self._in_blackout(when, when):
            return self._skip("news_blackout")
        contracts = math.floor(self.equity * p.risk_pct / 100 / (risk * p.point_value) + 1e-9)
        if contracts < 1:
            return self._skip("size_zero")   # never widen the stop to fit
        fill = planned + d * self._slip
        tr = Trade(direction=d, entry_time=when, planned_entry=planned, fill=fill, stop=stop,
                   initial_stop=stop, target=target, contracts=contracts,
                   risk_dollars=contracts * risk * p.point_value, open_qty=contracts)
        tr.pnl -= p.commission * contracts
        if p.partial_at_range_eq:
            lvl = (self.psh + self.psl) / 2
            if d * (lvl - fill) > 0 and d * (target - lvl) > 0 and contracts >= 2:
                tr.partial_level = lvl
        self.trade = tr
        self._rec.update(entry_time=when.isoformat(), entry=fill, stop=stop, target=target,
                         contracts=contracts, planned_R=round(reward / risk, 3))
        self._fill_rec_levels()
        self.state = IN_TRADE
        return True

    def _manage(self, i: int, bar: Bar, fill_bar: bool = False) -> None:
        tr, d = self.trade, self.trade.direction
        if (bar.low <= tr.stop) if d == LONG else (bar.high >= tr.stop):
            gap = (bar.open < tr.stop) if d == LONG else (bar.open > tr.stop)
            px = bar.open if (gap and not fill_bar) else tr.stop
            reason = "breakeven" if tr.be_done else "stop"
            self._exit(tr.open_qty, px, reason, bar.ts)
            return
        if fill_bar:
            return
        if tr.partial_level is not None and not tr.partial_done:
            lvl = tr.partial_level
            if (bar.high >= lvl) if d == LONG else (bar.low <= lvl):
                tr.partial_done = True
                self._exit(tr.open_qty // 2, lvl, "partial", bar.ts)
        if (bar.high >= tr.target) if d == LONG else (bar.low <= tr.target):
            gap = (bar.open > tr.target) if d == LONG else (bar.open < tr.target)
            self._exit(tr.open_qty, bar.open if gap else tr.target, "target", bar.ts)
            return
        if self.p.breakeven_at_1r and not tr.be_done:
            r = abs(tr.planned_entry - tr.initial_stop)
            fav = (bar.high - tr.planned_entry) if d == LONG else (tr.planned_entry - bar.low)
            if fav >= r:
                tr.stop = tr.fill
                tr.be_done = True

    def _exit(self, qty: int, px: float, reason: str, when: datetime) -> None:
        tr, p = self.trade, self.p
        d = tr.direction
        adj = px - d * self._slip
        tr.pnl += (adj - tr.fill) * d * p.point_value * qty - p.commission * qty
        tr.open_qty -= qty
        tr.reasons.append(reason)
        if tr.open_qty == 0:
            tr.exit_time = when
            self._rec.update(result_R=round(tr.result_r, 4), pnl=round(tr.pnl, 2),
                             exit_time=when.isoformat(), exit_reason="+".join(tr.reasons))
            self._end_setup(None, DONE)

    def _flatten(self, bar: Bar) -> None:
        if self.state == IN_TRADE:
            self._exit(self.trade.open_qty, bar.close, "hard_flat", self._bar_end(bar))
        elif self._rec is not None:
            self._end_setup("hard_flat", DONE)
        self.state = DONE
