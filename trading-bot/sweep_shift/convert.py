"""Convert vendor exports (Dukascopy website, HistData.com, generic CSV) into 5m ET bars.

Many files can be merged at once (e.g. monthly downloads). 1m input is resampled to 5m.
"""
from __future__ import annotations

import csv
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

from .bars import ET, Bar, load_csv, resample, write_csv

# Dukascopy web export: "30.11.2023 00:00:00.000" optionally followed by " GMT-0500"
_DUKA_TS = re.compile(
    r"^(\d{2})\.(\d{2})\.(\d{4}) (\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?: GMT([+-])(\d{2}):?(\d{2}))?$")
# HistData ASCII M1: "20230102 180000;open;high;low;close;volume".
# HistData documents its clock as EST without daylight saving, but NSXUSD files checked on
# 2025-2026 data follow New York time WITH daylight saving (Sunday reopen at 18:00 and the 09:30
# cash-open volatility spike sit at the same clock time in winter and summer). Default is
# therefore America/New_York; pass histdata_tz="EST" for a fixed UTC-5 clock.
_HIST_ROW = re.compile(r"^\d{8} \d{6};")
HISTDATA_TZ = "America/New_York"


def sniff(path: str | Path) -> str:
    with open(path, newline="") as fh:
        first = fh.readline().strip().lstrip("﻿")
    if _HIST_ROW.match(first):
        return "histdata"
    head = first.split(",")[0].strip('"').lower()
    if head in ("gmt time", "local time", "utc", "time (utc)") or re.match(r"^\d{2}\.\d{2}\.\d{4}", head):
        return "dukascopy"
    return "generic"


def _duka_ts(raw: str, zone) -> datetime:
    m = _DUKA_TS.match(raw.strip().strip('"'))
    if not m:
        raise ValueError(f"unrecognised Dukascopy timestamp {raw!r}")
    dd, mo, yy, hh, mi, ss, sign, oh, om = m.groups()
    tz = zone
    if sign:
        off = timedelta(hours=int(oh), minutes=int(om))
        tz = timezone(off if sign == "+" else -off)
    return datetime(int(yy), int(mo), int(dd), int(hh), int(mi), int(ss or 0), tzinfo=tz)


def _read_dukascopy(path: Path, tz: str) -> list[Bar]:
    out = []
    with open(path, newline="") as fh:
        reader = csv.reader(fh)
        header = [h.strip().strip('"').lower() for h in next(reader)]
        has_header = not re.match(r"^\d{2}\.\d{2}\.\d{4}", header[0])
        zone = timezone.utc if (not has_header or header[0] in ("gmt time", "utc", "time (utc)")) else ZoneInfo(tz)
        rows = reader if has_header else [header, *reader]
        for row in rows:
            if not row or not row[0].strip():
                continue
            ts = _duka_ts(row[0], zone).astimezone(ET)
            o, h, l, c = (float(x) for x in row[1:5])
            v = float(row[5]) if len(row) > 5 and row[5].strip() else 0.0
            if v == 0 and o == h == l == c:
                continue          # filler candle while the market is closed
            out.append(Bar(ts, o, h, l, c, v))
    return out


def _read_histdata(path: Path, tz: str = HISTDATA_TZ) -> list[Bar]:
    zone = ZoneInfo(tz)
    out = []
    with open(path, newline="") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            ts_raw, o, h, l, c, *rest = line.split(";")
            ts = datetime.strptime(ts_raw, "%Y%m%d %H%M%S").replace(tzinfo=zone).astimezone(ET)
            out.append(Bar(ts, float(o), float(h), float(l), float(c), float(rest[0]) if rest else 0.0))
    return out


def read_any(path: str | Path, fmt: str = "auto", tz: str = "America/New_York", label: str = "open",
             in_minutes: int = 1, histdata_tz: str = HISTDATA_TZ) -> list[Bar]:
    path = Path(path)
    fmt = sniff(path) if fmt == "auto" else fmt
    if fmt == "dukascopy":
        return _read_dukascopy(path, tz)
    if fmt == "histdata":
        return _read_histdata(path, histdata_tz)
    return load_csv(path, tz=tz, label=label, bar_minutes=in_minutes)


def convert(inputs: list[str | Path], out: str | Path, fmt: str = "auto",
            tz: str = "America/New_York", label: str = "open", minutes: int = 5,
            in_minutes: int = 1, histdata_tz: str = HISTDATA_TZ) -> tuple[int, int]:
    """Merge inputs, de-duplicate, resample to `minutes`, write CSV. Returns (rows in, bars out)."""
    merged: dict[datetime, Bar] = {}
    for p in inputs:
        for b in read_any(p, fmt, tz, label, in_minutes, histdata_tz):
            merged[b.ts] = b
    bars = [merged[k] for k in sorted(merged)]
    five = resample(bars, minutes)
    write_csv(five, out)
    return len(bars), len(five)
