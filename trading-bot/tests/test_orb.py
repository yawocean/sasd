from dataclasses import replace
from datetime import date, datetime, timedelta

import pytest

from sweep_shift.bars import ET, Bar, group_by_day
from sweep_shift.orb import ORBParams, daily_atr, run_orb, run_orb_day

D = date(2025, 3, 4)


def day(first=(100, 102, 99, 101), path=None, d=D):
    """Full RTH 5m session; first bar = opening range, then flat 101 bars unless overridden."""
    bars, t = [], datetime(d.year, d.month, d.day, 9, 30, tzinfo=ET)
    for k in range(78):
        o, h, l, c = first if k == 0 else (path or {}).get(k, (101, 101.5, 100.5, 101))
        bars.append(Bar(t, o, h, l, c))
        t += timedelta(minutes=5)
    return bars


def test_long_holds_to_close():
    rec = run_orb_day(day(path={77: (101, 104, 100.5, 103)}), ORBParams(), 50_000, None)
    assert rec["direction"] == "LONG" and rec["stop"] == 99            # first-bar low
    assert rec["exit_reason"] == "close" and rec["exit_time"].endswith("15:55:00-05:00")
    # entry 101 + 1 tick, exit 103 - 1 tick, risk 2 pts -> qty 62 (0.5% of 50k / $4)
    assert rec["contracts"] == 62
    assert rec["pnl"] == pytest.approx((102.75 - 101.25) * 2 * 62 - 2 * 0.75 * 62)


def test_short_stopped_out():
    rec = run_orb_day(day(first=(101, 102, 99, 100), path={1: (100, 100.5, 99.5, 100), 3: (100, 102.5, 99.8, 102)}),
                      ORBParams(), 50_000, None)
    assert rec["direction"] == "SHORT" and rec["stop"] == 102 and rec["exit_reason"] == "stop"
    assert rec["result_R"] < -1


def test_doji_skips_and_atr_stop():
    assert run_orb_day(day(first=(100, 102, 99, 100)), ORBParams(), 50_000, None)["skip_reason"] == "doji"
    rec = run_orb_day(day(), ORBParams(stop_mode="atr"), 50_000, 30.0)
    assert rec["stop"] == pytest.approx(101 - 3.0)


def test_target_and_leverage_cap():
    rec = run_orb_day(day(path={5: (101, 106, 100.8, 105)}), ORBParams(target_r=2.0), 50_000, None)
    # 2R gross = 4 pts; minus 2 x 1 tick slippage and 2 x $0.75 commission per contract ($2/pt):
    # (4 - 0.5 - 0.75) / 2 = 1.375R. Costs matter a lot with tight opening-range stops.
    assert rec["exit_reason"] == "target" and rec["result_R"] == pytest.approx(1.375)
    capped = run_orb_day(day(), ORBParams(max_leverage=0.001), 50_000, None)
    assert capped["skip_reason"] == "size_zero"


def test_atr_uses_only_past_days():
    days = {D + timedelta(days=k): day(d=D + timedelta(days=k)) for k in range(16)}
    atr = daily_atr(days)
    assert atr[D] is None and atr[D + timedelta(days=14)] == pytest.approx(3.0)


def test_run_orb_compounds_and_counts():
    bars = day() + day(d=D + timedelta(days=1))
    trades, records, tested = run_orb(group_by_day(bars), ORBParams())
    assert len(tested) == 2 and len(trades) == 2
