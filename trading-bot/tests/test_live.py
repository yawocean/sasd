import io
import json
from datetime import datetime, timedelta, timezone

import pytest

from sweep_shift import live
from sweep_shift.bars import ET
from sweep_shift.live import ListNotifier, NtfyNotifier, SignalBot, fetch_yahoo, replay
from sweep_shift.news import NewsEvent
from sweep_shift.params import Params
from tests.test_strategy import DAY, _times, scripted_day


def bot(params=None, **kw):
    n = ListNotifier()
    p = params or Params()
    return SignalBot([p], p, n, 50_000, **kw), n


def test_entry_and_target_alerts():
    b, n = bot()
    replay(b, scripted_day())
    titles = [t for t, _, _ in n.sent]
    assert titles == ["NQ ENTER LONG (main)", "NQ TARGET hit (main)"]
    msg = n.sent[0][1]
    assert "LONG 15 MNQ at market ~105.00" in msg and "SL 97.00" in msg and "TP 130.00" in msg
    assert "bar 03-04 10:30 ET" in msg
    assert n.sent[0][2] == "high"


def test_time_exit_is_urgent():
    flat = (105, 106, 104, 105.5)
    b, n = bot()
    replay(b, scripted_day(overrides={t: flat for t in _times("10:30", "11:55")}))
    assert n.sent[-1][0] == "NQ CLOSE NOW (main)" and n.sent[-1][2] == "urgent"


def test_warmup_is_silent_then_live_bars_alert():
    bars = scripted_day()
    b, n = bot()
    cut = next(i for i, x in enumerate(bars) if x.ts.strftime("%H:%M") == "10:20")
    b.feed(bars[:cut], silent=True)                      # history at startup
    assert n.sent == []
    b.feed(bars, now=bars[-1].ts + timedelta(minutes=15))   # already-seen bars are ignored
    assert [t for t, _, _ in n.sent][:1] == ["NQ ENTER LONG (main)"]
    assert "data" in n.sent[0][1] and "min old" in n.sent[0][1]


def test_open_trade_announced_after_warmup():
    bars = scripted_day()
    cut = next(i for i, x in enumerate(bars) if x.ts.strftime("%H:%M") == "10:30")
    b, n = bot()
    b.feed(bars[:cut], silent=True)
    b.announce_open_after_warmup()
    assert "opened before the bot started" in n.sent[0][1]


def test_news_day_no_signals():
    ev = [NewsEvent(datetime(DAY.year, DAY.month, DAY.day, 14, 0, tzinfo=ET), "FOMC")]
    b, n = bot(news=ev)
    replay(b, scripted_day())
    assert len(n.sent) == 1 and "no signals today (FOMC day)" in n.sent[0][1]


def test_mode_b_limit_alerts():
    b, n = bot(Params(entry_mode="B", entry_fib=0.62))
    replay(b, scripted_day())
    titles = [t for t, _, _ in n.sent]
    assert titles[0] == "NQ PLACE LIMIT (main)" and "limit 104.70" in n.sent[0][1]
    assert "NQ ENTER LONG (main)" in titles and "limit FILLED" in n.sent[titles.index("NQ ENTER LONG (main)")][1]


def test_fetch_yahoo_parses_and_drops_forming_bar(monkeypatch):
    t0 = int(datetime(2026, 3, 4, 14, 0, tzinfo=timezone.utc).timestamp())
    payload = {"chart": {"result": [{"timestamp": [t0, t0 + 300, t0 + 600, t0 + 900],
               "indicators": {"quote": [{"open": [1, 2, None, 4], "high": [1.5, 2.5, 3, 4.5],
                                          "low": [0.5, 1.5, 2, 3.5], "close": [1.2, 2.2, 3, 4.2],
                                          "volume": [10, 20, 30, 40]}]}}], "error": None}}
    seen = {}

    def fake_urlopen(req, timeout=0):
        seen["ua"] = req.get_header("User-agent")
        seen["url"] = req.full_url
        return io.BytesIO(json.dumps(payload).encode())

    monkeypatch.setattr(live.urllib.request, "urlopen", fake_urlopen)
    bars = fetch_yahoo("NQ=F")
    assert "NQ%3DF" in seen["url"] and "interval=5m" in seen["url"]
    assert seen["ua"].startswith("sweep-shift-signal-bot")
    assert [b.close for b in bars] == [1.2, 2.2]          # None row skipped, last (forming) bar dropped
    assert bars[0].ts.strftime("%H:%M") == "09:00"           # 14:00 UTC = 09:00 EST


def test_ntfy_request(monkeypatch):
    seen = {}

    class R:
        def read(self):
            return b""

    def fake_urlopen(req, timeout=0):
        seen.update(url=req.full_url, data=req.data, title=req.get_header("Title"),
                    prio=req.get_header("Priority"))
        return R()

    monkeypatch.setattr(live.urllib.request, "urlopen", fake_urlopen)
    NtfyNotifier("my-topic-123").send("NQ ENTER LONG", "LONG 1 MNQ", "high", "rotating_light")
    assert seen["url"] == "https://ntfy.sh/my-topic-123"
    assert seen["data"] == b"LONG 1 MNQ" and seen["title"] == "NQ ENTER LONG" and seen["prio"] == "high"
