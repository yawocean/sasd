// node --test cloud/   — engine + broker logic against a fake Alpaca / ntfy (no network).
import test from "node:test";
import assert from "node:assert/strict";
import { Session, SPEC, V1, tick, tickAll, orbTick, dashboardState, explainV1, v1Chart, sms, dailyRecap } from "./worker.js";

// Same scripted day as tests/test_strategy.py: PSL 100 swept at 09:50, BOS 10:00, FVG [103,104],
// leg high 114, touch 10:20, push-out close 105 at 10:25 -> long.
const SCRIPT = {
  "09:25": [105, 106, 104, 105], "09:30": [105, 106, 103, 104], "09:35": [104, 107, 103, 106],
  "09:40": [106, 106, 102, 103], "09:45": [103, 104, 101, 102], "09:50": [102, 102.5, 99, 101],
  "09:55": [101, 103, 100.5, 102.5], "10:00": [102.5, 108.5, 102.5, 108], "10:05": [108, 109, 104, 108.5],
  "10:10": [108.5, 114, 107, 113], "10:15": [113, 113.5, 108, 108.5], "10:20": [108.5, 109, 103.5, 104],
  "10:25": [104, 105.5, 103.8, 105], "10:30": [105, 110, 104.5, 109], "10:35": [109, 110, 108, 109],
};
const DAY = "2025-03-04";                                   // EST: UTC-5
const utc = (hhmm) => Date.parse(`${DAY}T${hhmm}:00-05:00`);
function scriptedBars(until = "12:00") {
  const out = [];
  for (let m = 8 * 60; m < 12 * 60; m += 5) {
    const hh = String(Math.floor(m / 60)).padStart(2, "0"), mm = String(m % 60).padStart(2, "0");
    const key = `${hh}:${mm}`;
    if (key >= until) break;
    let v = SCRIPT[key] || (m < 9 * 60 + 25 ? [105, 106, 104, 105] : [109, 110, 108, 109]);
    if (key === "08:30") v = [105, 130, 104, 105];
    if (key === "08:45") v = [105, 106, 100, 105];
    out.push({ ts: utc(key), t: m, day: DAY, o: v[0], h: v[1], l: v[2], c: v[3] });
  }
  return out;
}

test("engine: spec target = opposite level, v1 target = 2R", () => {
  for (const [P, target] of [[SPEC, 130], [V1, 105 + 2 * 8]]) {
    const s = new Session(P, 50000);
    for (const b of scriptedBars()) s.onBar(b);
    s.finish();
    assert.equal(s.trade.dir, 1);
    assert.equal(s.trade.planned, 105);
    assert.equal(s.trade.stop, 97);
    assert.equal(s.trade.target, target);
  }
});

// ORB test day: QQQM first candle 09:30 green (100 -> 101), then drifts; daily bars give ATR = 10.
function orbBars(day = DAY) {
  const out = [];
  for (let m = 9 * 60 + 30; m < 16 * 60; m += 5) {
    const hh = String(Math.floor(m / 60)).padStart(2, "0"), mm = String(m % 60).padStart(2, "0");
    const o = m === 570 ? 100 : 101;
    out.push({ t: new Date(Date.parse(`${day}T${hh}:${mm}:00-05:00`)).toISOString(), o, h: o + 0.5, l: o - 0.5, c: m === 570 ? 101 : 101 });
  }
  return out;
}
function dailyBars() {
  const out = [];
  for (let k = 20; k >= 1; k--) {
    const d = new Date(Date.parse(`${DAY}T16:00:00Z`) - k * 86400000).toISOString();
    out.push({ t: d, o: 100, h: 105, l: 95, c: 100 });
  }
  return out;
}

