"""Strategy presets built from the same Session engine."""
from __future__ import annotations

from dataclasses import replace
from datetime import time

from .params import Params

# ICT Silver Bullet, mechanical interpretation: levels = high/low of the hour before each window,
# setups only inside the one-hour window, flat one hour after the window ends.
#            name       levels start  levels end   window start window end   hard flat
SILVER_BULLET = [
    ("london", time(2, 0), time(3, 0), time(3, 0), time(4, 0), time(5, 0)),
    ("ny_am", time(9, 0), time(10, 0), time(10, 0), time(11, 0), time(12, 0)),
    ("ny_pm", time(13, 0), time(14, 0), time(14, 0), time(15, 0), time(16, 0)),
]


def silver_bullet(base: Params, windows=SILVER_BULLET) -> list[Params]:
    return [replace(base, session_name=n, premarket_start=a, premarket_end=b,
                    window_start=c, window_end=d, hard_flat=e)
            for n, a, b, c, d, e in windows]


def v1(base: Params) -> Params:
    """Sweep & Shift research pick (see README)."""
    return replace(base, entry_mode="A", eq_filter=False, target_r=2.0, window_end=time(11, 15),
                   hard_flat=time(12, 0), fvg_confirm_bars=4)
