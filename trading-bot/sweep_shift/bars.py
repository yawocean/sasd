"""OHLC bars: loading, grouping, resampling and synthetic data."""
from __future__ import annotations

import csv
import random
from collections import defaultdict
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

ET = ZoneInfo("America/New_York")


@dataclass(frozen=True, slots=True)
class Bar:
    ts: datetime          # bar OPEN time, tz-aware, America/New_York
    open: float
    high: float
    low: float
    close: float
    volume: float = 0.0

    @property
    def body(self) -> float:
        return abs(self.close - self.open)


_TS_COLS = ("timestamp", "datetime", "time", "date")


def _parse_ts(raw: str, tz: ZoneInfo) -> datetime:
    raw = raw.strip()
    try:
        num = float(raw)
    except ValueError:
        num = None
    if num is not None:  # unix epoch, seconds or milliseconds
        if num > 1e12:
            num /= 1000.0
        return datetime.fromtimestamp(num, tz=timezone.utc).astimezone(ET)
    dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=tz)
    return dt.astimezone(ET)


def load_csv(path: str | Path, tz: str = "America/New_York", label: str = "open",
             bar_minutes: int = 5) -> list[Bar]:
    """Load bars from CSV with columns timestamp,open,high,low,close[,volume].

    tz: zone for naive timestamps. label: "open" if timestamps mark the bar open,
    "close" if they mark the bar close (shifted back by bar_minutes).
    """
    zone = ZoneInfo(tz)
    shift = timedelta(minutes=bar_minutes) if label == "close" else timedelta(0)
    out: dict[datetime, Bar] = {}
    with open(path, newline="") as fh:
        reader = csv.DictReader(fh)
        if reader.fieldnames is None:
            raise ValueError(f"{path}: empty file")
        cols = {c.lower().strip(): c for c in reader.fieldnames}
        ts_col = next((cols[c] for c in _TS_COLS if c in cols), None)
        missing = [c for c in ("open", "high", "low", "close") if c not in cols]
        if ts_col is None or missing:
            raise ValueError(f"{path}: need timestamp,open,high,low,close columns; got {reader.fieldnames}")
        for n, row in enumerate(reader, start=2):
            ts = _parse_ts(row[ts_col], zone) - shift
            o, h, l, c = (float(row[cols[k]]) for k in ("open", "high", "low", "close"))
            if h < max(o, c) or l > min(o, c):
                raise ValueError(f"{path}:{n}: inconsistent OHLC {o},{h},{l},{c}")
            v = float(row[cols["volume"]]) if "volume" in cols and row[cols["volume"]] else 0.0
            out[ts] = Bar(ts, o, h, l, c, v)
    return [out[k] for k in sorted(out)]


def write_csv(bars: list[Bar], path: str | Path) -> None:
    with open(path, "w", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["timestamp", "open", "high", "low", "close", "volume"])
        for b in bars:
            w.writerow([b.ts.isoformat(), b.open, b.high, b.low, b.close, b.volume])


def group_by_day(bars: list[Bar]) -> dict[date, list[Bar]]:
    days: dict[date, list[Bar]] = defaultdict(list)
    for b in bars:
        days[b.ts.date()].append(b)
    return dict(days)


def resample(bars: list[Bar], minutes: int = 15) -> list[Bar]:
    """Clock-aligned resample (e.g. 5m -> 15m context timeframe)."""
    groups: dict[datetime, list[Bar]] = defaultdict(list)
    for b in bars:
        start = b.ts.replace(minute=b.ts.minute - b.ts.minute % minutes, second=0, microsecond=0)
        groups[start].append(b)
    out = []
    for start in sorted(groups):
        g = groups[start]
        out.append(Bar(start, g[0].open, max(x.high for x in g), min(x.low for x in g),
                       g[-1].close, sum(x.volume for x in g)))
    return out


def _tick(x: float, tick: float = 0.25) -> float:
    return round(x / tick) * tick


def synthetic_bars(days: int = 60, start: date = date(2025, 1, 6), seed: int = 7,
                   price: float = 20_000.0, start_time: time = time(6, 0),
                   end_time: time = time(12, 0)) -> list[Bar]:
    """Random-walk 5m bars for smoke tests ONLY. Results on this data mean nothing."""
    rng = random.Random(seed)
    out: list[Bar] = []
    d, made = start, 0
    while made < days:
        if d.weekday() < 5:
            t = datetime.combine(d, start_time, tzinfo=ET)
            end = datetime.combine(d, end_time, tzinfo=ET)
            while t < end:
                vol = 6.0 if t.time() < time(9, 30) else 14.0
                o = _tick(price)
                c = _tick(o + rng.gauss(0, vol))
                h = _tick(max(o, c) + abs(rng.gauss(0, vol * 0.6)))
                l = _tick(min(o, c) - abs(rng.gauss(0, vol * 0.6)))
                out.append(Bar(t, o, h, l, c, 0.0))
                price = c
                t += timedelta(minutes=5)
            price += rng.gauss(0, 60)
            made += 1
        d += timedelta(days=1)
    return out