function fakeAlpaca({ order = null, position = null, orbOrder = null, orbPosition = null, flat = false } = {}) {
  const calls = [], pushes = [], texts = [];
  const state = { order, position, orbOrder, orbPosition };
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url), method = init.method || "GET";
    calls.push({ method, path: u.pathname + u.search, body: init.body });
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status });
    if (u.hostname === "api.bland.ai") { texts.push({ path: u.pathname, auth: init.headers.authorization, ...JSON.parse(init.body) }); return json({ data: { status: "processing" }, errors: null }); }
    if (u.hostname === "ntfy.sh") { pushes.push(JSON.parse(init.body)); return new Response("{}"); }
    if (u.pathname === "/v2/account") return json({ equity: "100000", last_equity: "99500", cash: "100000", buying_power: "400000", status: "ACTIVE" });
    if (u.pathname === "/v2/clock") return json({ is_open: true, next_open: "2025-03-05T14:30:00Z", next_close: "2025-03-04T21:00:00Z" });
    if (u.pathname === "/v2/positions" && method === "GET") return json(state.position ? [{ symbol: "QQQ", side: "long", ...state.position }] : []);
    if (u.pathname === "/v2/account/portfolio/history") return json({ timestamp: [1, 2, 3], equity: [99500, 99800, 100000] });
    if (u.pathname === "/v2/orders" && method === "GET") return json([]);
    if (u.pathname === "/v2/stocks/bars") {
      const sym = u.searchParams.get("symbols");
      if (u.searchParams.get("timeframe") === "1Day") return json({ bars: { [sym]: dailyBars() } });
      if (sym === "QQQM") return json({ bars: { QQQM: flat ? orbBars().map((b, i) => (i === 0 ? { ...b, c: b.o } : b)) : orbBars() } });
      return json({ bars: { QQQ: scriptedBars().map((b) => ({ t: new Date(b.ts).toISOString(), o: b.o, h: b.h, l: b.l, c: b.c })) } });
    }
    if (u.pathname === "/v2/orders:by_client_order_id") {
      const o = u.searchParams.get("client_order_id").startsWith("ss-orb-") ? state.orbOrder : state.order;
      return o ? json(o) : json({ message: "not found" }, 404);
    }
    if (u.pathname === "/v2/orders" && method === "POST") {
      const o = JSON.parse(init.body);
      if (o.client_order_id.startsWith("ss-orb-")) {
        state.orbOrder = { ...o, status: "accepted", legs: [{ id: "osl", type: "stop", status: "held", stop_price: String(o.stop_loss.stop_price) }] };
        return json(state.orbOrder);
      }
      state.order = { ...o, status: "accepted", legs: [{ id: "tp1", type: "limit", status: "new" }, { id: "sl1", type: "stop", status: "held" }] };
      return json(state.order);
    }
    if (u.pathname === "/v2/positions/QQQM" && method === "GET") return state.orbPosition ? json(state.orbPosition) : json({ message: "no position" }, 404);
    if (u.pathname === "/v2/positions/QQQM" && method === "DELETE") { state.orbPosition = null; return json({ id: "close" }); }
    if (u.pathname.startsWith("/v2/orders/") && method === "DELETE") return new Response(null, { status: 204 });
    if (u.pathname === "/v2/positions/QQQ" && method === "GET") return state.position ? json(state.position) : json({ message: "no position" }, 404);
    if (u.pathname === "/v2/positions/QQQ" && method === "DELETE") { state.position = null; return json({ id: "close" }); }
    return json({ message: "unexpected " + u.pathname }, 500);
  };
  return { calls, pushes, texts, state };
}
const ENV = { ALPACA_KEY_ID: "k", ALPACA_SECRET_KEY: "s", NTFY_TOPIC: "topic-x", SYMBOL: "QQQ", RISK_PCT: "0.5" };

