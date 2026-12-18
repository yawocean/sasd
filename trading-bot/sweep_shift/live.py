"""Phone alert bot: polls free (delayed) 5m data, runs the strategy, pushes signals to your phone.

SIGNALS ONLY. It never places orders. Research / paper trading only. Not financial advice.
"""
from __future__ import annotations

import json
import os
import time as _time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone

from .bars import ET, Bar
from .news import NewsEvent, blackout_windows, by_day
from .params import Params
from .strategy import DONE, IN_TRADE, LONG, MARK_ZONE, WAIT_BOS, WAIT_PULLBACK, WATCH_SWEEP, Session

USER_AGENT = "sweep-shift-signal-bot/1.0 (personal use)"


# ───────────────────────────── notifiers
class ConsoleNotifier:
    def send(self, title: str, message: str, priority: str = "default", tags: str = "") -> None:
        print(f"[{datetime.now(ET):%Y-%m-%d %H:%M:%S} ET] {title}: {message}", flush=True)


class ListNotifier:
    """Collects messages (tests, replay)."""
    def __init__(self):
        self.sent: list[tuple[str, str, str]] = []

    def send(self, title, message, priority="default", tags=""):
        self.sent.append((title, message, priority))


class NtfyNotifier:
    """Push via ntfy (free app). Anyone who knows the topic name can read it: use a long random name."""
    def __init__(self, topic: str, server: str = "https://ntfy.sh"):
        self.url = f"{server.rstrip('/')}/{urllib.parse.quote(topic)}"

    def send(self, title, message, priority="default", tags=""):
        headers = {"Title": title.encode("ascii", "ignore").decode(), "Priority": priority,
                   "User-Agent": USER_AGENT}
        if tags:
            headers["Tags"] = tags
        req = urllib.request.Request(self.url, data=message.encode("utf-8"), headers=headers, method="POST")
        urllib.request.urlopen(req, timeout=15).read()


class TelegramNotifier:
    """Push via a Telegram bot. Token comes from the TELEGRAM_TOKEN environment variable."""
    def __init__(self, chat_id: str, token: str | None = None):
        self.token = token or os.environ.get("TELEGRAM_TOKEN", "")
        if not self.token:
            raise ValueError("set TELEGRAM_TOKEN in the environment")
        self.chat_id = chat_id

    def send(self, title, message, priority="default", tags=""):
        url = f"https://api.telegram.org/bot{self.token}/sendMessage"
        body = json.dumps({"chat_id": self.chat_id, "text": f"{title}\n{message}"}).encode()
        req = urllib.request.Request(url, data=body, headers={"Content-Type": "application/json"}, method="POST")
        urllib.request.urlopen(req, timeout=15).read()


class MultiNotifier:
    """Sends to every notifier, always echoes to the console, never lets a push error kill the bot."""
    def __init__(self, *targets):
        self.targets = [t for t in targets if t is not None]
        self.console = ConsoleNotifier()

    def send(self, title, message, priority="default", tags=""):
        self.console.send(title, message, priority, tags)
        for t in self.targets:
            try:
                t.send(title, message, priority, tags)
            except Exception as e:            # noqa: BLE001 - keep running, report on console
                print(f"  ! push failed via {type(t).__name__}: {e}", flush=True)


# ───────────────────────────── data
def fetch_yahoo(symbol: str = "NQ=F", rng: str = "2d") -> list[Bar]:
    """Completed 5m bars from Yahoo Finance (CME futures are delayed ~10 min there).

    The last returned bar may still be forming, so it is dropped.
    """
    url = (f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.parse.quote(symbol)}"
           f"?interval=5m&range={rng}&includePrePost=true")
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=20) as r:
        data = json.load(r)
    res = (data.get("chart", {}).get("result") or [None])[0]
    if not res or not res.get("timestamp"):
        raise RuntimeError(f"no data for {symbol}: {data.get('chart', {}).get('error')}")
    q = res["indicators"]["quote"][0]
    vols = q.get("volume") or [0] * len(res["timestamp"])
    bars = []
    for i, t in enumerate(res["timestamp"]):
        o, h, l, c = q["open"][i], q["high"][i], q["low"][i], q["close"][i]
        if None in (o, h, l, c):
            continue
        ts = datetime.fromtimestamp(t, tz=timezone.utc).astimezone(ET)
        if ts.minute % 5 or ts.second:
            continue                                  # skip odd partial stamps
        bars.append(Bar(ts, o, max(h, o, c), min(l, o, c), c, vols[i] or 0))
    return bars[:-1]


