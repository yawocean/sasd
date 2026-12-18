import { DASHBOARD_HTML } from "./dashboard.js";
// Sweep & Shift cloud bot — Cloudflare Worker.
// Every minute: pull real-time QQQ 5m bars from Alpaca (free IEX feed), run the strategy, and on an
// entry place ONE bracket order (entry + stop + target) on your Alpaca PAPER account; close at the
// time exit; push updates to your phone with ntfy.
// PAPER ONLY: the trading URL is hard-coded to paper-api.alpaca.markets.
// Research / paper trading only. Not financial advice.
//
// Setup: open https://<worker>/setup?token=<STATUS_TOKEN> and paste your Alpaca PAPER keys; they are
// checked against the paper API and stored in the STORE KV namespace. (Worker secrets
// ALPACA_KEY_ID / ALPACA_SECRET_KEY also work and take priority.)
// Secrets set at deploy: NTFY_TOPIC, STATUS_TOKEN. Optional vars: SYMBOL (QQQ), RISK_PCT (0.5).

// ════════════════════════════ strategy engine (port of sweep_shift/strategy.py)
export const LONG = 1, SHORT = -1;
const IDLE = "IDLE", WATCH = "WATCH_SWEEP", WAIT_BOS = "WAIT_BOS", MARK = "MARK_ZONE",
  WAIT_PB = "WAIT_PULLBACK", WAIT_TRIG = "WAIT_TRIGGER", IN_TRADE = "IN_TRADE", DONE = "DONE";

// times are minutes after midnight ET, bar times are bar OPEN times
export const SPEC = {
  barMinutes: 5, tick: 0.25,
  pmStart: 480, pmEnd: 565, winStart: 570, winEnd: 660, hardFlat: 690,
  swingN: 2, minSweepTicks: 1, bosTimeout: 12, dispMult: 1.2, dispLookback: 20,
  minFvgTicks: 2, fvgConfirmBars: 2, freezeBars: 2,
  entryMode: "A", entryFib: 0.705, pullbackTimeout: 10,
  stopBuffer: 2.0, minRR: 2.0, riskPct: 0.5, pointValue: 2.0, commission: 0.75, slippageTicks: 1,
  eqFilter: true, targetR: null,
};
// research pick "v1" (see README): A, no EQ filter, 2R target, window to 11:15, flat 12:00, FVG up to BOS+4
export const V1 = { ...SPEC, eqFilter: false, targetR: 2.0, winEnd: 675, hardFlat: 720, fvgConfirmBars: 4 };
// v1 scaled to QQQ (≈ NQ / 41): 1 cent ticks, 5 cent stop buffer, shares
export const V1_QQQ = { ...V1, tick: 0.01, stopBuffer: 0.05, pointValue: 1.0, commission: 0.0, slippageTicks: 1 };

const body = (b) => Math.abs(b.c - b.o);

export class Session {
  constructor(p, equity) {
    this.p = p; this.equity = equity;
    this.bars = []; this.psh = null; this.psl = null; this.state = IDLE;
    this.trade = null; this.records = []; this.rec = null; this.skip = null;
    this.dir = 0; this.sweepIdx = -1; this.bosIdx = -1; this.markIdx = -1;
    this.p1 = 0; this.p0 = 0; this.structure = null; this.lastExt = -1; this.frozen = false;
    this.fvg = null; this.limit = null; this.pbExt = null;
    this.slip = p.slippageTicks * p.tick;
  }
  get done() { return this.state === DONE; }

  onBar(b) {
    const p = this.p, i = this.bars.length;
    if (i && b.ts <= this.bars[i - 1].ts) throw new Error("bars must be strictly increasing");
    this.bars.push(b);
    if (p.pmStart <= b.t && b.t < p.pmEnd) {
      this.psh = this.psh === null ? b.h : Math.max(this.psh, b.h);
      this.psl = this.psl === null ? b.l : Math.min(this.psl, b.l);
      return;
    }
    if (this.state === IDLE) {
      if (b.t < p.winStart) return;
      if (this.psh === null) { this.skip = "no_premarket_data"; this.state = DONE; return; }
      this.state = WATCH;
    }
    if (this.state !== DONE) this.step(i, b);
    if (this.state !== DONE && (b.t + p.barMinutes) % 1440 >= p.hardFlat) this.flatten(b);
  }

  finish() {
    if (this.state === IN_TRADE && this.bars.length) {
      const last = this.bars[this.bars.length - 1];
      this.exit(last.c, "end_of_data", last);
    } else if (this.rec) this.endSetup("end_of_data", DONE);
    this.state = DONE;
  }

  // helpers
  inWindow(b) { return this.p.winStart <= b.t && b.t < this.p.winEnd; }
  sweepDir(b) {
    const m = this.p.minSweepTicks * this.p.tick;
    const lo = b.l < this.psl - m && b.c > this.psl;
    const hi = b.h > this.psh + m && b.c < this.psh;
    if (lo && hi) return 0;
    return lo ? LONG : hi ? SHORT : 0;
  }
  isSwing(i, d) {
    const n = this.p.swingN, B = this.bars;
    if (i - n < 0 || i + n >= B.length) return false;
    for (let j = i - n; j <= i + n; j++) {
      if (j === i) continue;
      if (d === LONG ? !(B[i].h > B[j].h) : !(B[i].l < B[j].l)) return false;
    }
    return true;
  }
  structureLevel(sweepIdx, d) {
    const n = this.p.swingN;
    for (let i = sweepIdx - n; i >= n; i--) if (this.isSwing(i, d)) { this.structIdx = i; return d === LONG ? this.bars[i].h : this.bars[i].l; }
    return null;
  }
  isDisplacement(i) {
    const prev = this.bars.slice(Math.max(0, i - this.p.dispLookback), i);
    if (!prev.length) return false;
    const avg = prev.reduce((s, b) => s + body(b), 0) / prev.length;
    return body(this.bars[i]) >= this.p.dispMult * avg;
  }
  breaksP1(b) { return this.dir === LONG ? b.l < this.p1 : b.h > this.p1; }
  fib(r) { return this.p0 - r * (this.p0 - this.p1); }
  updateLeg(i, b) {
    if (this.frozen) return;
    const isNew = this.dir === LONG ? b.h > this.p0 : b.l < this.p0;
    if (isNew) { this.p0 = this.dir === LONG ? b.h : b.l; this.lastExt = i; }
    else if (i - this.lastExt >= this.p.freezeBars) this.frozen = true;
  }
  trackDepth(b) {
    const x = this.dir === LONG ? b.l : b.h;
    this.pbExt = this.pbExt === null ? x : (this.dir === LONG ? Math.min(this.pbExt, x) : Math.max(this.pbExt, x));
  }
  findFvg() {
    const B = this.bars, d = this.dir;
    const lastC = Math.min(this.bosIdx + this.p.fvgConfirmBars, B.length - 1);
    const minSize = this.p.minFvgTicks * this.p.tick - 1e-9;
    let best = null, bestDist = null;
    for (let a = this.sweepIdx; a < lastC - 1; a++) {
      const c = a + 2;
      const bottom = d === LONG ? B[a].h : B[c].h;
      const top = d === LONG ? B[c].l : B[a].l;
      if (top - bottom >= minSize && top > bottom) {
        const dist = Math.abs(a + 1 - this.bosIdx);
        if (bestDist === null || dist < bestDist) { best = { top, bottom, mid: a + 1 }; bestDist = dist; }
      }
    }
    return best;
  }
  // every gap in the same scan range findFvg uses (for the dashboard chart; does not change decisions)
  listFvgs(sweepIdx, bosIdx, d) {
    const B = this.bars, out = [];
    const lastC = Math.min(bosIdx + this.p.fvgConfirmBars, B.length - 1);
    const minSize = this.p.minFvgTicks * this.p.tick - 1e-9;
    for (let a = sweepIdx; a < lastC - 1; a++) {
      const c = a + 2;
      const bottom = d === LONG ? B[a].h : B[c].h;
      const top = d === LONG ? B[c].l : B[a].l;
      if (top - bottom >= minSize && top > bottom) out.push({ top, bottom, mid: a + 1 });
    }
    return out;
  }

  // records
  endSetup(reason, state) {
    if (this.rec) {
      if (reason) this.rec.skip = reason;
      this.rec.p0 = this.p0; this.rec.p1 = this.p1;
      if (this.bars.length) this.rec.endTs = this.bars[this.bars.length - 1].ts;
      this.records.push(this.rec); this.rec = null;
    }
    this.state = state;
  }
  skipTo(reason) { this.endSetup(reason, DONE); return false; }