test("entry places exactly one paper bracket order and pushes once", async () => {
  const f = fakeAlpaca();
  const log = await tick(ENV, utc("10:31"));                // 10:25 bar closed at 10:30
  const posts = f.calls.filter((c) => c.method === "POST" && c.path === "/v2/orders");
  assert.equal(posts.length, 1);
  const o = JSON.parse(posts[0].body);
  assert.equal(o.order_class, "bracket");
  assert.equal(o.client_order_id, "ss-v1-2025-03-04");
  assert.equal(o.side, "buy");
  assert.equal(o.stop_loss.stop_price, 98.95);             // 99 - 0.05 buffer
  assert.equal(o.take_profit.limit_price, 117.1);          // 105 + 2 * 6.05
  assert.equal(o.qty, String(Math.floor(100000 * 0.005 / 6.05)));
  const entry = f.pushes.find((p) => p.title === "QQQ LONG entered (paper)");
  assert.ok(entry, "entry push");
  assert.equal(entry.topic, "topic-x");
  assert.equal(entry.priority, 4);
  assert.deepEqual(entry.tags, ["rotating_light", "chart_with_upwards_trend"]);
  assert.match(entry.message, /^Entry   ~105\.00 \(market\)\nStop    98\.95/);
  assert.match(entry.message, /Size    82 sh \| risk \$496\.10 \(0\.5%\)/);
  assert.equal(entry.click, "https://app.alpaca.markets/paper/dashboard/overview");
  assert.ok(log.placed);

  // next minute: order exists -> nothing new
  const before = f.calls.length;
  await tick(ENV, utc("10:32"));
  assert.equal(f.calls.slice(before).filter((c) => c.method === "POST" && c.path === "/v2/orders").length, 0);
});

test("stale signal is not placed", async () => {
  const f = fakeAlpaca();
  const log = await tick(ENV, utc("10:45"));
  assert.equal(f.calls.filter((c) => c.method === "POST" && c.path === "/v2/orders").length, 0);
  assert.match(log.missed, /min old/);
});

const FILLED = { status: "filled", side: "buy", qty: "82", filled_qty: "82", filled_avg_price: "105.00",
  legs: [{ id: "tp1", type: "limit", status: "new", limit_price: "117.10" }, { id: "sl1", type: "stop", status: "held", stop_price: "98.95" }] };

test("time exit cancels open legs, closes the position and reports $ and R", async () => {
  const kv = fakeKV();
  const f = fakeAlpaca({ order: FILLED, position: { qty: "82", unrealized_pl: "123.00", current_price: "106.50" } });
  await tick({ ...ENV, STORE: kv }, utc("12:00"));
  const dels = f.calls.filter((c) => c.method === "DELETE").map((c) => c.path);
  assert.deepEqual(dels, ["/v2/orders/tp1", "/v2/orders/sl1", "/v2/positions/QQQ"]);
  const p = f.pushes.find((x) => x.title.startsWith("QQQ closed at 12:00"));
  assert.equal(p.title, "QQQ closed at 12:00 | +$123.00");
  assert.match(p.message, /LONG 82 sh\nIn  105\.00  ->  Out ~106\.50\nResult \+\$123\.00 \(\+0\.25R\)\nReason: time exit/);
  const saved = JSON.parse(kv.m.get("result:2025-03-04"));
  assert.equal(saved.how, "time exit");
  assert.equal(saved.dir, "LONG");
});

test("target hit is reported at 12:00 with $ and R", async () => {
  const kv = fakeKV();
  const order = { ...FILLED, legs: [{ ...FILLED.legs[0], status: "filled", filled_avg_price: "117.10" }, { ...FILLED.legs[1], status: "canceled" }] };
  const f = fakeAlpaca({ order });
  await tick({ ...ENV, STORE: kv }, utc("12:00"));
  const p = f.pushes.find((x) => x.title.startsWith("QQQ target hit"));
  assert.equal(p.title, "QQQ target hit | +$992.20");
  assert.match(p.message, /Result \+\$992\.20 \(\+2\.00R\)/);
  assert.deepEqual(p.tags, ["dart"]);
});

test("dry run (status page) never trades or pushes", async () => {
  const f = fakeAlpaca({ position: { qty: "10", unrealized_pl: "0" } });
  await tick(ENV, utc("10:31"), true);
  await tick(ENV, utc("12:00"), true);
  assert.equal(f.calls.filter((c) => c.method !== "GET").length, 0);
  assert.equal(f.pushes.length, 0);
});

