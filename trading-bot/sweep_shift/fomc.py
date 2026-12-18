"""FOMC statement days (14:00 ET), from federalreserve.gov/monetarypolicy/fomccalendars.htm."""
from datetime import date, datetime

from .bars import ET
from .news import NewsEvent

FOMC_DATES = [
    "2023-11-01", "2023-12-13", "2024-01-31", "2024-03-20", "2024-05-01", "2024-06-12", "2024-07-31",
    "2024-09-18", "2024-11-07", "2024-12-18", "2025-01-29", "2025-03-19", "2025-05-07", "2025-06-18",
    "2025-07-30", "2025-09-17", "2025-10-29", "2025-12-10", "2026-01-28", "2026-03-18", "2026-04-29",
    "2026-06-17", "2026-07-29", "2026-09-16", "2026-10-28", "2026-12-09",
]


def fomc_events() -> list[NewsEvent]:
    out = []
    for s in FOMC_DATES:
        d = date.fromisoformat(s)
        out.append(NewsEvent(datetime(d.year, d.month, d.day, 14, 0, tzinfo=ET), "FOMC"))
    return out