# ───────────────────────────── signal engine
@dataclass
class _Run:
    params: Params
    sess: Session
    prev_state: str = "IDLE"
    entry_sent: bool = False
    exit_sent: bool = False
    limit_sent: float | None = None
    armed_sent: bool = False


def _fmt_t(t) -> str:
    return f"{t.hour:02d}:{t.minute:02d}"


class SignalBot:
    def __init__(self, sessions: list[Params], base: Params, notifier, equity: float,
                 news: list[NewsEvent] | None = None, skip_dates: set[date] | None = None,
                 verbose: bool = False, symbol_label: str = "NQ"):
        self.sessions = sessions
        self.base = base
        self.notifier = notifier
        self.equity = equity
        self.news = by_day(news or [])
        self.skip_dates = skip_dates or set()
        self.verbose = verbose
        self.label = symbol_label
        self.day: date | None = None
        self.day_r = 0.0
        self.runs: list[_Run] = []
        self.last_ts: datetime | None = None
        self.silent = False

    # one bar at a time, in order
    def feed(self, bars: list[Bar], now: datetime | None = None, silent: bool = False) -> int:
        self.silent = silent
        n = 0
        for b in bars:
            if self.last_ts is not None and b.ts <= self.last_ts:
                continue
            if b.ts.date() != self.day:
                self._new_day(b.ts.date())
            self.last_ts = b.ts
            n += 1
            for r in self.runs:
                if r.sess.done and (r.sess.trade is None or r.exit_sent):
                    continue
                if self.day_r <= -self.base.max_daily_loss_r and r.sess.state != IN_TRADE:
                    continue
                r.sess.on_bar(b)
                self._events(r, b, now)
        self.silent = False
        return n

    def announce_open_after_warmup(self) -> None:
        for r in self.runs:
            if r.sess.state == IN_TRADE and r.sess.trade is not None:
                self._send_entry(r, None, note=" (opened before the bot started)")

    def _push(self, title, message, priority="default", tags=""):
        if not self.silent:
            self.notifier.send(title, message, priority, tags)

    def _new_day(self, d: date) -> None:
        self.day = d
        self.day_r = 0.0
        events = self.news.get(d, [])
        skip = self.base.skip_news_days and (d in self.skip_dates or bool(events))
        if skip:
            self.runs = []
            names = "/".join(e.name for e in events) or "skip list"
            self._push(f"{self.label} Sweep&Shift", f"{d}: no signals today ({names} day)", "low")
            return
        bl = blackout_windows(events, self.base.blackout_before_min, self.base.blackout_after_min)
        self.runs = [_Run(p, Session(p, self.equity, bl)) for p in self.sessions]

    def _lag(self, b: Bar, now: datetime | None) -> str:
        end = b.ts + timedelta(minutes=self.base.bar_minutes)
        tag = f" [bar {end:%m-%d %H:%M} ET"
        if now is not None:
            mins = int((now - end).total_seconds() // 60)
            if mins > 1:
                tag += f", data {mins} min old"
        return tag + "]"

    def _levels(self, r: _Run, planned: float):
        s, p = r.sess, r.params
        d = s.dir
        stop = s.p1 - d * p.stop_buffer
        risk = abs(planned - stop)
        target = planned + d * p.target_r * risk if p.target_r else (s.psh if d == LONG else s.psl)
        qty = int(self.equity * p.risk_pct / 100 // (risk * p.point_value)) if risk > 0 else 0
        return stop, target, qty

    def _send_entry(self, r: _Run, b: Bar | None, note: str = "", now=None) -> None:
        tr, p = r.sess.trade, r.params
        side = "LONG" if tr.direction == LONG else "SHORT"
        how = "limit FILLED" if p.entry_mode == "B" else "at market"
        msg = (f"{side} {tr.contracts} {p.instrument} {how} ~{tr.planned_entry:.2f} | "
               f"SL {tr.stop:.2f} | TP {tr.target:.2f} | close by {_fmt_t(p.hard_flat)} ET if still open"
               f"{note}{self._lag(b, now) if b else ''}")
        self._push(f"{self.label} ENTER {side} ({p.session_name})", msg, "high", "rotating_light")
        r.entry_sent = True

    def _events(self, r: _Run, b: Bar, now: datetime | None) -> None:
        s, p = r.sess, r.params
        side = "long" if s.dir == LONG else "short"
        lag = self._lag(b, now)

        if self.verbose and r.prev_state == WATCH_SWEEP and s.state == WAIT_BOS:
            lvl = "PSL" if s.dir == LONG else "PSH"
            self._push(f"{self.label} sweep ({p.session_name})",
                       f"{lvl} {s.psl if s.dir == LONG else s.psh:.2f} swept, watching for BOS ({side}){lag}", "low")
        if self.verbose and s.state == WAIT_PULLBACK and r.prev_state in (WAIT_BOS, MARK_ZONE) and not r.armed_sent:
            self._push(f"{self.label} setup armed ({p.session_name})",
                       f"{side}: FVG {s.fvg.bottom:.2f}-{s.fvg.top:.2f}, EQ {s._fib(0.5):.2f}. Wait for entry signal{lag}",
                       "default")
            r.armed_sent = True

        if p.entry_mode == "B":
            if s.state == WAIT_PULLBACK and s.limit_price is not None and s.limit_price != r.limit_sent:
                stop, target, qty = self._levels(r, s.limit_price)
                verb = "PLACE" if r.limit_sent is None else "MOVE"
                self._push(f"{self.label} {verb} LIMIT ({p.session_name})",
                           f"{side.upper()} {qty} {p.instrument} limit {s.limit_price:.2f} | SL {stop:.2f} | TP {target:.2f}{lag}",
                           "high", "pushpin")
                r.limit_sent = s.limit_price
            if r.limit_sent is not None and s.state == DONE and s.trade is None:
                self._push(f"{self.label} CANCEL LIMIT ({p.session_name})", f"setup over, cancel the {side} limit{lag}", "high")
                r.limit_sent = None

        if s.trade is not None and not r.entry_sent:
            self._send_entry(r, b, now=now)

        tr = s.trade
        if tr is not None and tr.open_qty == 0 and not r.exit_sent:
            reason = tr.reasons[-1] if tr.reasons else "exit"
            if reason in ("hard_flat", "end_of_data"):
                self._push(f"{self.label} CLOSE NOW ({p.session_name})",
                           f"time exit: close your {('LONG' if tr.direction == LONG else 'SHORT')} at market and cancel SL/TP. "
                           f"Bot result {tr.result_r:+.2f}R{lag}", "urgent", "alarm_clock")
            else:
                self._push(f"{self.label} {reason.upper()} hit ({p.session_name})",
                           f"{reason} reached, your bracket should have closed it. Bot result {tr.result_r:+.2f}R{lag}",
                           "default")
            self.day_r += tr.result_r
            r.exit_sent = True

        r.prev_state = s.state


# ───────────────────────────── loop
def run_live(bot: SignalBot, fetch, interval: int = 60, notifier=None, stop_after: int | None = None) -> None:
    notifier = notifier or bot.notifier
    warmed = False
    fails = 0
    loops = 0
    while stop_after is None or loops < stop_after:
        loops += 1
        now = datetime.now(ET)
        if now.weekday() < 5 or (now.weekday() == 6 and now.hour >= 18):
            try:
                bars = fetch()
                if not warmed:
                    bot.feed(bars, now, silent=True)
                    warmed = True
                    last = bars[-1].ts if bars else None
                    notifier.send(f"{bot.label} bot running",
                                  f"watching {', '.join(p.session_name for p in bot.sessions)}; "
                                  f"latest bar {last:%H:%M} ET" if last else "no bars yet", "low")
                    bot.announce_open_after_warmup()
                else:
                    bot.feed(bars, now)
                if fails >= 5:
                    notifier.send(f"{bot.label} data back", "data feed recovered", "low")
                fails = 0
            except (urllib.error.URLError, TimeoutError, RuntimeError, ValueError, KeyError) as e:
                fails += 1
                print(f"  ! data error ({fails}): {e}", flush=True)
                if fails == 5:
                    notifier.send(f"{bot.label} DATA PROBLEM", f"no data for 5 tries: {e}. Signals paused.", "high")
        _time.sleep(interval)


def replay(bot: SignalBot, bars: list[Bar]) -> None:
    """Feed historical bars one by one, as if live, with no data lag."""
    for b in bars:
        bot.feed([b])
    if bars:
        for r in bot.runs:
            if r.sess.state == IN_TRADE:
                r.sess.finish()
                bot._events(r, bars[-1], None)