test("weekends and FOMC days do nothing", async () => {
  const f = fakeAlpaca();
  const sat = await tick(ENV, Date.parse("2025-03-08T10:31:00-05:00"));
  assert.equal(sat.idle, "weekend");
  const fomc = await tick(ENV, Date.parse("2026-03-18T10:31:00-04:00"));
  assert.equal(fomc.idle, "FOMC day");
  assert.equal(f.calls.filter((c) => c.path.startsWith("/v2/orders")).length, 0);
});

import worker from "./worker.js";

function fakeKV() {
  const m = new Map();
  return { m, get: async (k, type) => (m.has(k) ? (type === "json" ? JSON.parse(m.get(k)) : m.get(k)) : null),
           put: async (k, v) => { m.set(k, v); } };
}

test("no keys yet: bot waits quietly", async () => {
  const f = fakeAlpaca();
  const log = await tick({ NTFY_TOPIC: "t", STORE: fakeKV() }, utc("10:31"));
  assert.match(log.idle, /waiting for Alpaca keys/);
  assert.equal(f.calls.filter((c) => c.path.startsWith("/v2/")).length, 0);
});

test("setup page: wrong token shows nothing", async () => {
  const r = await worker.fetch(new Request("https://bot.example/setup?token=nope"), { STATUS_TOKEN: "tok" });
  assert.equal(await r.text(), "Sweep & Shift bot: ok\n");
});

test("setup page saves verified paper keys and they get used", async () => {
  const f = fakeAlpaca();
  const kv = fakeKV();
  const env = { STATUS_TOKEN: "tok", NTFY_TOPIC: "t", STORE: kv };
  const form = new FormData(); form.set("key_id", "PKTEST"); form.set("secret", "sec");
  const r = await worker.fetch(new Request("https://bot.example/setup?token=tok", { method: "POST", body: form }), env);
  assert.match(await r.text(), /Connected/);
  assert.deepEqual(JSON.parse(kv.m.get("alpaca")), { id: "PKTEST", secret: "sec" });
  const log = await tick(env, utc("10:31"));
  assert.ok(log.placed, "order placed with stored keys");
});

test("setup page rejects keys the paper API refuses", async () => {
  fakeAlpaca();
  globalThis.fetch = async () => new Response(JSON.stringify({ message: "forbidden" }), { status: 403 });
  const kv = fakeKV();
  const form = new FormData(); form.set("key_id", "AKLIVE"); form.set("secret", "x");
  const r = await worker.fetch(new Request("https://bot.example/setup?token=tok", { method: "POST", body: form }),
    { STATUS_TOKEN: "tok", STORE: kv });
  assert.match(await r.text(), /Keys rejected/);
  assert.equal(kv.m.size, 0);
});


test("no-setup day and Friday weekly recap", async () => {
  const kv = fakeKV();
  kv.m.set("result:2025-03-03", JSON.stringify({ trade: true, dir: "LONG", pnl: 99.2, R: 2.0, how: "target" }));
  kv.m.set("result:2025-03-05", JSON.stringify({ skip: "FOMC" }));
  kv.m.set("result:2025-03-06", JSON.stringify({ trade: true, dir: "SHORT", pnl: -49.6, R: -1.0, how: "stop" }));
  kv.m.set("result:2025-03-07", JSON.stringify({ trade: false }));
  kv.m.set("result:orb:2025-03-04", JSON.stringify({ trade: true, dir: "SHORT", pnl: 30, R: 0.6, how: "close" }));
  const { pushes } = fakeAlpaca();
  await tickAll({ ...ENV, STORE: kv }, Date.parse("2025-03-07T16:05:00-05:00"));    // Friday 16:05 ET
  const recap = pushes.find((p) => p.title === "Week recap");
  assert.ok(recap, "recap sent");
  assert.equal(recap.message,
    "SWEEP & SHIFT (QQQ)\nTrades 2 | Wins 1 | Losses 1\nP/L +$49.60 (+1.00R)\n" +
    "Mon  LONG +$99.20 (+2.00R) target\nTue  -\nWed  FOMC\nThu  SHORT -$49.60 (-1.00R) stop\nFri  no setup\n\n" +
    "ORB (QQQM)\nTrades 1 | Wins 1 | Losses 0\nP/L +$30.00 (+0.60R)\n" +
    "Mon  -\nTue  SHORT +$30.00 (+0.60R) close\nWed  -\nThu  -\nFri  -\n\n" +
    "GAP FILL (ONEQ)\nNo trades this week\nMon  -\nTue  -\nWed  -\nThu  -\nFri  -");
});


