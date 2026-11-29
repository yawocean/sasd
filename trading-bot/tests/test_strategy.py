from dataclasses import replace
from datetime import date, datetime, timedelta

import pytest

from sweep_shift.backtest import run_backtest
from sweep_shift.bars import ET, Bar, group_by_day, load_csv, resample, synthetic_bars, write_csv
from sweep_shift.news import NewsEvent
from sweep_shift.params import Params
from sweep_shift.report import max_drawdown_r
from sweep_shift.strategy import Session

DAY = date(2025, 3, 4)  # Tuesday


def _b(hhmm: str, o, h, l, c, day=DAY) -> Bar:
    hh, mm = map(int, hhmm.split(":"))
    return Bar(datetime(day.year, day.month, day.day, hh, mm, tzinfo=ET), o, h, l, c)


def _times(start: str, end: str):
    hh, mm = map(int, start.split(":"))
    t = datetime(2000, 1, 1, hh, mm)
    eh, em = map(int, end.split(":"))
    stop = datetime(2000, 1, 1, eh, em)
    while t <= stop:
        yield t.strftime("%H:%M")
        t += timedelta(minutes=5)


# Script: PSH 130, PSL 100. Swing high 107 at 09:35. Sweep of PSL at 09:50 (low 99,
# close 101). BOS + displacement at 10:00 (close 108). Bullish FVG [103, 104] from
# bars 09:55/10:00/10:05. Leg high 114 at 10:10 -> EQ 106.5. Pullback touches the FVG
# at 10:20, 10:25 closes 105 > 104 -> Mode A long, stop 97, target 130.
SCRIPT = {
    "09:25": (105, 106, 104, 105),
    "09:30": (105, 106, 103, 104),
    "09:35": (104, 107, 103, 106),
    "09:40": (106, 106, 102, 103),
    "09:45": (103, 104, 101, 102),
    "09:50": (102, 102.5, 99, 101),
    "09:55": (101, 103, 100.5, 102.5),
    "10:00": (102.5, 108.5, 102.5, 108),
    "10:05": (108, 109, 104, 108.5),
    "10:10": (108.5, 114, 107, 113),
    "10:15": (113, 113.5, 108, 108.5),
    "10:20": (108.5, 109, 103.5, 104),
    "10:25": (104, 105.5, 103.8, 105),
    "10:30": (105, 120, 104.5, 119),
    "10:35": (119, 131, 118, 130),
}


def scripted_day(day=DAY, overrides=None, tail=(130, 130.5, 129.5, 130)):
    bars = []
    for t in _times("08:00", "09:20"):
        o, h, l, c = 105, 106, 104, 105
        if t == "08:30":
            h = 130
        if t == "08:45":
            l = 100
        bars.append(_b(t, o, h, l, c, day))
    script = {**SCRIPT, **(overrides or {})}
    for t in _times("09:25", "11:55"):
        bars.append(_b(t, *(script.get(t, tail)), day))
    return bars


def mirror(bars, k=230.0):
    return [Bar(b.ts, k - b.open, k - b.low, k - b.high, k - b.close) for b in bars]


def run(bars, params=None, equity=50_000.0, blackouts=()):
    s = Session(params or Params(), equity, blackouts)
    for b in bars:
        s.on_bar(b)
    s.finish()
    return s


def test_mode_a_long_hits_target():
    s = run(scripted_day())
    assert s.trade is not None
    rec = s.records[-1]
    assert rec["direction"] == "LONG"
    assert (rec["PSH"], rec["PSL"]) == (130, 100)
    assert rec["structure_level"] == 107
    assert (rec["fvg_bottom"], rec["fvg_top"]) == (103, 104)
    assert (rec["fib_point_0"], rec["fib_point_1"]) == (114, 99)
    assert rec["pullback_depth_pct"] == 70.0
    assert rec["entry"] == 105.25 and rec["stop"] == 97 and rec["target"] == 130
    assert rec["contracts"] == 15          # floor(250 / (8 pts * $2))
    assert rec["planned_R"] == pytest.approx(25 / 8, abs=1e-3)
    assert rec["exit_reason"] == "target"
    # (129.75 - 105.25) * $2 * 15 - 0.75 * 15 * 2 = 712.5 ; risk 240
    assert rec["pnl"] == pytest.approx(712.5)
    assert rec["result_R"] == pytest.approx(712.5 / 240, abs=1e-4)


