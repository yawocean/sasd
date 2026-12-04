"""Strategy parameters (spec section 9) plus execution / risk settings."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import time

# symbol -> (point value in USD, ASSUMED commission per contract per side in USD).
# Commissions vary by broker; pass your own with --commission.
INSTRUMENTS: dict[str, tuple[float, float]] = {
    "NQ": (20.0, 2.50),
    "MNQ": (2.0, 0.75),
    "ES": (50.0, 2.50),
    "MES": (5.0, 0.75),
}


@dataclass(frozen=True)
class Params:
    # market
    session_name: str = "main"           # label in the setup log (multi-session strategies)
    instrument: str = "MNQ"
    tick_size: float = 0.25
    bar_minutes: int = 5

    # sessions (America/New_York); bar times are bar OPEN times
    premarket_start: time = time(8, 0)   # premarket bars: open in [08:00, 09:25)
    premarket_end: time = time(9, 25)
    window_start: time = time(9, 30)     # new setups only for bars opening in [09:30, 11:00)
    window_end: time = time(11, 0)
    hard_flat: time = time(11, 30)       # flatten at close of the bar that ends at/after 11:30

    # definitions
    swing_n: int = 2
    min_sweep_ticks: int = 1
    bos_timeout: int = 12
    disp_mult: float = 1.2
    disp_lookback: int = 20
    min_fvg_ticks: int = 2
    fvg_confirm_bars: int = 2            # FVG may form up to BOS bar + 2
    freeze_bars: int = 2                 # point_0 frozen after 2 bars without a new extreme

    # entry
    entry_mode: str = "A"                # "A" push-out, "B" OTE limit
    entry_fib: float = 0.705
    pullback_timeout: int = 10

    # stop / target / size
    stop_buffer: float = 2.0             # points
    min_rr: float = 2.0
    risk_pct: float = 0.5                # % of equity per trade
    breakeven_at_1r: bool = False
    partial_at_range_eq: bool = False

    # research variants (defaults = spec behaviour)
    eq_filter: bool = True               # require discount (longs) / premium (shorts) entry
    target_r: float | None = None        # None = opposite key level (spec); e.g. 2.0 = fixed 2R target

    # news
    skip_news_days: bool = True
    blackout_before_min: int = 2
    blackout_after_min: int = 5

    # costs
    slippage_ticks: int = 1              # per side, applied adversely to every fill
    commission_per_side: float | None = None   # None -> instrument default

    # risk limits
    max_daily_loss_r: float = 1.0
    max_missing_bars: int = 0            # tolerated missing bar slots per session (1m data has holes)
    max_weekly_loss_r: float = 3.0
    starting_equity: float = 50_000.0

    @property
    def point_value(self) -> float:
        return INSTRUMENTS[self.instrument][0]

    @property
    def commission(self) -> float:
        if self.commission_per_side is not None:
            return self.commission_per_side
        return INSTRUMENTS[self.instrument][1]

    def validate(self) -> None:
        if self.instrument not in INSTRUMENTS:
            raise ValueError(f"unknown instrument {self.instrument!r}; use one of {sorted(INSTRUMENTS)}")
        if self.entry_mode not in ("A", "B", "C"):
            raise ValueError("entry_mode must be 'A' (push-out), 'B' (OTE limit) or 'C' (FVG 50% limit)")
        if not 0.5 < self.entry_fib < 1.0:
            raise ValueError("entry_fib must be between 0.5 and 1.0 (discount/premium side of EQ)")
        if self.risk_pct <= 0 or self.risk_pct > 5:
            raise ValueError("risk_pct must be in (0, 5]")
        if self.swing_n < 1 or self.bos_timeout < 1 or self.pullback_timeout < 1:
            raise ValueError("swing_n, bos_timeout and pullback_timeout must be >= 1")
        if self.min_rr <= 0:
            raise ValueError("min_rr must be > 0")