// ── ORB (QQQM) and dashboard
test("ORB: green first candle places one long OTO order with an ATR stop", async () => {
  const f = fakeAlpaca();
  const log = await orbTick(ENV, utc("09:36"));
  const posts = f.calls.filter((c) => c.method === "POST" && c.path === "/v2/orders");
  assert.equal(posts.length, 1);
  const o = JSON.parse(posts[0].body);
  assert.equal(o.symbol, "QQQM"); assert.equal(o.side, "buy"); assert.equal(o.order_class, "bracket");
  assert.equal(o.take_profit.limit_price, 103);                    // 101 + 2R (R = 1)
  assert.equal(o.client_order_id, "ss-orb-2025-03-04");
  assert.equal(o.stop_loss.stop_price, 100);                       // last close 101 - 10% of ATR 10
  assert.equal(o.qty, String(Math.min(Math.floor(500 / 1), Math.floor(400000 / 101), Math.floor(400000 * 0.9 / 101))));
  assert.ok(f.pushes.some((p) => p.title === "QQQM ORB LONG entered (paper)"));
  assert.match(log.thinking, /going long/);
  await orbTick(ENV, utc("09:37"));                                // order exists -> nothing new
  assert.equal(f.calls.filter((c) => c.method === "POST" && c.path === "/v2/orders").length, 1);
});

test("ORB: flat first candle means no trade", async () => {
  const f = fakeAlpaca({ flat: true });
  const log = await orbTick(ENV, utc("09:36"));
  assert.equal(f.calls.filter((c) => c.method === "POST").length, 0);
  assert.match(log.thinking, /closed flat/);
});

test("ORB: closes at 15:55 and reports, stop fill reported once", async () => {
  const kv = fakeKV();
  const order = { symbol: "QQQM", side: "buy", qty: "100", filled_qty: "100", filled_avg_price: "101", status: "filled",
    legs: [{ id: "osl", type: "stop", status: "held", stop_price: "100" }] };
  const f = fakeAlpaca({ orbOrder: order, orbPosition: { qty: "100", unrealized_pl: "150", current_price: "102.5" } });
  await orbTick({ ...ENV, STORE: kv }, utc("15:55"));
  assert.deepEqual(f.calls.filter((c) => c.method === "DELETE").map((c) => c.path), ["/v2/orders/osl", "/v2/positions/QQQM"]);
  assert.ok(f.pushes.some((p) => p.title === "QQQM ORB closed at 15:55 | +$150.00"));
  assert.equal(JSON.parse(kv.m.get("result:orb:2025-03-04")).R, 1.5);
  assert.equal(JSON.parse(kv.m.get("log"))[0].strategy, "orb");

  const kv2 = fakeKV();
  const stopped = { ...order, legs: [{ id: "osl", type: "stop", status: "filled", stop_price: "100", filled_avg_price: "100" }] };
  const g = fakeAlpaca({ orbOrder: stopped });
  await orbTick({ ...ENV, STORE: kv2 }, utc("10:30"));
  await orbTick({ ...ENV, STORE: kv2 }, utc("10:31"));
  assert.equal(g.pushes.filter((p) => p.title.startsWith("QQQM ORB stopped")).length, 1);
});