def test_short_is_exact_mirror():
    s = run(mirror(scripted_day()))
    rec = s.records[-1]
    assert rec["direction"] == "SHORT"
    assert rec["entry"] == 124.75 and rec["stop"] == 133 and rec["target"] == 100
    assert rec["exit_reason"] == "target"
    assert rec["pnl"] == pytest.approx(712.5)


def test_mode_b_062_fills_limit():
    s = run(scripted_day(), Params(entry_mode="B", entry_fib=0.62))
    rec = s.records[-1]
    assert rec["entry"] == pytest.approx(104.95)      # limit 104.7 + 1 tick
    assert rec["contracts"] == 16
    assert rec["exit_reason"] == "target"
    assert rec["pnl"] == pytest.approx((129.75 - 104.95) * 2 * 16 - 0.75 * 16 * 2)


def test_mode_b_0705_never_fills():
    s = run(scripted_day(), Params(entry_mode="B", entry_fib=0.705))   # limit 103.425
    assert s.trade is None
    assert s.records[-1]["skip_reason"] == "window_closed"


def test_breakout_close_is_not_a_sweep():
    s = run(scripted_day(overrides={"09:50": (102, 102.5, 98, 99)}))   # closes below PSL
    assert all(r["sweep_time"] != _b("09:50", 0, 0, 0, 0).ts.isoformat() for r in s.records)
    assert s.trade is None


def test_size_zero_skips_instead_of_widening_stop():
    s = run(scripted_day(), Params(instrument="NQ"), equity=2_000)   # $10 risk, $160/contract
    assert s.trade is None
    assert s.records[-1]["skip_reason"] == "size_zero"


def test_rr_filter():
    s = run(scripted_day(), Params(min_rr=4.0))
    assert s.trade is None
    assert s.records[-1]["skip_reason"] == "rr_below_min"


def test_hard_flat_closes_trade():
    flat = (105, 106, 104, 105.5)
    over = {t: flat for t in _times("10:30", "11:55")}
    s = run(scripted_day(overrides=over))
    rec = s.records[-1]
    assert rec["exit_reason"] == "hard_flat"
    assert rec["exit_time"].endswith("11:30:00-05:00")
    # exit at 11:25 close 105.5 minus 1 tick slippage = 105.25 -> only commissions lost
    assert rec["pnl"] == pytest.approx((105.5 - 0.25 - 105.25) * 2 * 15 - 22.5)


def test_stop_and_target_same_bar_assumes_stop():
    s = run(scripted_day(overrides={"10:30": (105, 131, 96, 120)}))
    assert s.records[-1]["exit_reason"] == "stop"
    assert s.records[-1]["result_R"] < -1          # -1R minus costs


def test_breakeven_option():
    over = {"10:30": (105, 114, 104.5, 112), "10:35": (112, 112.5, 100, 101)}
    s = run(scripted_day(overrides=over), Params(breakeven_at_1r=True))
    assert s.records[-1]["exit_reason"] == "breakeven"


def test_news_blackout_blocks_entry():
    entry = datetime(DAY.year, DAY.month, DAY.day, 10, 30, tzinfo=ET)
    s = run(scripted_day(), blackouts=[(entry - timedelta(minutes=2), entry + timedelta(minutes=5))])
    assert s.trade is None
    assert s.records[-1]["skip_reason"] == "news_blackout"


def test_backtest_skips_news_day_and_data_gap():
    d1, d2, d3 = date(2025, 3, 4), date(2025, 3, 5), date(2025, 3, 6)
    bars = scripted_day(d1) + scripted_day(d2) + [b for b in scripted_day(d3) if b.ts.strftime("%H:%M") != "09:10"]
    news = [NewsEvent(datetime(2025, 3, 5, 8, 30, tzinfo=ET), "CPI")]
    res = run_backtest(group_by_day(bars), Params(), news)
    assert [t["date"] for t in res.trades] == ["2025-03-04"]
    reasons = dict(res.skipped_days)
    assert reasons[d2].startswith("news_day") and reasons[d3] == "data_gap"
    assert res.final_equity == pytest.approx(50_000 + 712.5)


