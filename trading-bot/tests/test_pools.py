from dataclasses import replace
from datetime import date, timedelta

import pytest

from sweep_shift.bars import Bar
from sweep_shift.params import Params
from sweep_shift.pools import PoolSession, build_pools, tjr_sessions
from tests.test_strategy import DAY, _b, _times, scripted_day

PREV = DAY - timedelta(days=1)


def prev_day(high=130, low=100):
    bars = []
    for t in _times("09:30", "15:55"):
        h, l = 115, 112
        if t == "10:00":
            h = high
        if t == "14:00":
            l = low
        bars.append(_b(t, 113, h, l, 113, PREV))
    return bars


def am_params(**kw):
    return replace(tjr_sessions(Params())[1], **kw)            # ny_am window 09:30-11:30, flat 12:00


def run(day_bars, prev, p):
    s = PoolSession(p, 50_000, (), build_pools(day_bars, prev, p.window_start))
    for b in day_bars:
        s.on_bar(b)
        if s.done:
            break
    s.finish()
    return s


def test_pdl_sweep_targets_nearest_untaken_pool():
    s = run(scripted_day(), prev_day(), am_params())
    rec = s.records[-1]
    assert rec["level"] == "PDL"
    assert rec["direction"] == "LONG" and rec["target"] == 130      # PDH is the nearest pool with >= 2R
    assert rec["exit_reason"] == "target"


def test_breakout_consumes_pool():
    over = {"09:50": (102, 102.5, 98, 99), "09:55": (99, 103, 98.5, 102.5)}   # closes below PDL first
    s = run(scripted_day(overrides=over), prev_day(), am_params())
    assert s.trade is None
    assert all(r.get("level") != "PDL" for r in s.records)


def test_fallback_fixed_r_when_no_pool_far_enough():
    s = run(scripted_day(), prev_day(high=110), am_params(target_r=2.0))   # PDH 110 < 2R away
    assert s.records[-1]["target"] == pytest.approx(105 + 2 * 8)


def test_no_target_skips_without_fallback():
    s = run(scripted_day(), prev_day(high=110), am_params())
    assert s.trade is None and s.records[-1]["skip_reason"] == "no_target"


def test_entry_mode_c_limits_at_fvg_midpoint():
    s = run(scripted_day(), prev_day(), am_params(entry_mode="C", eq_filter=False))
    assert s.trade is not None and s.trade.planned_entry == pytest.approx(103.5)   # FVG [103, 104]


def test_pools_only_after_they_form():
    london = [_b(t, 120, 121, 119, 120) for t in _times("02:00", "04:55")]
    day = london + scripted_day()
    am = {p.name for p in build_pools(day, prev_day(), am_params().window_start)}
    assert am == {"PDH", "PDL", "LondonH", "LondonL"}            # NY AM range not formed yet
    pm = {p.name for p in build_pools(day, prev_day(), tjr_sessions(Params())[2].window_start)}
    assert {"NYAMH", "NYAML"} <= pm
    ldn = {p.name for p in build_pools(day, prev_day(), tjr_sessions(Params())[0].window_start)}
    assert ldn == {"PDH", "PDL"}                                  # London range forms after 05:00


def test_deeper_resweep_of_same_pool_restarts_setup():
    over = {"09:55": (101, 103, 98.5, 102.5)}        # wicks below the first sweep, closes back above PDL
    s = run(scripted_day(overrides=over), prev_day(), am_params())
    rec = s.records[-1]
    assert rec["level"] == "PDL" and rec["sweep_extreme"] == 98.5
    assert rec["exit_reason"] == "target"