test("dashboard state: account, bots thinking, read-only", async () => {
  const f = fakeAlpaca({ position: { qty: "10", avg_entry_price: "100", current_price: "101", market_value: "1010", unrealized_pl: "10", unrealized_plpc: "0.01", unrealized_intraday_pl: "10" } });
  const st = await dashboardState({ ...ENV, STORE: fakeKV() }, utc("10:31"));
  assert.equal(st.setup, true);
  assert.equal(st.account.equity, 100000);
  assert.equal(st.positions[0].symbol, "QQQ");
  assert.equal(st.history.month.length, 3);
  assert.ok(st.bots.v1.thinking && st.bots.orb.thinking);
  assert.equal(f.calls.filter((c) => c.method !== "GET").length, 0, "dashboard never trades");
  assert.equal(f.pushes.length, 0, "dashboard never pushes");
});

test("dashboard page is served only with the token", async () => {
  const ok = await worker.fetch(new Request("https://bot.example/?token=tok"), { STATUS_TOKEN: "tok" });
  assert.match(await ok.text(), /<title>Trading HQ<\/title>/);
  const no = await worker.fetch(new Request("https://bot.example/"), { STATUS_TOKEN: "tok" });
  assert.equal(await no.text(), "Sweep & Shift bot: ok\n");
});

test("thinking text follows the engine state", () => {
  const v1 = new Session(V1, 50000);                 // v1 waits up to BOS+4 bars, so the gap is only just marked
  for (const b of scriptedBars("10:21")) v1.onBar(b);
  assert.match(explainV1(v1, V1, { min: 10 * 60 + 21 }), /^Gap marked at 103\.00-104\.00/);
  const spec = new Session(SPEC, 50000);             // spec marked it at 10:10 and price is now inside
  for (const b of scriptedBars("10:21")) spec.onBar(b);
  assert.match(explainV1(spec, SPEC, { min: 10 * 60 + 21 }), /^Price is inside the gap/);
});

// ── Gap fill (ONEQ)
import { gapTick } from "./worker.js";
function gapFake(openPx, prev = 100) {
  const f = fakeAlpaca();
  const base = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    if (u.pathname === "/v2/stocks/bars" && u.searchParams.get("symbols") === "ONEQ") {
      f.calls.push({ method: "GET", path: u.pathname + u.search });
      if (u.searchParams.get("timeframe") === "1Day") return new Response(JSON.stringify({ bars: { ONEQ: [{ t: "2025-03-03T05:00:00Z", o: 99, h: 101, l: 98, c: prev }] } }));
      const t0 = Date.parse(`${DAY}T09:30:00-05:00`);
      return new Response(JSON.stringify({ bars: { ONEQ: [{ t: new Date(t0).toISOString(), o: openPx, h: openPx + 0.1, l: openPx - 0.1, c: openPx }] } }));
    }
    return base(url, init);
  };
  return f;
}
test("GAP: gap up 1% fades short with target = previous close", async () => {
  const f = gapFake(101);
  await gapTick(ENV, utc("09:36"));
  const posts = f.calls.filter((c) => c.method === "POST" && c.path === "/v2/orders");
  assert.equal(posts.length, 1);
  const o = JSON.parse(posts[0].body);
  assert.equal(o.symbol, "ONEQ"); assert.equal(o.side, "sell"); assert.equal(o.client_order_id, "ss-gap-2025-03-04");
  assert.equal(o.take_profit.limit_price, 100); assert.equal(o.stop_loss.stop_price, 101.5);
  assert.ok(f.pushes.some((p) => p.title === "ONEQ GAP SHORT entered (paper)"));
});
test("GAP: small gap means no trade", async () => {
  const f = gapFake(100.1);
  const log = await gapTick(ENV, utc("09:36"));
  assert.equal(f.calls.filter((c) => c.method === "POST").length, 0);
  assert.match(log.thinking, /under 0\.2%/);
});

