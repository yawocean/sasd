# Sweep & Shift bot

> **Research and paper trading only. Not financial advice.** Backtests and paper results are
> hypothetical. Most active traders lose money. Validate per section 12 of the spec before even
> thinking about real money.

A coded implementation of the *Sweep & Shift* spec for NQ / MNQ / ES / MES 5-minute bars:

premarket high/low (08:00–09:25 ET) → **sweep** of a level with a close back inside →
**break of structure** with displacement → **FVG** + fib / OTE → pullback entry
(Mode A push-out or Mode B OTE limit) → stop beyond the sweep wick, target at the opposite level.

Pure Python 3.10+ standard library. No install needed.

## Why not the Alpaca + Claude MCP route

Alpaca does not offer futures, so it cannot trade NQ/MNQ. Also, a strategy this mechanical
(exact candle rules, 5m timing, tick math) belongs in deterministic code, not in an LLM deciding
on each run. This repo gives you that code, as a backtester and bar-by-bar engine.

## Quick start

```bash
cd trading-bot
python3 -m pytest -q                                   # 16 tests, scripted long/short days

# smoke test on random data (meaningless results, just proves it runs)
python3 -m sweep_shift synth --out /tmp/synth.csv --days 500
python3 -m sweep_shift backtest --data /tmp/synth.csv

# real use
python3 -m sweep_shift backtest --data mnq_5m.csv --news news.csv --log setups.csv
python3 -m sweep_shift compare  --data mnq_5m.csv --news news.csv      # A vs B 0.62/0.705/0.79
python3 -m sweep_shift optimize --data mnq_5m.csv --news news.csv      # tune on first 70%, test last 30%
```

Useful flags: `--instrument NQ|MNQ|ES|MES`, `--mode A|B`, `--entry-fib 0.705`, `--risk-pct 0.5`,
`--equity 50000`, `--commission 0.75` (USD per contract per side), `--slippage-ticks 1`,
`--breakeven`, `--partial`, `--split 0.7` (0 = no split), `--label close` if your timestamps mark
the bar close, `--tz UTC` for naive UTC timestamps.

## Data you need

**Bars** CSV with `timestamp,open,high,low,close[,volume]`, 5-minute, ideally ≥ 2 years of a
continuous (back-adjusted or properly rolled) contract. Timestamps can be ISO-8601 with offset,
naive (zone from `--tz`), or unix epoch. Every 5m slot from 08:00 to 11:30 ET must exist, or
the day is skipped as `data_gap`. Sources include your futures broker, Databento, FirstRate Data,
Kibot, or a NinjaTrader / TradingView export.

**Free data via manual browser downloads**, merged and resampled by `convert`:

```bash
# Dukascopy website export (USA 100 / USATECH.IDX-USD, 1m, BID, GMT), several chunks at once
python3 -m sweep_shift convert --input duka_*.csv --out nas100_5m.csv
# HistData.com NSXUSD ASCII M1 files. Their clock was checked to be New York time with DST
# (not the fixed EST their docs claim); --histdata-tz EST switches to a fixed clock
python3 -m sweep_shift convert --input DAT_ASCII_NSXUSD_M1_*.csv --out nas100_5m.csv
```

Both are Nasdaq-100 cash-index CFD proxies, not the NQ contract. Intraday structure is close,
but prices differ by the futures basis. Dukascopy's script API blocks automated downloads, so
use the website.

**News** CSV with `datetime,event[,impact]` (ET unless offset given), for example:

```
datetime,event,impact
2025-03-12 08:30,CPI,high
2025-03-07 08:30,NFP,high
2025-03-19 14:00,FOMC,high
```

Days with any high-impact event are skipped (spec section 2). Use `--trade-news-days` to trade
them anyway. The 2-min-before / 5-min-after entry blackout still applies.

## How the spec was turned into code

