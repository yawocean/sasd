"""High-impact economic calendar (CPI, NFP, FOMC, ...)."""
from __future__ import annotations

import csv
from collections import defaultdict
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from .bars import ET


@dataclass(frozen=True)
class NewsEvent:
    ts: datetime      # release time, tz-aware ET
    name: str
    impact: str = "high"


def load_news(path: str | Path, tz: str = "America/New_York") -> list[NewsEvent]:
    """CSV columns: datetime,event[,impact]. Rows with impact other than 'high' are ignored."""
    zone = ZoneInfo(tz)
    events = []
    with open(path, newline="") as fh:
        reader = csv.DictReader(fh)
        cols = {c.lower().strip(): c for c in (reader.fieldnames or [])}
        ts_col = cols.get("datetime") or cols.get("timestamp")
        name_col = cols.get("event") or cols.get("name")
        if ts_col is None or name_col is None:
            raise ValueError(f"{path}: need datetime,event[,impact] columns")
        for row in reader:
            impact = (row.get(cols["impact"]) if "impact" in cols else "high") or "high"
            if impact.strip().lower() != "high":
                continue
            dt = datetime.fromisoformat(row[ts_col].strip())
            if dt.tzinfo is None:
                dt = dt.replace(tzinfo=zone)
            events.append(NewsEvent(dt.astimezone(ET), row[name_col].strip(), "high"))
    return sorted(events, key=lambda e: e.ts)


def by_day(events: list[NewsEvent]) -> dict[date, list[NewsEvent]]:
    out: dict[date, list[NewsEvent]] = defaultdict(list)
    for e in events:
        out[e.ts.date()].append(e)
    return dict(out)


def blackout_windows(events: list[NewsEvent], before_min: int, after_min: int):
    return [(e.ts - timedelta(minutes=before_min), e.ts + timedelta(minutes=after_min)) for e in events]