// ── manual close from the dashboard
import { closeBotTrade } from "./worker.js";
test("close button: cancels the bot's legs, closes its position, logs and pushes", async () => {
  const kv = fakeKV();
  const order = { id: "p1", symbol: "QQQM", side: "buy", qty: "100", filled_qty: "100", filled_avg_price: "101", status: "filled",
    legs: [{ id: "osl", type: "stop", status: "held", stop_price: "100" }] };
  const f = fakeAlpaca({ orbOrder: order, orbPosition: { qty: "100", unrealized_pl: "50", current_price: "101.5" } });
  const out = await closeBotTrade({ ...ENV, STORE: kv }, "orb", utc("11:00"));
  assert.equal(out.ok, true); assert.equal(out.pnl, 50);
  assert.deepEqual(f.calls.filter((c) => c.method === "DELETE").map((c) => c.path), ["/v2/orders/osl", "/v2/positions/QQQM"]);
  assert.equal(JSON.parse(kv.m.get("result:orb:2025-03-04")).how, "manual close");
  assert.ok(f.pushes.some((p) => p.title.startsWith("QQQM ORB closed by you")));
});
test("close API needs the token and POST", async () => {
  const get = await worker.fetch(new Request("https://bot.example/api/close?token=tok&bot=orb"), { STATUS_TOKEN: "tok" });
  assert.equal(get.status, 405);
  const no = await worker.fetch(new Request("https://bot.example/api/close?bot=orb", { method: "POST" }), { STATUS_TOKEN: "tok" });
  assert.equal(await no.text(), "Sweep & Shift bot: ok\n");
});
test("dashboard shows each bot's trade with TP and SL", async () => {
  const order = { id: "p1", symbol: "QQQ", side: "buy", qty: "10", filled_qty: "10", filled_avg_price: "105", status: "filled",
    filled_at: "2025-03-04T15:30:05Z", legs: [{ id: "tp1", type: "limit", status: "new", limit_price: "117.1" }, { id: "sl1", type: "stop", status: "held", stop_price: "98.95" }] };
  fakeAlpaca({ order, position: { qty: "10", unrealized_pl: "12", current_price: "106.2" } });
  const st = await dashboardState({ ...ENV, STORE: fakeKV() }, utc("10:40"));
  const tr = st.bots.v1.trade;
  assert.equal(tr.entry, 105); assert.equal(tr.tp, 117.1); assert.equal(tr.sl, 98.95); assert.equal(tr.open, true);
  assert.equal(tr.entered, "2025-03-04T15:30:05Z");
});

test("v1Chart: candles plus the levels, structure, FVG, fib and trade the engine used", () => {
  const bars = scriptedBars();
  const s = new Session(V1, 100000);
  for (const b of bars) { s.onBar(b); if (s.done) break; }
  const c = v1Chart(s, V1, bars);
  assert.equal(c.bars.length, bars.length);
  const line = (kind, extra = () => true) => c.lines.find((l) => l.kind === kind && extra(l));
  assert.equal(line("level", (l) => /high/.test(l.label)).y, 130);
  assert.equal(line("level", (l) => /low/.test(l.label)).y, 100);
  assert.equal(line("structure").y, 107);
  assert.deepEqual(c.zones.map((z) => [z.kind, z.bottom, z.top]), [["fvg", 103, 104]]);
  assert.equal(line("fib", (l) => l.ratio === 0.5).y, 106.5);
  assert.equal(line("entry").y, 105);
  assert.equal(line("stop").y, 97);
  assert.equal(line("target").y, 121);
  assert.deepEqual(c.marks.map((m) => [m.kind, m.t]), [["sweep-up", 590], ["bos", 600], ["entry", 625], ["exit", 715]]);

  // mid-setup: gap shown as a candidate while the engine is still deciding
  const s2 = new Session(V1, 100000), part = scriptedBars("10:15");
  for (const b of part) s2.onBar(b);
  const c2 = v1Chart(s2, V1, part);
  assert.equal(s2.state, "MARK_ZONE");
  assert.match(c2.zones[0].label, /still deciding/);
});