  // states
  step(i, b) {
    switch (this.state) {
      case WATCH: return this.watch(i, b);
      case WAIT_BOS: return this.waitBos(i, b);
      case MARK: return this.markZone(i, b);
      case WAIT_PB: return this.waitPullback(i, b);
      case WAIT_TRIG: return this.waitTrigger(i, b);
      case IN_TRADE: return this.manage(i, b, false);
    }
  }
  watch(i, b) {
    if (!this.inWindow(b)) { if (b.t >= this.p.winEnd) this.state = DONE; return; }
    const d = this.sweepDir(b);
    if (d) this.startSetup(i, b, d);
  }
  startSetup(i, b, d) {
    if (this.rec) this.endSetup("superseded_by_new_sweep", WATCH);
    this.dir = d; this.sweepIdx = i; this.bosIdx = -1; this.markIdx = -1;
    this.p1 = d === LONG ? b.l : b.h; this.fvg = null; this.pbExt = null; this.limit = null;
    this.rec = { dir: d, sweepTs: b.ts, sweepIdx: i, sweepExtreme: this.p1, psh: this.psh, psl: this.psl };
    this.structIdx = -1;
    this.structure = this.structureLevel(i, d);
    if (this.structure === null) { this.endSetup("no_structure_level", WATCH); return; }
    this.rec.structure = this.structure; this.rec.structTs = this.bars[this.structIdx].ts;
    this.state = WAIT_BOS;
  }
  waitBos(i, b) {
    if (!this.inWindow(b)) { this.endSetup("window_closed", DONE); return; }
    const nd = this.sweepDir(b);
    if (nd) { this.startSetup(i, b, nd); return; }
    if (this.breaksP1(b)) { this.endSetup("sweep_extreme_broken", WATCH); return; }
    if (i - this.sweepIdx > this.p.bosTimeout) { this.endSetup("bos_timeout", WATCH); return; }
    const past = this.dir === LONG ? b.c > this.structure : b.c < this.structure;
    if (past && this.isDisplacement(i)) {
      this.bosIdx = i; this.rec.bosTs = b.ts; this.rec.bosIdx = i;
      const leg = this.bars.slice(this.sweepIdx, i + 1);
      this.p0 = this.dir === LONG ? Math.max(...leg.map((x) => x.h)) : Math.min(...leg.map((x) => x.l));
      let last = -1;
      leg.forEach((x, k) => { if ((this.dir === LONG ? x.h : x.l) === this.p0) last = k; });
      this.lastExt = last + this.sweepIdx;
      this.frozen = false;
      this.state = MARK;
      this.markZone(i, b);
    }
  }
  markZone(i, b) {
    if (i > this.bosIdx) {
      if (!this.inWindow(b)) { this.endSetup("window_closed", DONE); return; }
      if (this.breaksP1(b)) { this.endSetup("sweep_extreme_broken", WATCH); this.watch(i, b); return; }
      this.updateLeg(i, b);
    }
    if (i < this.bosIdx + this.p.fvgConfirmBars) return;
    const f = this.findFvg();
    if (!f) { this.endSetup("no_fvg", WATCH); return; }
    this.fvg = f; this.rec.fvgTop = f.top; this.rec.fvgBottom = f.bottom;
    this.markIdx = i; this.state = WAIT_PB;
    if (this.p.entryMode === "B") this.limit = this.fib(this.p.entryFib);
  }
  waitPullback(i, b) {
    if (this.p.entryMode === "B") return this.waitLimit(i, b);
    this.updateLeg(i, b); this.trackDepth(b);
    if (this.breaksP1(b)) { this.endSetup("point_1_broken", DONE); return; }
    if (!this.inWindow(b)) { this.endSetup("window_closed", DONE); return; }
    if (i - this.markIdx > this.p.pullbackTimeout) { this.endSetup("pullback_timeout", DONE); return; }
    const touched = this.dir === LONG ? b.l <= this.fvg.top : b.h >= this.fvg.bottom;
    if (touched) { this.state = WAIT_TRIG; this.checkTrigger(i, b); }
  }
  waitTrigger(i, b) {
    this.updateLeg(i, b); this.trackDepth(b);
    if (this.breaksP1(b)) { this.endSetup("point_1_broken", DONE); return; }
    if (!this.inWindow(b)) { this.endSetup("window_closed", DONE); return; }
    if (i - this.markIdx > this.p.pullbackTimeout) { this.endSetup("pullback_timeout", DONE); return; }
    this.checkTrigger(i, b);
  }
  checkTrigger(i, b) {
    const out = this.dir === LONG ? b.c > this.fvg.top : b.c < this.fvg.bottom;
    if (out) this.tryEnter(b.c, b, true);
  }
  waitLimit(i, b) {
    const d = this.dir;
    if (!this.inWindow(b)) { this.endSetup("window_closed", DONE); return; }
    if (i - this.markIdx > this.p.pullbackTimeout) { this.endSetup("pullback_timeout", DONE); return; }
    const lim = this.limit;
    const touched = d === LONG ? b.l <= lim : b.h >= lim;
    const gapped = d === LONG ? b.o <= this.p1 : b.o >= this.p1;
    if (touched && !gapped) {
      this.trackDepth(b);
      const planned = d === LONG ? Math.min(b.o, lim) : Math.max(b.o, lim);
      if (this.tryEnter(planned, b, false)) this.manage(i, b, true);
      return;
    }
    this.trackDepth(b);
    if (this.breaksP1(b)) { this.endSetup("point_1_broken", DONE); return; }
    this.updateLeg(i, b);
    this.limit = this.fib(this.p.entryFib);
  }

  // trade (simulated fills, used for backtest parity; live orders are placed by the broker code)
  tryEnter(planned, b, atClose) {
    const p = this.p, d = this.dir;
    if (p.eqFilter && d * (this.fib(0.5) - planned) <= 0) return this.skipTo(d === LONG ? "not_in_discount" : "not_in_premium");
    const stop = this.p1 - d * p.stopBuffer;
    const risk = Math.abs(planned - stop);
    const target = p.targetR != null ? planned + d * p.targetR * risk : (d === LONG ? this.psh : this.psl);
    const reward = d * (target - planned);
    if (risk <= 0 || reward + 1e-9 < p.minRR * risk) return this.skipTo("rr_below_min");
    const qty = Math.floor(this.equity * p.riskPct / 100 / (risk * p.pointValue) + 1e-9);
    if (qty < 1) return this.skipTo("size_zero");
    const fill = planned + d * this.slip;
    this.trade = {
      dir: d, entryBar: b, entryAtClose: atClose, planned, fill, stop, target, qty,
      riskDollars: qty * risk * p.pointValue, pnl: -p.commission * qty, reasons: [], open: true,
    };
    Object.assign(this.rec, { entry: planned, stop, target, qty, plannedR: reward / risk, entryTs: b.ts });
    this.state = IN_TRADE;
    return true;
  }
  manage(i, b, fillBar) {
    const tr = this.trade, d = tr.dir;
    if (d === LONG ? b.l <= tr.stop : b.h >= tr.stop) {
      const gap = d === LONG ? b.o < tr.stop : b.o > tr.stop;
      this.exit(gap && !fillBar ? b.o : tr.stop, "stop", b);
      return;
    }
    if (fillBar) return;
    if (d === LONG ? b.h >= tr.target : b.l <= tr.target) {
      const gap = d === LONG ? b.o > tr.target : b.o < tr.target;
      this.exit(gap ? b.o : tr.target, "target", b);
    }
  }
  exit(px, reason, b) {
    const tr = this.trade, p = this.p, d = tr.dir;
    const adj = px - d * this.slip;
    tr.pnl += (adj - tr.fill) * d * p.pointValue * tr.qty - p.commission * tr.qty;
    tr.reasons.push(reason); tr.open = false; tr.exitBar = b; tr.R = tr.pnl / tr.riskDollars;
    Object.assign(this.rec, { exitReason: reason, R: tr.R, exitTs: b.ts, exitPx: px });
    this.endSetup(null, DONE);
  }
  flatten(b) {
    if (this.state === IN_TRADE) this.exit(b.c, "hard_flat", b);
    else if (this.rec) this.endSetup("hard_flat", DONE);
    this.state = DONE;
  }
}

// ════════════════════════════ time helpers (ET)
const fmt = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23",
});
export function etParts(ms) {
  const o = {};
  for (const x of fmt.formatToParts(new Date(ms))) o[x.type] = x.value;
  return { day: `${o.year}-${o.month}-${o.day}`, min: Number(o.hour) * 60 + Number(o.minute), dow: o.weekday };
}
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

// FOMC statement days (federalreserve.gov) — no trading on these days
export const FOMC = new Set([
  "2025-12-10", "2026-01-28", "2026-03-18", "2026-04-29", "2026-06-17", "2026-07-29", "2026-09-16",
  "2026-10-28", "2026-12-09",
]);

// ════════════════════════════ Alpaca (PAPER) + ntfy
const PAPER = "https://paper-api.alpaca.markets";
const DATA = "https://data.alpaca.markets";

export async function getKeys(env) {
  if (env.ALPACA_KEY_ID && env.ALPACA_SECRET_KEY) return { id: env.ALPACA_KEY_ID, secret: env.ALPACA_SECRET_KEY };
  if (env.STORE) {
    const v = await env.STORE.get("alpaca", "json");
    if (v && v.id && v.secret) return v;
  }
  return null;
}
async function alpaca(env, base, path, init = {}, keys = null) {
  const k = keys || env.__keys || (await getKeys(env));
  if (!k) throw new Error("Alpaca keys not set: open /setup?token=...");
  const headers = { "APCA-API-KEY-ID": k.id, "APCA-API-SECRET-KEY": k.secret, "Content-Type": "application/json" };
  const r = await fetch(base + path, { ...init, headers: { ...headers, ...(init.headers || {}) } });
  const text = await r.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { ok: r.ok, status: r.status, data };
}