| Spec item | Implementation |
|---|---|
| Bar times | Bar **open** times, ET. Premarket = bars opening 08:00–09:20. Window = bars opening 09:30–10:55. |
| Hard flat | At the close of the bar ending 11:30. |
| Sweep | `low < PSL − 1 tick` and `close > PSL`, exactly as written. A close beyond = breakout, ignored. An outside bar sweeping both sides is ignored. |
| Structure level | Most recent swing (strict, `swing_n` each side), already confirmed when the sweep bar closes (no look-ahead). No swing → setup dropped. |
| New sweep while waiting for BOS | Most recent sweep wins: the setup restarts on it. |
| BOS | First bar after the sweep that closes past structure **and** is displacement (body ≥ 1.2 × avg of prior 20 bodies). |
| FVG | Waits until BOS + 2 bars. Picks the gap whose middle bar is closest to the BOS bar, ≥ 2 ticks. None → back to watching. |
| Fib point_0 | Leg extreme since the sweep, frozen after 2 bars without a new extreme. |
| Mode A | Touch of the FVG, then the first close beyond it. Filters checked on that bar; failing → day done (`skip_reason` logged). |
| Mode B | Limit at `level(entry_fib)`, re-priced each bar from the previous bar's point_0 until frozen. Fills at the limit, or at the open if it gaps through. |
| Fills | 1 tick slippage against you on **every** fill (entry, stop, target, flat). Commission per side. Stop assumed first if a bar hits stop and target. |
| Sizing | `floor(equity × risk% / (risk pts × point value))`, compounding. 0 → skip, stop never widened. |
| Risk limits | 1 trade per day. Weekly −3R pauses the rest of the ISO week. |
| IFVG | Logged as `ifvg_confluence` (true/false). Not used as a filter. |
| 15m context | `bars.resample(bars, 15)` is provided, but no spec rule uses it. |

Not implemented: the optional previous-day and overnight extra levels, and the spread/latency
check, since OHLC data carries no spread or latency.

## Output

The report gives win rate, avg win and loss, expectancy (R per trade, net of costs), total R,
profit factor, max drawdown in R, trades per month, and breakdowns by weekday and by month.
It also counts why setups did not trade.

`--log` writes every setup, traded or not, with all spec section 11 fields.

## Research result: preset `v1`

Tested on HistData NSXUSD 1m (a Nasdaq-100 CFD, used as a stand-in for NQ), Jan 2025 – Nov 2026,
with May 2026 missing and FOMC days skipped.

- **The spec as written made 0 trades in Mode A** in 22 months. Zone setups die on the EQ
  filter, or, with that filter off, on R:R < 2, because the opposite premarket level is usually
  too close.
- 128 pre-registered variants were scored on the first 70% of days only. The pick was then
  run once on the untouched last 30%.

| | trades | win | expectancy | max DD |
|---|---|---|---|---|
| v1 in-sample (Jan 2025 – Mar 2026) | 16 | 69% | +0.35R (±0.22) | 1.0R |
| v1 out-of-sample (Apr – Nov 2026) | 7 | 86% | +0.62R (±0.37) | 1.0R |

`v1` = Mode A, EQ filter off, fixed 2R target, window to 11:15, hard flat 12:00, FVG up to BOS + 4.
Run it with `--preset v1`.

18 of its 23 trades exit at the 12:00 time stop, so the result depends on that rule.

**Caveat:** 23 trades is far too few to call this an edge. The ± is one standard error, and the
data is a CFD stand-in. Paper trade it; don't fund it.

## Other strategies tested (same data, same fair split)

**TJR-style liquidity pools** (`pools.py`, reconstructed from public descriptions): previous-day,
Asia, London and NY AM highs/lows as pools; London, NY AM and NY PM windows.
- At most about 1 trade a month.
- On 1-minute bars, 15 of 16 variants lost money after costs.
- The best 5-minute variant made +0.56R/trade on 14 in-sample trades, then went 0/2 out-of-sample.
- Not adopted. The SMT filter (NQ vs ES) is untested, since there is no ES data.

**Opening Range Breakout** (`orb.py`, after Zarattini & Aziz 2023): trades almost every day.

| | trades | win | expectancy (net) | max DD |
|---|---|---|---|---|
| paper rules (5m OR, stop other side, hold to close), in-sample | 265 | 29% | +0.22R | 17R |
| paper rules, out-of-sample (Apr–Nov 2026) | 107 | 24% | −0.03R | 22R |
| best of 12 variants (5m OR, 10% ATR stop), in-sample | 260 | 21% | +0.32R | 25R |
| same, out-of-sample | 133 | 20% | +0.09R ± 0.23 | 41R |

All 12 variants were positive in-sample, during a strongly trending period, and about flat
afterwards. This matches independent replications: gross returns reproduce, but net returns are
about zero.

The live cloud ORB bot uses a 2R take profit (bracket order; `ORB_TARGET_R` var, 1–5) with 15:55 ET as
the backstop exit. This target was set by request, not picked by a backtest: run `orb.py` with
`target_r=2.0` on your own data before trusting it.

## TradingView version

`tradingview/sweep_shift.pine` is a Pine Script v6 port of the same rules.