test("ORB: target is 2R by default, ORB_TARGET_R overrides, target fill reported once", async () => {
  const f = fakeAlpaca();
  await orbTick({ ...ENV, ORB_TARGET_R: "1.5" }, utc("09:36"));
  const o = JSON.parse(f.calls.find((c) => c.method === "POST" && c.path === "/v2/orders").body);
  assert.equal(o.take_profit.limit_price, 102.5);                  // 101 + 1.5R
  const kv = fakeKV();
  const order = { symbol: "QQQM", side: "buy", qty: "100", filled_qty: "100", filled_avg_price: "101", status: "filled",
    legs: [{ id: "otp", type: "limit", status: "filled", limit_price: "103", filled_avg_price: "103" },
      { id: "osl", type: "stop", status: "canceled", stop_price: "100" }] };
  const g = fakeAlpaca({ orbOrder: order });
  await orbTick({ ...ENV, STORE: kv }, utc("11:00"));
  await orbTick({ ...ENV, STORE: kv }, utc("11:01"));
  assert.equal(g.pushes.filter((p) => p.title.startsWith("QQQM ORB target hit")).length, 1);
  assert.equal(JSON.parse(kv.m.get("result:orb:2025-03-04")).how, "target");
});

const BLAND = { BLAND_API_KEY: "bk", BLAND_FROM: "+15550001111", BLAND_TO: "+15552223333" };

test("Bland: no secrets means no text; failures never throw", async () => {
  const f = fakeAlpaca();
  assert.equal(await sms(ENV, "hi"), false);
  assert.equal(f.texts.length, 0);
  globalThis.fetch = async () => { throw new Error("network down"); };
  assert.equal(await sms({ ...ENV, ...BLAND }, "hi"), false);
});

test("Bland: order placed text has size, money in, target win and stop loss", async () => {
  const f = fakeAlpaca();
  await orbTick({ ...ENV, ...BLAND }, utc("09:36"));
  assert.equal(f.texts.length, 1);
  const t = f.texts[0];
  assert.equal(t.path, "/v1/sms/send");
  assert.equal(t.auth, "bk");
  assert.equal(t.user_number, "+15552223333");
  assert.equal(t.agent_number, "+15550001111");
  assert.match(t.agent_message, /^ORB LONG QQQM order placed \(paper\)\n\d+ sh @ ~\$101\.00 = \$\d+ in\nTarget \$\d+\.\d\d: win ~\$/);
  assert.match(t.agent_message, /Stop \$\d+\.\d\d: lose ~\$/);
});

test("Bland: fill text on target, then daily final P/L text", async () => {
  const kv = fakeKV();
  const order = { symbol: "QQQM", side: "buy", qty: "100", filled_qty: "100", filled_avg_price: "101", status: "filled",
    legs: [{ id: "otp", type: "limit", status: "filled", limit_price: "103", filled_avg_price: "103" },
      { id: "osl", type: "stop", status: "canceled", stop_price: "100" }] };
  const f = fakeAlpaca({ orbOrder: order });
  const env = { ...ENV, ...BLAND, STORE: kv };
  await orbTick(env, utc("11:00"));
  await orbTick(env, utc("11:01"));
  assert.equal(f.texts.length, 1, "fill text sent once");
  assert.match(f.texts[0].agent_message, /ORB QQQM LONG FILLED\/closed \(target\)\n100 sh: in \$101\.00 out \$103\.00\nResult \+\$200\.00/);
  await dailyRecap(env, DAY);
  const last = f.texts[f.texts.length - 1].agent_message;
  assert.match(last, /^Final P\/L .*: \+\$200\.00\n1 trade, 1 win, 0 losses\nORB QQQM LONG \+\$200\.00/);
  await dailyRecap({ ...env, STORE: fakeKV() }, DAY);          // nothing saved (holiday): silent
  assert.equal(f.texts.length, 2);
});