const PRIO = { min: 1, low: 2, default: 3, high: 4, urgent: 5 };
const ALPACA_DASH = "https://app.alpaca.markets/paper/dashboard/overview";
// One consistent format: emoji tag(s) + short title, then aligned lines. Tap opens Alpaca paper.
export async function push(env, title, message, priority = "default", tags = []) {
  if (!env.NTFY_TOPIC) return;
  const body = {
    topic: env.NTFY_TOPIC, title, message, priority: PRIO[priority] || 3,
    tags: Array.isArray(tags) ? tags : String(tags).split(",").filter(Boolean),
    click: ALPACA_DASH,
  };
  await fetch("https://ntfy.sh/", { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
}

// ── text messages through Bland AI (optional). Secrets: BLAND_API_KEY, BLAND_FROM (your Bland number, E.164),
// BLAND_TO (your phone, E.164). Without all three this does nothing. Never throws: a failed text must not stop trading.
export async function sms(env, text) {
  if (!env.BLAND_API_KEY || !env.BLAND_FROM || !env.BLAND_TO) return false;
  try {
    const r = await fetch("https://api.bland.ai/v1/sms/send", {
      method: "POST",
      headers: { authorization: env.BLAND_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ user_number: env.BLAND_TO, agent_number: env.BLAND_FROM, agent_message: String(text).slice(0, 600) }),
    });
    if (!r.ok) console.log("bland sms failed", r.status, (await r.text()).slice(0, 200));
    return r.ok;
  } catch (e) {
    console.log("bland sms error", e && e.message || e);
    return false;
  }
}
const BOT_NAME = { v1: "Sweep&Shift", orb: "ORB", gap: "Gap fill" };
// text when a bracket order is placed: size, money in, what it hopes to make, what it can lose
export async function smsEntry(env, bot, symbol, dirTxt, qty, px, stop, target) {
  const win = Math.abs(target - px) * qty, lose = Math.abs(px - stop) * qty;
  await sms(env, `${BOT_NAME[bot]} ${dirTxt} ${symbol} order placed (paper)\n` +
    `${qty} sh @ ~$${px.toFixed(2)} = $${(qty * px).toFixed(0)} in\n` +
    `Target $${target.toFixed(2)}: win ~$${win.toFixed(2)}\nStop $${stop.toFixed(2)}: lose ~$${lose.toFixed(2)}`);
}
const money = (x) => `${x < 0 ? "-" : "+"}$${Math.abs(x).toFixed(2)}`;
const rr = (x) => `${x < 0 ? "" : "+"}${x.toFixed(2)}R`;
const dayLabel = (day) => new Date(day + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
async function saveResult(env, day, res, strategy = "v1") {
  if (!env.STORE) return;
  const key = strategy === "v1" ? `result:${day}` : `result:${strategy}:${day}`;
  await env.STORE.put(key, JSON.stringify(res), { expirationTtl: 40 * 86400 });
  const log = (await env.STORE.get("log", "json")) || [];
  log.push({ day, strategy, ...res });
  await env.STORE.put("log", JSON.stringify(log.slice(-300)));
  if (res.trade) {   // a trade just closed (target, stop, time exit or manual close): text the fill
    await sms(env, `${BOT_NAME[strategy] || strategy} ${res.symbol} ${res.dir} FILLED/closed (${res.how})\n` +
      `${res.qty} sh: in $${res.entry.toFixed(2)} out $${res.exit.toFixed(2)}\nResult ${money(res.pnl)}`);
  }
}
// end-of-day text: total P/L of every bot's trade today (sent after the 15:55 closes)
export async function dailyRecap(env, day) {
  if (!env.STORE) return;
  const rows = [["v1", "result:"], ["orb", "result:orb:"], ["gap", "result:gap:"]];
  const lines = []; let total = 0, n = 0, wins = 0;
  for (const [bot, prefix] of rows) {
    const v = await env.STORE.get(`${prefix}${day}`, "json");
    if (!v) continue;
    if (v.trade) { n++; total += v.pnl; if (v.pnl > 0) wins++; lines.push(`${BOT_NAME[bot]} ${v.symbol} ${v.dir} ${money(v.pnl)}`); }
    else lines.push(`${BOT_NAME[bot]} ${v.skip ? "skipped (" + v.skip + ")" : "no trade"}`);
  }
  if (!lines.length) return;   // market holiday or the bots never ran
  const text = `Final P/L ${dayLabel(day)}: ${n ? money(total) : "$0.00 (no trades)"}\n` +
    (n ? `${n} trade${n > 1 ? "s" : ""}, ${wins} win${wins === 1 ? "" : "s"}, ${n - wins} loss${n - wins === 1 ? "" : "es"}\n` : "") + lines.join("\n");
  await sms(env, text);
  await push(env, `Day P/L ${n ? money(total) : "$0.00"}`, lines.join("\n"), "default", ["moneybag"]);
}
function addDays(day, n) {
  const d = new Date(day + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
async function recapSection(env, friday, prefix) {
  const lines = [];
  let n = 0, wins = 0, pnl = 0, R = 0;
  for (let k = -4; k <= 0; k++) {
    const day = addDays(friday, k);
    const v = env.STORE ? await env.STORE.get(`${prefix}${day}`, "json") : null;
    const wd = dayLabel(day).split(",")[0];
    if (!v) { lines.push(`${wd}  -`); continue; }
    if (v.skip) { lines.push(`${wd}  ${v.skip}`); continue; }
    if (!v.trade) { lines.push(`${wd}  no setup`); continue; }
    n++; pnl += v.pnl; if (v.R != null) R += v.R; if (v.pnl > 0) wins++;
    lines.push(`${wd}  ${v.dir} ${money(v.pnl)}${v.R != null ? ` (${rr(v.R)})` : ""} ${v.how}`);
  }
  const head = n ? `Trades ${n} | Wins ${wins} | Losses ${n - wins}\nP/L ${money(pnl)} (${rr(R)})` : "No trades this week";
  return `${head}\n${lines.join("\n")}`;
}
async function weeklyRecap(env, friday) {
  const v1 = await recapSection(env, friday, "result:");
  const orb = await recapSection(env, friday, "result:orb:");
  const gap = await recapSection(env, friday, "result:gap:");
  await push(env, "Week recap",
    `SWEEP & SHIFT (QQQ)\n${v1}\n\nORB (QQQM)\n${orb}\n\nGAP FILL (ONEQ)\n${gap}`, "default", ["bar_chart"]);
}
function tradeResult(order, exitPx, pnlOverride) {
  const dir = order.side === "buy" ? 1 : -1;
  const qty = Number(order.filled_qty || order.qty);
  const entry = Number(order.filled_avg_price);
  const stopLeg = (order.legs || []).find((l) => l.type === "stop");
  const riskSh = stopLeg && stopLeg.stop_price ? Math.abs(entry - Number(stopLeg.stop_price)) : null;
  const pnl = pnlOverride != null ? pnlOverride : (exitPx - entry) * dir * qty;
  const R = riskSh ? pnl / (riskSh * qty) : null;
  return { trade: true, symbol: order.symbol, dir: dir === 1 ? "LONG" : "SHORT", qty, entry, exit: exitPx, pnl, R };
}

async function todaysBars(env, symbol, nowMs) {
  const start = new Date(nowMs - 20 * 3600 * 1000).toISOString();     // covers ET midnight onward
  const q = `/v2/stocks/bars?symbols=${symbol}&timeframe=5Min&start=${start}&limit=1000&feed=iex&sort=asc`;
  const r = await alpaca(env, DATA, q);
  if (!r.ok) throw new Error(`bars ${r.status}: ${JSON.stringify(r.data).slice(0, 200)}`);
  const raw = (r.data.bars && r.data.bars[symbol]) || [];
  const today = etParts(nowMs).day;
  const out = [];
  for (const x of raw) {
    const ts = Date.parse(x.t);
    if (ts + 5 * 60000 > nowMs) continue;                               // still forming
    const e = etParts(ts);
    if (e.day !== today) continue;
    out.push({ ts, t: e.min, day: e.day, o: x.o, h: Math.max(x.h, x.o, x.c), l: Math.min(x.l, x.o, x.c), c: x.c });
  }
  return out;
}

const clientId = (day) => `ss-v1-${day}`;
const r2 = (x) => Math.round(x * 100) / 100;

async function getBotOrder(env, day) {
  const r = await alpaca(env, PAPER, `/v2/orders:by_client_order_id?client_order_id=${clientId(day)}&nested=true`);
  return r.ok ? r.data : null;
}

// ════════════════════════════ the minute job
export async function tick(env, nowMs = Date.now(), dryRun = false) {
  const now = etParts(nowMs);
  const symbol = env.SYMBOL || "QQQ";
  const P = { ...V1_QQQ, riskPct: Number(env.RISK_PCT || 0.5) };
  const log = { now: `${now.day} ${hhmm(now.min)} ET`, symbol, dryRun };
  if (dryRun) env = { ...env, NTFY_TOPIC: "" };            // status page: no pushes, no orders
  if (now.dow === "Sat" || now.dow === "Sun") return { ...log, idle: "weekend" };
  if (!dryRun && (now.min < 9 * 60 + 25 || now.min > P.hardFlat + 10)) return { ...log, idle: "outside 09:25-12:10 ET" };

  if (FOMC.has(now.day)) {
    if (now.min === 9 * 60 + 25 && !dryRun) {
      await push(env, `${symbol} | no trading today`, `${dayLabel(now.day)}: FOMC day (Fed decision 14:00 ET).\nBot sits out.`, "low", ["calendar"]);
      await saveResult(env, now.day, { skip: "FOMC" });
    }
    return { ...log, idle: "FOMC day", thinking: "FOMC day (Fed decision 14:00 ET). Sitting out today." };
  }

  const keys = await getKeys(env);
  if (!keys) return { ...log, idle: "waiting for Alpaca keys: open /setup", thinking: "Waiting for Alpaca keys." };
  env = { ...env, __keys: keys };
  const acct = await alpaca(env, PAPER, "/v2/account");
  if (!acct.ok) throw new Error(`account ${acct.status}: ${JSON.stringify(acct.data).slice(0, 200)}`);
  const equity = Number(acct.data.equity);

  const bars = await todaysBars(env, symbol, nowMs);
  const s = new Session(P, equity);
  for (const b of bars) { s.onBar(b); if (s.done) break; }
  log.bars = bars.length; log.state = s.state; log.psh = s.psh; log.psl = s.psl;
  log.setups = s.records.length + (s.rec ? 1 : 0);

  // daily heartbeat
  if (now.min === 9 * 60 + 25) {
    await push(env, `${symbol} bot ready | ${dayLabel(now.day)}`,
      s.psh === null ? "No premarket bars yet (thin IEX data).\nWatching 09:30-11:15 ET anyway."
        : `Premarket high  ${s.psh.toFixed(2)}\nPremarket low   ${s.psl.toFixed(2)}\nWatching 09:30-11:15 ET for a sweep.`,
      "low", ["green_circle"]);
  }

  const existing = await getBotOrder(env, now.day);
  log.order = existing ? existing.status : null;
  log.thinking = explainV1(s, P, now);
  log.chart = v1Chart(s, P, bars);
  log.timeline = [...s.records, ...(s.rec ? [{ ...s.rec, open: true }] : [])].map((r) => ({
    time: hhmm(etParts(r.sweepTs).min), dir: r.dir === LONG ? "LONG" : "SHORT", swept: r.sweepExtreme,
    structure: r.structure ?? null, fvg: r.fvgTop != null ? [r.fvgBottom, r.fvgTop] : null,
    outcome: r.open ? "in progress" : r.exitReason ? `${r.exitReason} ${rr(r.R)}` : (SKIP_TEXT[r.skip] || r.skip || ""),
  }));

  // ── entry: engine entered on the latest completed bar and we have no order yet today
  const tr = s.trade;
  if (tr && !existing && now.min < P.hardFlat && !dryRun) {
    const barEndMs = tr.entryBar.ts + P.barMinutes * 60000;
    const ageMin = (nowMs - barEndMs) / 60000;
    if (ageMin <= 6) {
      const side = tr.dir === LONG ? "buy" : "sell";
      const order = {
        symbol, qty: String(tr.qty), side, type: "market", time_in_force: "day",
        order_class: "bracket", client_order_id: clientId(now.day),
        take_profit: { limit_price: r2(tr.target) }, stop_loss: { stop_price: r2(tr.stop) },
      };
      const r = await alpaca(env, PAPER, "/v2/orders", { method: "POST", body: JSON.stringify(order) });
      const dirTxt = tr.dir === LONG ? "LONG" : "SHORT";
      if (r.ok) {
        const riskSh = Math.abs(tr.planned - tr.stop);
        await push(env, `${symbol} ${dirTxt} entered (paper)`,
          `Entry   ~${tr.planned.toFixed(2)} (market)\n` +
          `Stop    ${r2(tr.stop).toFixed(2)}  (risk ${riskSh.toFixed(2)}/sh)\n` +
          `Target  ${r2(tr.target).toFixed(2)}  (2R)\n` +
          `Size    ${tr.qty} sh | risk $${(riskSh * tr.qty).toFixed(2)} (${P.riskPct}%)\n` +
          `Closes  ${hhmm(P.hardFlat)} ET if still open`,
          "high", ["rotating_light", tr.dir === LONG ? "chart_with_upwards_trend" : "chart_with_downwards_trend"]);
        await smsEntry(env, "v1", symbol, dirTxt, tr.qty, tr.planned, r2(tr.stop), r2(tr.target));
        log.placed = order;
      } else {
        await push(env, `${symbol} order FAILED`, `Alpaca said ${r.status}:\n${JSON.stringify(r.data).slice(0, 300)}`, "high", ["warning"]);
        log.orderError = r.data;
      }
    } else {
      log.missed = `entry signal ${ageMin.toFixed(1)} min old, not placed`;
    }
  }

  // ── time exit: after hard flat, close our position and cancel its bracket legs
  const savedV1 = env.STORE && !dryRun ? await env.STORE.get(`result:${now.day}`, "json") : null;
  if (now.min >= P.hardFlat && now.min <= P.hardFlat + 10 && existing && !dryRun && !savedV1) {
    const pos = await alpaca(env, PAPER, `/v2/positions/${symbol}`);
    if (pos.ok && Number(pos.data.qty) !== 0) {
      for (const leg of existing.legs || []) {
        if (["new", "accepted", "held", "pending_new", "partially_filled"].includes(leg.status)) {
          await alpaca(env, PAPER, `/v2/orders/${leg.id}`, { method: "DELETE" });
        }
      }
      const closed = await alpaca(env, PAPER, `/v2/positions/${symbol}`, { method: "DELETE" });
      if (closed.ok) {
        const res = { ...tradeResult(existing, Number(pos.data.current_price), Number(pos.data.unrealized_pl)), how: "time exit" };
        await saveResult(env, now.day, res);
        await push(env, `${symbol} closed at ${hhmm(P.hardFlat)} | ${money(res.pnl)}`,
          `${res.dir} ${res.qty} sh\nIn  ${res.entry.toFixed(2)}  ->  Out ~${res.exit.toFixed(2)}\n` +
          `Result ${money(res.pnl)}${res.R != null ? ` (${rr(res.R)})` : ""}\nReason: time exit`,
          "default", ["alarm_clock", res.pnl >= 0 ? "white_check_mark" : "x"]);
      } else {
        await push(env, `${symbol} CLOSE FAILED`, `Close your ${symbol} position in Alpaca.\n${closed.status}: ${JSON.stringify(closed.data).slice(0, 200)}`,
          "urgent", ["warning"]);
      }
      log.timeExit = closed.ok;
    } else if (now.min === P.hardFlat) {
      const leg = (existing.legs || []).find((l) => l.status === "filled");
      if (leg && existing.filled_avg_price) {
        const how = leg.type === "limit" ? "target" : "stop";
        const res = { ...tradeResult(existing, Number(leg.filled_avg_price)), how };
        await saveResult(env, now.day, res);
        await push(env, `${symbol} ${how} hit | ${money(res.pnl)}`,
          `${res.dir} ${res.qty} sh\nIn  ${res.entry.toFixed(2)}  ->  Out ${res.exit.toFixed(2)}\n` +
          `Result ${money(res.pnl)}${res.R != null ? ` (${rr(res.R)})` : ""}\nReason: ${how === "target" ? "take profit" : "stop loss"}`,
          "default", [how === "target" ? "dart" : "x"]);
      } else {
        await saveResult(env, now.day, { trade: false });
        await push(env, `${symbol} order ${existing.status}`, `Bot order status: ${existing.status}. Check Alpaca.`, "default", ["grey_question"]);
      }
    }
  } else if (now.min === P.hardFlat && !existing && !dryRun && !FOMC.has(now.day)) {
    await saveResult(env, now.day, { trade: false });
    await push(env, `${symbol} | no trade today`, "No valid setup between 09:30 and 11:15 ET.", "min", ["zzz"]);
  }
  return log;
}

// ════════════════════════════ plain-English "what is the bot thinking"
const SKIP_TEXT = {
  superseded_by_new_sweep: "replaced by a newer sweep", sweep_extreme_broken: "price ran through the sweep wick",
  bos_timeout: "no break of structure in time", no_structure_level: "no swing point to break",
  no_fvg: "no fair value gap formed", window_closed: "entry window closed", pullback_timeout: "no pullback in time",
  point_1_broken: "price broke the sweep wick", not_in_discount: "entry above the 50% level",
  not_in_premium: "entry below the 50% level", rr_below_min: "reward too small for the risk",
  size_zero: "size rounded to 0", no_target: "no target", hard_flat: "time ran out", end_of_data: "day ended",
};
export function explainV1(s, P, now) {
  const f = (x) => (x == null ? "-" : Number(x).toFixed(2));
  const side = s.dir === LONG ? "long" : "short";
  if (now.min < P.pmStart) return "Night mode. Premarket levels start forming at 08:00 ET.";
  if (now.min < P.pmEnd) return `Building the premarket range (08:00-09:25 ET). So far high ${f(s.psh)}, low ${f(s.psl)}.`;
  switch (s.state) {
    case "IDLE": return "Levels set. Waiting for the 09:30 open.";
    case "WATCH_SWEEP": return `Watching for a sweep: a candle that wicks above ${f(s.psh)} or below ${f(s.psl)} and closes back inside. Window closes ${hhmm(P.winEnd)} ET.`;
    case "WAIT_BOS": return `Premarket ${s.dir === LONG ? "low" : "high"} swept (wick ${f(s.p1)}). Waiting for a strong candle to close ${s.dir === LONG ? "above" : "below"} ${f(s.structure)} within ${P.bosTimeout} candles.`;
    case "MARK_ZONE": return `Structure broke ${s.dir === LONG ? "up" : "down"}. Looking for the fair value gap the move left behind.`;
    case "WAIT_PULLBACK": return `Gap marked at ${f(s.fvg.bottom)}-${f(s.fvg.top)}. Waiting for price to pull back into it for a ${side}.`;
    case "WAIT_TRIGGER": return `Price is inside the gap. Entry when a candle closes ${s.dir === LONG ? "above " + f(s.fvg.top) : "below " + f(s.fvg.bottom)}.`;
    case "IN_TRADE": { const t = s.trade; return `In a ${side}: ~${f(t.planned)}, stop ${f(t.stop)}, target ${f(t.target)}. Auto-close ${hhmm(P.hardFlat)} ET.`; }
    default: {
      if (s.trade) {
        const why = s.trade.reasons.at(-1);
        return `Traded today: ${side}, ${why === "hard_flat" ? "closed at " + hhmm(P.hardFlat) : why} (${rr(s.trade.R)} in the model). Done until tomorrow.`;
      }
      if (s.skip === "no_premarket_data") return "No premarket data today, so no levels. Sitting out.";
      const last = s.records.at(-1);
      return last ? `Done for today. Last setup ended: ${SKIP_TEXT[last.skip] || last.skip}.` : "Done for today. No sweep in the window.";
    }
  }
}

// ════════════════════════════ chart data for the dashboard: candles + everything the engine drew
const FIB_SHOW = [0, 0.5, 0.705, 1];
export function v1Chart(s, P, allBars) {
  const bm = P.barMinutes;
  const B = allBars.filter((b) => b.t >= P.pmStart);
  const tOf = (ts) => { const b = allBars.find((x) => x.ts === ts); return b ? b.t : null; };
  const lastT = B.length ? B[B.length - 1].t + bm : P.pmStart;
  const c = {
    bars: B.map((b) => [b.t, b.o, b.h, b.l, b.c]), barMin: bm, xStart: P.pmStart, xEnd: Math.max(lastT, P.hardFlat), now: lastT,
    spans: [{ from: P.pmStart, to: P.pmEnd, label: "premarket range" }, { from: P.winStart, to: P.winEnd, label: "entry window" }],
    lines: [], zones: [], marks: [],
  };
  if (s.psh != null) {
    c.lines.push({ y: s.psh, from: P.pmStart, to: c.xEnd, kind: "level", label: "Premarket high" });
    c.lines.push({ y: s.psl, from: P.pmStart, to: c.xEnd, kind: "level", label: "Premarket low" });
  }
  const recs = [...s.records, ...(s.rec ? [{ ...s.rec, p0: s.p0, p1: s.p1, live: true }] : [])];
  recs.forEach((r, n) => {
    const tag = recs.length > 1 ? `#${n + 1} ` : "";
    const long = r.dir === LONG, st = tOf(r.sweepTs);
    const end = r.exitTs ? tOf(r.exitTs) + bm : r.endTs && !r.live ? tOf(r.endTs) + bm : lastT;
    const EXIT = { stop: "stop hit", target: "target hit", hard_flat: `closed at ${hhmm(P.hardFlat)}`, end_of_data: "day ended" };
    const outcome = r.live ? "active" : r.exitReason ? `${EXIT[r.exitReason] || r.exitReason} ${rr(r.R)}` : (SKIP_TEXT[r.skip] || r.skip || "");
    c.marks.push({ t: st, y: r.sweepExtreme, kind: long ? "sweep-up" : "sweep-down", label: `${tag}Sweep ${long ? "low" : "high"} (${long ? "long" : "short"} idea)`, note: outcome });
    if (r.structure != null) {
      c.lines.push({ y: r.structure, from: r.structTs ? tOf(r.structTs) : st, to: r.bosTs ? tOf(r.bosTs) + bm : end, kind: "structure", label: `${tag}Structure to break` });
    }
    if (r.bosTs) {
      const bt = tOf(r.bosTs);
      const bb = allBars.find((x) => x.ts === r.bosTs);
      c.marks.push({ t: bt, y: bb ? bb.c : r.structure, kind: "bos", label: `${tag}Break of structure` });
      if (r.sweepIdx != null && r.bosIdx != null && r.bosIdx < s.bars.length) {
        for (const g of s.listFvgs(r.sweepIdx, r.bosIdx, r.dir)) {
          const chosen = r.fvgTop != null && g.top === r.fvgTop && g.bottom === r.fvgBottom;
          const deciding = r.live && r.fvgTop == null;
          c.zones.push({ top: g.top, bottom: g.bottom, from: s.bars[g.mid].t, to: end, kind: chosen ? "fvg" : "fvg-cand",
            label: chosen ? `${tag}FVG (the one it uses)` : `${tag}FVG candidate${deciding ? " (still deciding)" : " (not picked)"}` });
        }
      }
      if (r.p0 != null && r.p1 != null && r.p0 !== r.p1) {
        for (const f of FIB_SHOW) {
          c.lines.push({ y: r.p0 - f * (r.p0 - r.p1), from: bt, to: end, kind: "fib", ratio: f,
            label: `${tag}Fib ${f}${f === 0 ? " (leg extreme)" : f === 1 ? " (sweep wick)" : ""}` });
        }
      }
    }
    if (r.entryTs) {
      const et0 = tOf(r.entryTs);
      c.marks.push({ t: et0, y: r.entry, kind: "entry", label: `${tag}Entry ${long ? "long" : "short"} ${r.qty} sh` });
      c.lines.push({ y: r.entry, from: et0, to: end, kind: "entry", label: `${tag}Entry` });
      c.lines.push({ y: r.stop, from: et0, to: end, kind: "stop", label: `${tag}Stop` });
      c.lines.push({ y: r.target, from: et0, to: end, kind: "target", label: `${tag}Target` });
      if (r.exitTs) c.marks.push({ t: tOf(r.exitTs), y: r.exitPx, kind: "exit", label: `${tag}Exit: ${outcome}` });
    }
  });
  return c;
}

// ════════════════════════════ ORB: 5-minute opening range breakout on QQQM (paper)
export const ORB = { symbol: "QQQM", atrFrac: 0.10, atrLen: 14, entryFrom: 9 * 60 + 35, entryTo: 9 * 60 + 40, exitMin: 15 * 60 + 55, riskPct: 0.5, maxLev: 4, targetR: 2.0 };
// take profit in R (risk multiples); override with the ORB_TARGET_R var, kept between 1 and 5
const orbTargetR = (env) => { const x = Number(env.ORB_TARGET_R); return Number.isFinite(x) && x >= 1 && x <= 5 ? x : ORB.targetR; };
const orbId = (day) => `ss-orb-${day}`;

export async function dailyATR(env, symbol, nowMs, n = ORB.atrLen) {
  const today = etParts(nowMs).day;
  const start = new Date(nowMs - 45 * 86400000).toISOString();
  const end = new Date(Date.parse(today + "T00:00:00Z")).toISOString();
  const r = await alpaca(env, DATA, `/v2/stocks/bars?symbols=${symbol}&timeframe=1Day&start=${start}&end=${end}&limit=100&feed=sip&adjustment=raw&sort=asc`);
  if (!r.ok) throw new Error(`daily bars ${r.status}: ${JSON.stringify(r.data).slice(0, 200)}`);
  const d = ((r.data.bars && r.data.bars[symbol]) || []).filter((x) => etParts(Date.parse(x.t)).day < today);
  const trs = [];
  for (let k = 0; k < d.length; k++) {
    const pc = k ? d[k - 1].c : null;
    trs.push(pc == null ? d[k].h - d[k].l : Math.max(d[k].h - d[k].l, Math.abs(d[k].h - pc), Math.abs(d[k].l - pc)));
  }
  if (trs.length < n) return null;
  return trs.slice(-n).reduce((a, b) => a + b, 0) / n;
}

export async function orbTick(env, nowMs = Date.now(), dryRun = false) {
  const now = etParts(nowMs);
  const S = env.ORB_SYMBOL || ORB.symbol;
  const log = { symbol: S, dryRun };
  if (dryRun) env = { ...env, NTFY_TOPIC: "" };
  if (now.dow === "Sat" || now.dow === "Sun") return { ...log, idle: "weekend", thinking: "Weekend. Next opening range Monday 09:30 ET." };
  if (!dryRun && (now.min < ORB.entryFrom || now.min > ORB.exitMin + 1)) return { ...log, idle: "outside 09:35-15:56 ET" };
  const keys = await getKeys(env);
  if (!keys) return { ...log, idle: "waiting for Alpaca keys", thinking: "Waiting for Alpaca keys." };
  env = { ...env, __keys: keys };
  const r0 = await alpaca(env, PAPER, `/v2/orders:by_client_order_id?client_order_id=${orbId(now.day)}&nested=true`);
  const existing = r0.ok ? r0.data : null;
  log.order = existing ? existing.status : null;
  const saved = env.STORE ? await env.STORE.get(`result:orb:${now.day}`, "json") : null;

  if (!existing) {
    if (now.min < ORB.entryFrom) { log.thinking = "Waiting for the first 5-minute candle (09:30-09:35 ET)."; return log; }
    const bars = await todaysBars(env, S, nowMs);
    const first = bars.find((b) => b.t === 9 * 60 + 30);
    if (!first) { log.thinking = "No 09:30 candle in the data yet."; return log; }
    if (first.c === first.o) {
      log.thinking = "First 5-minute candle closed flat. No trade today.";
      if (!dryRun && now.min === ORB.entryTo && !saved) await saveResult(env, now.day, { trade: false, symbol: S }, "orb");
      return log;
    }
    const dir = first.c > first.o ? 1 : -1;
    const atr = await dailyATR(env, S, nowMs);
    if (!atr) { log.thinking = "Not enough daily history for the ATR stop."; return log; }
    const acct = await alpaca(env, PAPER, "/v2/account");
    if (!acct.ok) throw new Error(`account ${acct.status}`);
    const equity = Number(acct.data.equity), bp = Number(acct.data.buying_power);
    const px = bars[bars.length - 1].c, riskSh = ORB.atrFrac * atr;
    const qty = Math.max(0, Math.min(Math.floor(equity * ORB.riskPct / 100 / riskSh), Math.floor(equity * ORB.maxLev / px), Math.floor(bp * 0.9 / px)));
    const stop = r2(px - dir * riskSh), tR = orbTargetR(env), target = r2(px + dir * tR * riskSh);
    const word = dir === 1 ? "long" : "short";
    log.plan = { dir: dir === 1 ? "LONG" : "SHORT", qty, px, stop, target, targetR: tR, atr: r2(atr) };
    if (now.min > ORB.entryTo) {
      log.thinking = `First candle was ${dir === 1 ? "green" : "red"} (${word}), but the entry window (09:35-09:40) passed without an order. No ORB trade today.`;
      return log;
    }
    log.thinking = `First candle ${dir === 1 ? "green" : "red"}: going ${word} ${qty} ${S} near ${px.toFixed(2)}, stop ${stop.toFixed(2)} (10% of ATR ${atr.toFixed(2)}), target ${target.toFixed(2)} (${tR}R). Else closes 15:55 ET.`;
    if (dryRun || qty < 1) return log;
    const order = {
      symbol: S, qty: String(qty), side: dir === 1 ? "buy" : "sell", type: "market", time_in_force: "day",
      order_class: "bracket", client_order_id: orbId(now.day), take_profit: { limit_price: target }, stop_loss: { stop_price: stop },
    };
    const r = await alpaca(env, PAPER, "/v2/orders", { method: "POST", body: JSON.stringify(order) });
    if (r.ok) {
      await push(env, `${S} ORB ${word.toUpperCase()} entered (paper)`,
        `Entry   ~${px.toFixed(2)} (market)\nTarget  ${target.toFixed(2)}  (${tR}R)\nStop    ${stop.toFixed(2)}  (10% ATR = ${riskSh.toFixed(2)}/sh)\n` +
        `Size    ${qty} sh | risk $${(riskSh * qty).toFixed(2)} (${ORB.riskPct}%)\nCloses  15:55 ET if neither hits`,
        "high", ["rocket", dir === 1 ? "chart_with_upwards_trend" : "chart_with_downwards_trend"]);
      await smsEntry(env, "orb", S, word.toUpperCase(), qty, px, stop, target);
      log.placed = order;
    } else {
      await push(env, `${S} ORB order FAILED`, `Alpaca said ${r.status}:\n${JSON.stringify(r.data).slice(0, 300)}`, "high", ["warning"]);
      log.orderError = r.data;
    }
    return log;
  }

  const stopLeg = (existing.legs || []).find((l) => l.type === "stop");
  const tpLeg = (existing.legs || []).find((l) => l.type === "limit");
  if (tpLeg && tpLeg.status === "filled" && !saved) {
    if (!dryRun) {
      const res = { ...tradeResult(existing, Number(tpLeg.filled_avg_price)), how: "target" };
      await saveResult(env, now.day, res, "orb");
      await push(env, `${S} ORB target hit | ${money(res.pnl)}`,
        `${res.dir} ${res.qty} sh\nIn  ${res.entry.toFixed(2)}  ->  Out ${res.exit.toFixed(2)}\nResult ${money(res.pnl)}${res.R != null ? ` (${rr(res.R)})` : ""}\nReason: take profit`,
        "default", ["dart", "white_check_mark"]);
    }
    log.thinking = "Target hit earlier today. Done until tomorrow.";
    return log;
  }
  if (stopLeg && stopLeg.status === "filled" && !saved) {
    if (!dryRun) {
      const res = { ...tradeResult(existing, Number(stopLeg.filled_avg_price)), how: "stop" };
      await saveResult(env, now.day, res, "orb");
      await push(env, `${S} ORB stopped | ${money(res.pnl)}`,
        `${res.dir} ${res.qty} sh\nIn  ${res.entry.toFixed(2)}  ->  Out ${res.exit.toFixed(2)}\nResult ${money(res.pnl)}${res.R != null ? ` (${rr(res.R)})` : ""}\nReason: stop loss`,
        "default", ["x"]);
    }
    log.thinking = "Stopped out earlier today. Done until tomorrow.";
    return log;
  }
  if (now.min >= ORB.exitMin && !dryRun && !saved) {
    const pos = await alpaca(env, PAPER, `/v2/positions/${S}`);
    if (pos.ok && Number(pos.data.qty) !== 0) {
      for (const leg of existing.legs || []) {
        if (["new", "accepted", "held", "pending_new", "partially_filled"].includes(leg.status)) {
          await alpaca(env, PAPER, `/v2/orders/${leg.id}`, { method: "DELETE" });
        }
      }
      const closed = await alpaca(env, PAPER, `/v2/positions/${S}`, { method: "DELETE" });
      if (closed.ok) {
        const res = { ...tradeResult(existing, Number(pos.data.current_price), Number(pos.data.unrealized_pl)), how: "close" };
        await saveResult(env, now.day, res, "orb");
        await push(env, `${S} ORB closed at 15:55 | ${money(res.pnl)}`,
          `${res.dir} ${res.qty} sh\nIn  ${res.entry.toFixed(2)}  ->  Out ~${res.exit.toFixed(2)}\nResult ${money(res.pnl)}${res.R != null ? ` (${rr(res.R)})` : ""}\nReason: end of day`,
          "default", ["alarm_clock", res.pnl >= 0 ? "white_check_mark" : "x"]);
      } else {
        await push(env, `${S} CLOSE FAILED`, `Close your ${S} position in Alpaca.\n${closed.status}: ${JSON.stringify(closed.data).slice(0, 200)}`, "urgent", ["warning"]);
      }
      log.timeExit = closed.ok;
    }
  }
  log.thinking = saved ? `Done today: ${saved.how || "no trade"} ${saved.pnl != null ? money(saved.pnl) : ""}`.trim()
    : `Holding ${existing.side === "buy" ? "long" : "short"} ${existing.filled_qty || existing.qty} ${S}${existing.filled_avg_price ? " from " + Number(existing.filled_avg_price).toFixed(2) : ""}, target ${tpLeg ? tpLeg.limit_price : "-"}, stop ${stopLeg ? stopLeg.stop_price : "-"}. Closes 15:55 ET if neither hits.`;
  return log;
}

// ════════════════════════════ GAP FILL on ONEQ (paper): fade opening gaps >= 0.2% back to yesterday's close
export const GAP = { symbol: "ONEQ", minGap: 0.002, stopFrac: 0.5, entryFrom: 9 * 60 + 31, entryTo: 9 * 60 + 36, exitMin: 15 * 60 + 55, riskPct: 0.5, maxLev: 4 };
const gapId = (day) => `ss-gap-${day}`;

async function prevClose(env, symbol, nowMs) {
  const today = etParts(nowMs).day;
  const start = new Date(nowMs - 10 * 86400000).toISOString();
  const end = new Date(Date.parse(today + "T00:00:00Z")).toISOString();
  const r = await alpaca(env, DATA, `/v2/stocks/bars?symbols=${symbol}&timeframe=1Day&start=${start}&end=${end}&limit=20&feed=sip&adjustment=raw&sort=asc`);
  if (!r.ok) throw new Error(`daily bars ${r.status}`);
  const d = ((r.data.bars && r.data.bars[symbol]) || []).filter((x) => etParts(Date.parse(x.t)).day < today);
  return d.length ? d[d.length - 1].c : null;
}

export async function gapTick(env, nowMs = Date.now(), dryRun = false) {
  const now = etParts(nowMs);
  const S = env.GAP_SYMBOL || GAP.symbol;
  const log = { symbol: S, dryRun };
  if (dryRun) env = { ...env, NTFY_TOPIC: "" };
  if (now.dow === "Sat" || now.dow === "Sun") return { ...log, idle: "weekend", thinking: "Weekend. Next gap check Monday 09:31 ET." };
  if (!dryRun && (now.min < GAP.entryFrom || now.min > GAP.exitMin + 1)) return { ...log, idle: "outside 09:31-15:56 ET" };
  const keys = await getKeys(env);
  if (!keys) return { ...log, idle: "waiting for Alpaca keys", thinking: "Waiting for Alpaca keys." };
  env = { ...env, __keys: keys };
  const r0 = await alpaca(env, PAPER, `/v2/orders:by_client_order_id?client_order_id=${gapId(now.day)}&nested=true`);
  const existing = r0.ok ? r0.data : null;
  log.order = existing ? existing.status : null;
  const saved = env.STORE ? await env.STORE.get(`result:gap:${now.day}`, "json") : null;

  if (!existing) {
    if (now.min < GAP.entryFrom) { log.thinking = "Waiting for the 09:30 open to measure the overnight gap."; return log; }
    const pc = await prevClose(env, S, nowMs);
    const bars = await todaysBars(env, S, nowMs);
    const first = bars.find((b) => b.t === 9 * 60 + 30);
    if (!pc || !first) { log.thinking = "No open price or previous close in the data yet."; return log; }
    const op = first.o, gap = op - pc, gp = gap / pc;
    log.gap = { prevClose: pc, open: op, pct: +(gp * 100).toFixed(2) };
    if (Math.abs(gp) < GAP.minGap) {
      log.thinking = `Gap ${(gp * 100).toFixed(2)}% is under 0.2%. No trade today.`;
      if (!dryRun && now.min === GAP.entryTo && !saved) await saveResult(env, now.day, { trade: false, symbol: S }, "gap");
      return log;
    }
    const dir = gap > 0 ? -1 : 1;
    const px = bars[bars.length - 1].c;
    const stop = r2(op - dir * Math.abs(gap) * GAP.stopFrac), target = r2(pc);
    const riskSh = Math.abs(px - stop);
    const acct = await alpaca(env, PAPER, "/v2/account");
    if (!acct.ok) throw new Error(`account ${acct.status}`);
    const equity = Number(acct.data.equity), bp = Number(acct.data.buying_power);
    const qty = riskSh > 0 ? Math.max(0, Math.min(Math.floor(equity * GAP.riskPct / 100 / riskSh), Math.floor(equity * GAP.maxLev / px), Math.floor(bp * 0.9 / px))) : 0;
    const word = dir === 1 ? "long" : "short";
    log.plan = { dir: dir === 1 ? "LONG" : "SHORT", qty, px, stop, target };
    const stillValid = dir === 1 ? px < target && px > stop : px > target && px < stop;
    if (now.min > GAP.entryTo || !stillValid) {
      log.thinking = `Gap ${(gp * 100).toFixed(2)}% (${word} fade) but ${!stillValid ? "price already reached the target or stop" : "the entry window passed"}. No trade today.`;
      return log;
    }
    log.thinking = `Gap ${gp > 0 ? "up" : "down"} ${(Math.abs(gp) * 100).toFixed(2)}%: fading it, ${word} ${qty} ${S} near ${px.toFixed(2)}, target yesterday's close ${target.toFixed(2)}, stop ${stop.toFixed(2)}.`;
    if (dryRun || qty < 1) return log;
    const order = {
      symbol: S, qty: String(qty), side: dir === 1 ? "buy" : "sell", type: "market", time_in_force: "day",
      order_class: "bracket", client_order_id: gapId(now.day), take_profit: { limit_price: target }, stop_loss: { stop_price: stop },
    };
    const r = await alpaca(env, PAPER, "/v2/orders", { method: "POST", body: JSON.stringify(order) });
    if (r.ok) {
      await push(env, `${S} GAP ${word.toUpperCase()} entered (paper)`,
        `Gap     ${(gp * 100).toFixed(2)}% from ${pc.toFixed(2)}\nEntry   ~${px.toFixed(2)} (market)\nTarget  ${target.toFixed(2)} (gap filled)\n` +
        `Stop    ${stop.toFixed(2)}\nSize    ${qty} sh | risk $${(riskSh * qty).toFixed(2)} (${GAP.riskPct}%)\nCloses  15:55 ET if still open`,
        "high", ["arrows_counterclockwise", dir === 1 ? "chart_with_upwards_trend" : "chart_with_downwards_trend"]);
      await smsEntry(env, "gap", S, word.toUpperCase(), qty, px, stop, target);
      log.placed = order;
    } else {
      await push(env, `${S} GAP order FAILED`, `Alpaca said ${r.status}:\n${JSON.stringify(r.data).slice(0, 300)}`, "high", ["warning"]);
      log.orderError = r.data;
    }
    return log;
  }

  const filledLeg = (existing.legs || []).find((l) => l.status === "filled");
  if (filledLeg && !saved) {
    const how = filledLeg.type === "limit" ? "target" : "stop";
    if (!dryRun) {
      const res = { ...tradeResult(existing, Number(filledLeg.filled_avg_price)), how };
      await saveResult(env, now.day, res, "gap");
      await push(env, `${S} GAP ${how === "target" ? "filled" : "stopped"} | ${money(res.pnl)}`,
        `${res.dir} ${res.qty} sh\nIn  ${res.entry.toFixed(2)}  ->  Out ${res.exit.toFixed(2)}\nResult ${money(res.pnl)}${res.R != null ? ` (${rr(res.R)})` : ""}\nReason: ${how === "target" ? "gap filled" : "stop loss"}`,
        "default", [how === "target" ? "dart" : "x"]);
    }
    log.thinking = how === "target" ? "Gap filled, target hit. Done until tomorrow." : "Stopped out. Done until tomorrow.";
    return log;
  }
  if (now.min >= GAP.exitMin && !dryRun && !saved) {
    const pos = await alpaca(env, PAPER, `/v2/positions/${S}`);
    if (pos.ok && Number(pos.data.qty) !== 0) {
      for (const leg of existing.legs || []) {
        if (["new", "accepted", "held", "pending_new", "partially_filled"].includes(leg.status)) await alpaca(env, PAPER, `/v2/orders/${leg.id}`, { method: "DELETE" });
      }
      const closed = await alpaca(env, PAPER, `/v2/positions/${S}`, { method: "DELETE" });
      if (closed.ok) {
        const res = { ...tradeResult(existing, Number(pos.data.current_price), Number(pos.data.unrealized_pl)), how: "close" };
        await saveResult(env, now.day, res, "gap");
        await push(env, `${S} GAP closed at 15:55 | ${money(res.pnl)}`,
          `${res.dir} ${res.qty} sh\nIn  ${res.entry.toFixed(2)}  ->  Out ~${res.exit.toFixed(2)}\nResult ${money(res.pnl)}${res.R != null ? ` (${rr(res.R)})` : ""}\nReason: end of day`,
          "default", ["alarm_clock", res.pnl >= 0 ? "white_check_mark" : "x"]);
      } else {
        await push(env, `${S} CLOSE FAILED`, `Close your ${S} position in Alpaca.`, "urgent", ["warning"]);
      }
    }
  }
  const tl = (existing.legs || []).find((l) => l.type === "limit"), sl = (existing.legs || []).find((l) => l.type === "stop");
  log.thinking = saved ? `Done today: ${saved.how || "no trade"} ${saved.pnl != null ? money(saved.pnl) : ""}`.trim()
    : `Holding ${existing.side === "buy" ? "long" : "short"} ${existing.filled_qty || existing.qty} ${S}, waiting for the gap to fill at ${tl ? tl.limit_price : "-"} (stop ${sl ? sl.stop_price : "-"}). Closes 15:55 ET.`;
  return log;
}

// ════════════════════════════ both bots, every minute
export async function tickAll(env, nowMs = Date.now(), dryRun = false) {
  const now = etParts(nowMs);
  const out = { now: `${now.day} ${hhmm(now.min)} ET` };
  const errors = [];
  try { out.v1 = await tick(env, nowMs, dryRun); } catch (e) { errors.push("v1: " + (e && e.message || e)); out.v1 = { error: String(e && e.message || e) }; }
  try { out.orb = await orbTick(env, nowMs, dryRun); } catch (e) { errors.push("orb: " + (e && e.message || e)); out.orb = { error: String(e && e.message || e) }; }
  try { out.gap = await gapTick(env, nowMs, dryRun); } catch (e) { errors.push("gap: " + (e && e.message || e)); out.gap = { error: String(e && e.message || e) }; }
  if (!dryRun && now.min === ORB.exitMin + 10 && now.dow !== "Sat" && now.dow !== "Sun") {
    try { await dailyRecap(env, now.day); } catch (e) { errors.push("daily: " + (e && e.message || e)); }
    if (now.dow === "Fri") await weeklyRecap(env, now.day);
  }
  if (errors.length && !dryRun) throw new Error(errors.join(" | "));
  return out;
}

// ════════════════════════════ per-bot trade info + manual close
export const BOTS = {
  v1: { name: "Sweep & Shift", symbol: (env) => env.SYMBOL || "QQQ", id: (d) => `ss-v1-${d}`, strategy: "v1" },
  orb: { name: "ORB", symbol: (env) => env.ORB_SYMBOL || ORB.symbol, id: (d) => `ss-orb-${d}`, strategy: "orb" },
  gap: { name: "Gap fill", symbol: (env) => env.GAP_SYMBOL || GAP.symbol, id: (d) => `ss-gap-${d}`, strategy: "gap" },
};
const OPEN_LEG = ["new", "accepted", "held", "pending_new", "partially_filled"];

async function botTrade(env, key, day) {
  const b = BOTS[key], S = b.symbol(env);
  const r = await alpaca(env, PAPER, `/v2/orders:by_client_order_id?client_order_id=${b.id(day)}&nested=true`);
  if (!r.ok) return null;
  const o = r.data;
  const pos = await alpaca(env, PAPER, `/v2/positions/${S}`);
  const tp = (o.legs || []).find((l) => l.type === "limit"), sl = (o.legs || []).find((l) => l.type === "stop");
  const qty = pos.ok ? Number(pos.data.qty) : 0;
  return {
    symbol: S, side: o.side === "buy" ? "LONG" : "SHORT", qty: Number(o.filled_qty || o.qty), status: o.status,
    entered: o.filled_at || o.submitted_at, entry: o.filled_avg_price ? Number(o.filled_avg_price) : null,
    tp: tp ? Number(tp.limit_price) : null, sl: sl ? Number(sl.stop_price) : null,
    open: qty !== 0, pl: pos.ok ? Number(pos.data.unrealized_pl) : null, price: pos.ok ? Number(pos.data.current_price) : null,
  };
}

export async function closeBotTrade(env, key, nowMs = Date.now()) {
  const b = BOTS[key];
  if (!b) return { ok: false, error: "unknown bot" };
  const keys = await getKeys(env);
  if (!keys) return { ok: false, error: "no Alpaca keys" };
  env = { ...env, __keys: keys };
  const day = etParts(nowMs).day, S = b.symbol(env);
  const r = await alpaca(env, PAPER, `/v2/orders:by_client_order_id?client_order_id=${b.id(day)}&nested=true`);
  if (!r.ok) return { ok: false, error: `${b.name} has no trade today` };
  const o = r.data;
  if (OPEN_LEG.includes(o.status)) await alpaca(env, PAPER, `/v2/orders/${o.id}`, { method: "DELETE" });   // entry not filled yet
  for (const leg of o.legs || []) if (OPEN_LEG.includes(leg.status)) await alpaca(env, PAPER, `/v2/orders/${leg.id}`, { method: "DELETE" });
  const pos = await alpaca(env, PAPER, `/v2/positions/${S}`);
  if (!pos.ok || Number(pos.data.qty) === 0) return { ok: true, note: "no open position; pending orders canceled" };
  const closed = await alpaca(env, PAPER, `/v2/positions/${S}`, { method: "DELETE" });
  if (!closed.ok) return { ok: false, error: `close failed ${closed.status}` };
  const res = { ...tradeResult(o, Number(pos.data.current_price), Number(pos.data.unrealized_pl)), how: "manual close" };
  await saveResult(env, day, res, b.strategy);
  await push(env, `${S} ${b.name} closed by you | ${money(res.pnl)}`,
    `${res.dir} ${res.qty} sh\nIn  ${res.entry.toFixed(2)}  ->  Out ~${res.exit.toFixed(2)}\nResult ${money(res.pnl)}${res.R != null ? ` (${rr(res.R)})` : ""}\nReason: closed from dashboard`,
    "default", ["hand"]);
  return { ok: true, pnl: res.pnl };
}

// ════════════════════════════ dashboard data
export async function dashboardState(env, nowMs = Date.now()) {
  const keys = await getKeys(env);
  if (!keys) return { setup: false };
  const e = { ...env, __keys: keys, NTFY_TOPIC: "" };
  const q = (path, base = PAPER) => alpaca(e, base, path).then((r) => (r.ok ? r.data : null)).catch(() => null);
  const [acct, clock, positions, open, closed, h1d, h1m] = await Promise.all([
    q("/v2/account"), q("/v2/clock"), q("/v2/positions"),
    q("/v2/orders?status=open&nested=true&limit=50"),
    q("/v2/orders?status=closed&nested=true&limit=100&direction=desc"),
    q("/v2/account/portfolio/history?period=1D&timeframe=5Min"),
    q("/v2/account/portfolio/history?period=1M&timeframe=1D"),
  ]);
  const bots = await tickAll(env, nowMs, true);
  const day = etParts(nowMs).day;
  for (const k of Object.keys(BOTS)) {
    if (bots[k]) bots[k].trade = await botTrade(e, k, day).catch(() => null);
  }
  const botOf = (o) => (String(o.client_order_id || "").startsWith("ss-v1-") ? "Sweep & Shift" : String(o.client_order_id || "").startsWith("ss-orb-") ? "ORB" : String(o.client_order_id || "").startsWith("ss-gap-") ? "Gap fill" : "manual");
  const slimOrder = (o) => ({
    bot: botOf(o), symbol: o.symbol, side: o.side, qty: o.qty, filled_qty: o.filled_qty, type: o.type, status: o.status,
    limit: o.limit_price, stop: o.stop_price, avg: o.filled_avg_price, submitted: o.submitted_at, filled: o.filled_at,
    legs: (o.legs || []).map((l) => ({ type: l.type, status: l.status, limit: l.limit_price, stop: l.stop_price, avg: l.filled_avg_price })),
  });
  const hist = (h) => (h && h.timestamp ? h.timestamp.map((t, i) => [t * 1000, h.equity[i]]).filter((x) => x[1] != null) : []);
  return {
    setup: true,
    now: nowMs,
    account: acct && {
      equity: +acct.equity, last_equity: +acct.last_equity, cash: +acct.cash, buying_power: +acct.buying_power,
      status: acct.status, paper: true,
    },
    clock: clock && { is_open: clock.is_open, next_open: clock.next_open, next_close: clock.next_close },
    positions: (positions || []).map((x) => ({
      symbol: x.symbol, side: x.side, qty: +x.qty, avg: +x.avg_entry_price, price: +x.current_price,
      value: +x.market_value, pl: +x.unrealized_pl, pl_pct: +x.unrealized_plpc, day_pl: +x.unrealized_intraday_pl,
    })),
    open: (open || []).map(slimOrder),
    fills: (closed || []).filter((o) => +o.filled_qty > 0).slice(0, 40).map(slimOrder),
    history: { day: hist(h1d), month: hist(h1m) },
    bots,
    log: env.STORE ? ((await env.STORE.get("log", "json")) || []).slice(-60).reverse() : [],
  };
}

// ════════════════════════════ Worker entry points
export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil((async () => {
      try {
        await tickAll(env, event.scheduledTime || Date.now());
      } catch (e) {
        const m = etParts(Date.now()).min;
        if (m % 30 === 0) await push(env, "Bot error", String(e && e.message || e).slice(0, 300) + "\n(repeats every 30 min while it lasts)", "high", ["warning"]);
        console.log("tick error", e && e.stack || e);
      }
    })());
  },
  async fetch(req, env) {
    const url = new URL(req.url);
    if (!env.STATUS_TOKEN || url.searchParams.get("token") !== env.STATUS_TOKEN) {
      return new Response("Sweep & Shift bot: ok\n", { headers: { "content-type": "text/plain" } });
    }
    if (url.pathname === "/setup") return setupPage(req, env, url);
    if (url.pathname === "/") {
      return new Response(DASHBOARD_HTML, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
    }
    if (url.pathname === "/api/close") {
      if (req.method !== "POST") return new Response("use POST", { status: 405 });
      const out = await closeBotTrade(env, url.searchParams.get("bot"), Date.now());
      return new Response(JSON.stringify(out), { status: out.ok ? 200 : 400, headers: { "content-type": "application/json" } });
    }
    if (url.pathname === "/api/state") {
      try {
        return new Response(JSON.stringify(await dashboardState(env, Date.now())), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
      } catch (e) {
        return new Response(JSON.stringify({ error: String(e && e.message || e) }), { status: 500, headers: { "content-type": "application/json" } });
      }
    }
    if (url.pathname === "/test") {
      await push(env, "Test push", "Phone alerts work.\nTap to open your Alpaca paper dashboard.", "default", ["white_check_mark"]);
      return new Response("test push sent\n");
    }
    try {
      const out = await tickAll(env, Date.now(), true);
      return new Response(JSON.stringify(out, null, 2), { headers: { "content-type": "application/json" } });
    } catch (e) {
      return new Response("error: " + (e && e.message || e), { status: 500 });
    }
  },
};

// ════════════════════════════ setup page (paste Alpaca PAPER keys once)
const esc = (x) => String(x).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
function page(title, inner) {
  return new Response(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>
body{font:16px/1.5 system-ui,sans-serif;max-width:520px;margin:0 auto;padding:24px 16px;background:#0f1115;color:#e8e8ea}
h1{font-size:22px}label{display:block;margin:14px 0 4px}input{width:100%;box-sizing:border-box;padding:12px;border-radius:8px;border:1px solid #333;background:#1a1d24;color:#fff;font-size:16px}
button{margin-top:18px;width:100%;padding:14px;border:0;border-radius:8px;background:#3b82f6;color:#fff;font-size:17px;font-weight:600}
.ok{color:#4ade80}.err{color:#f87171}.small{color:#9ca3af;font-size:14px}a{color:#93c5fd}</style></head><body>${inner}</body></html>`,
    { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}
export async function setupPage(req, env, url) {
  const tok = esc(url.searchParams.get("token"));
  if (req.method === "POST") {
    const f = await req.formData();
    const k = { id: String(f.get("key_id") || "").trim(), secret: String(f.get("secret") || "").trim() };
    if (!k.id || !k.secret) return page("Setup", `<h1>Missing a key</h1><p class="err">Fill in both fields.</p><p><a href="/setup?token=${tok}">Back</a></p>`);
    const r = await alpaca(env, PAPER, "/v2/account", {}, k);
    if (!r.ok) {
      return page("Setup", `<h1 class="err">Keys rejected</h1><p>Alpaca's <b>paper</b> API said ${r.status}. Use keys from the <b>Paper Trading</b> dashboard (live keys won't work here).</p><p><a href="/setup?token=${tok}">Try again</a></p>`);
    }
    if (!env.STORE) return page("Setup", `<h1 class="err">Storage missing</h1><p>The STORE KV binding is not configured.</p>`);
    await env.STORE.put("alpaca", JSON.stringify(k));
    await push(env, "Trading bot connected",
      `Alpaca paper account linked\nEquity  $${Number(r.data.equity).toLocaleString("en-US", { maximumFractionDigits: 0 })}\nTrades  ${env.SYMBOL || "QQQ"}, weekdays 09:30-12:00 ET`,
      "default", ["white_check_mark"]);
    return page("Connected", `<h1 class="ok">✅ Connected</h1><p>Paper account equity: <b>$${esc(Number(r.data.equity).toFixed(2))}</b></p>
<p>The bot now runs every minute on its own. You'll get phone pushes at 09:25 ET (levels), on any entry, and at 12:00 ET.</p>
<p class="small">Status: <a href="/?token=${tok}">open status</a> · Test push: <a href="/test?token=${tok}">send test</a></p>`);
  }
  const have = await getKeys(env);
  return page("Bot setup", `<h1>Sweep &amp; Shift bot setup</h1>
<p>${have ? '<span class="ok">Keys already saved.</span> Paste new ones to replace them.' : "Paste your Alpaca <b>Paper Trading</b> API keys. They are checked and stored in your own Cloudflare account."}</p>
<form method="post" action="/setup?token=${tok}">
<label>API Key ID</label><input name="key_id" autocomplete="off" autocapitalize="off" spellcheck="false" required>
<label>Secret Key</label><input name="secret" type="password" autocomplete="off" required>
<button type="submit">Save &amp; connect</button></form>
<p class="small">Where: alpaca.markets → Paper Trading dashboard → API Keys → Generate New Keys.</p>`);
}