1. Open a **5-minute** chart of `MNQ1!`, `NQ1!`, `ES1!` or `MES1!`.
2. Pine Editor → paste the file → **Add to chart**.
3. In Properties, set commission (default $0.75 per contract per order, MNQ-like) and initial capital.
4. In Inputs, add CPI / NFP dates to **Skip days**. FOMC 2023–2026 is prefilled.
5. Strategy Tester shows the backtest on TradingView's data. The free plan loads only a few
   weeks of 5m history, so use the Python backtester for the long test.
6. For paper trading, create an alert on the strategy with "alert() function calls only". You get
   alerts on sweep, BOS and entry (with qty, stop, target). Place the trade in TradingView
   **Paper Trading**.

How it differs from the Python engine:
- TradingView's broker emulator decides the order of fills inside a bar. It does not assume the
  stop fills first.
- A Mode B limit can fill on the bar where the zone is marked.
- No news blackout, IFVG flag or data-gap check (Pine cannot read a calendar file).
- The displacement average may include the previous day's bars just after midnight.

The script has not been compiled here. If TradingView shows an error, copy it back.

## Phone alerts bot (free)

`python3 -m sweep_shift alerts` polls free Yahoo 5m data (`NQ=F`, about 10 min delayed), runs the
strategy and pushes signals to your phone. It never places orders.

1. Install the **ntfy** app (iOS / Android) and subscribe to a topic with a long random name,
   e.g. `nq-alerts-7f3k9q2m`. Anyone who knows the name can read it.
2. Test: `python3 -m sweep_shift alerts --ntfy-topic nq-alerts-7f3k9q2m --test-notify`
3. Run on trading days, with the computer awake:
   `python3 -m sweep_shift alerts --ntfy-topic nq-alerts-7f3k9q2m --equity 10000`

Alerts:
- **ENTER** (side, contracts, ~price, SL, TP)
- **CLOSE NOW** at the time exit, sent as an urgent push
- stop / target hit
- with `--verbose`, also sweeps and armed setups

Defaults:
- Strategy: `--strategy v1`. `spec` is the original rules; `silver_bullet` is experimental.
- FOMC days 2023–2026 are skipped (built-in list). Use `--news` to pass your own CSV.

Preview without waiting for the market:
`python3 -m sweep_shift alerts --replay bars_5m.csv --replay-from 2026-04-01 --replay-to 2026-04-30`

Telegram instead of ntfy: set the `TELEGRAM_TOKEN` environment variable and pass `--telegram-chat <id>`.

Because the data is delayed, every alert shows the bar time and how old the data is. A late
entry is worse than the backtest. For timely signals you need a real-time feed.

## Going to paper / live

`Session` is bar-driven (`on_bar` → state machine), so the same logic can run on a live 5m feed.
Doing that needs a broker adapter for real orders (bracket entry, stop and target, cancel at
11:00, flatten at 11:30) on a **futures paper / sim account**, for example Tradovate or
NinjaTrader sim, or IBKR paper. That adapter is not included.

Follow the spec: ≥ 2 years backtest, out-of-sample check, ≥ 3 months paper with the same rules.

## Layout

```
sweep_shift/params.py     parameters, instrument specs
sweep_shift/bars.py       Bar, CSV loader, resample, synthetic data
sweep_shift/news.py       economic calendar, blackout windows
sweep_shift/strategy.py   Session state machine (the strategy)
sweep_shift/backtest.py   day loop, skips, risk limits, setup log
sweep_shift/report.py     stats and tables
sweep_shift/cli.py        commands: backtest, compare, optimize, synth
tests/test_strategy.py    scripted long, mirrored short, Mode B, filters, limits
```

## Free phone messages (Telegram, optional)

Besides the ntfy alerts, the cloud bot can message you on Telegram (free). You get a message when:
- a bot places an order: shares, money in, target (what it hopes to win), stop (what it can lose);
- a trade closes (target, stop, 15:55 time exit, or Close button): in/out price and P/L;
- the day is done (16:05 ET, Mon-Fri, only if the bots ran): final P/L for all bots.

Setup (2 minutes):
1. In Telegram, message **@BotFather**, send `/newbot`, pick a name. It gives you a token.
2. Open your new bot and send it any message (e.g. "hi").
3. Open `https://api.telegram.org/bot<TOKEN>/getUpdates` in a browser and copy the number at `"chat":{"id":...`.
4. Then:

       cd cloud
       npx wrangler secret put TELEGRAM_BOT_TOKEN
       npx wrangler secret put TELEGRAM_CHAT_ID
       npx wrangler deploy

Without both secrets nothing is sent. A failed message never stops trading.