def test_weekly_loss_pause():
    loser = {"10:30": (105, 105.5, 96, 97)}
    days = [date(2025, 3, 3) + timedelta(days=k) for k in range(5)]
    bars = [b for d in days for b in scripted_day(d, overrides=loser)]
    res = run_backtest(group_by_day(bars), Params())
    assert len(res.trades) == 3                      # 3 losses of ~1R, then paused
    assert [r for _, r in res.skipped_days] == ["weekly_loss_pause"] * 2


def test_max_drawdown():
    assert max_drawdown_r([1, -1, -1, 2, -3, 1]) == 3


def test_csv_roundtrip_and_resample(tmp_path):
    bars = scripted_day()
    f = tmp_path / "bars.csv"
    write_csv(bars, f)
    assert load_csv(f) == bars
    r15 = resample(bars, 15)
    assert r15[0].ts.minute == 0 and r15[0].high == max(b.high for b in bars[:3])


def test_synthetic_end_to_end():
    bars = synthetic_bars(days=40, seed=3)
    res = run_backtest(group_by_day(bars), Params())
    assert len(res.days_tested) == 40
    for t in res.trades:
        assert t["contracts"] >= 1 and t["exit_reason"]
    res_b = run_backtest(group_by_day(bars), replace(Params(), entry_mode="B"))
    assert len(res_b.days_tested) == 40


def test_eq_filter_switch():
    over = {"10:10": (108.5, 110, 107, 109.5), "10:15": (109.5, 109.8, 108, 108.5)}   # EQ 104.5
    assert run(scripted_day(overrides=over)).records[-1]["skip_reason"] == "not_in_discount"
    s = run(scripted_day(overrides=over), Params(eq_filter=False))
    assert s.trade is not None


def test_fixed_r_target_variant():
    s = run(scripted_day(), Params(target_r=2.0))
    rec = s.records[-1]
    assert rec["target"] == pytest.approx(105 + 2 * 8)        # planned entry 105, risk 8 pts
    assert rec["planned_R"] == pytest.approx(2.0)
    assert rec["exit_reason"] == "target"


def _shifted(bars, hours, price_off=0.0):
    d = timedelta(hours=hours)
    return [Bar(b.ts + d, b.open + price_off, b.high + price_off, b.low + price_off, b.close + price_off)
            for b in bars]


PM = dict(session_name="pm", premarket_start=datetime(2000, 1, 1, 13, 0).time(),
          premarket_end=datetime(2000, 1, 1, 14, 25).time(), window_start=datetime(2000, 1, 1, 14, 30).time(),
          window_end=datetime(2000, 1, 1, 16, 0).time(), hard_flat=datetime(2000, 1, 1, 16, 30).time())


def test_multi_session_day_trades_twice():
    am = scripted_day()
    bars = am + _shifted(am, 5)
    sessions = [Params(), replace(Params(), **PM)]
    res = run_backtest(group_by_day(bars), Params(max_daily_loss_r=2.0), sessions=sessions)
    assert [t["session"] for t in res.trades] == ["main", "pm"]
    assert all(t["exit_reason"] == "target" for t in res.trades)


def test_daily_loss_stop_skips_later_session():
    am = scripted_day(overrides={"10:30": (105, 105.5, 96, 97)})        # first session loses ~1R
    bars = am + _shifted(scripted_day(), 5)
    sessions = [Params(), replace(Params(), **PM)]
    res = run_backtest(group_by_day(bars), Params(max_daily_loss_r=1.0), sessions=sessions)
    assert len(res.trades) == 1 and res.trades[0]["exit_reason"] == "stop"
    assert ("daily_loss_stop" in [r for _, r in res.skipped_days])


def test_silver_bullet_preset_windows():
    from sweep_shift.presets import silver_bullet
    s = silver_bullet(Params())
    assert [x.session_name for x in s] == ["london", "ny_am", "ny_pm"]
    assert all(x.premarket_end == x.window_start and x.window_start < x.window_end < x.hard_flat for x in s)
