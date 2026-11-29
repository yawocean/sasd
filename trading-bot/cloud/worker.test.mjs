// node --test cloud/   — engine + broker logic against a fake Alpaca / ntfy (no network).
import test from "node:test";
import assert from "node:assert/strict";
import { Session, SPEC, V1, tick } from "./worker.js";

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

function fakeAlpaca({ order = null, position = null } = {}) {
  const calls = [], pushes = [];
  const state = { order, position };
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url), method = init.method || "GET";
    calls.push({ method, path: u.pathname + u.search, body: init.body });
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status });
    if (u.hostname === "ntfy.sh") { pushes.push(JSON.parse(init.body)); return new Response("{}"); }
    if (u.pathname === "/v2/account") return json({ equity: "100000" });
    if (u.pathname === "/v2/stocks/bars") {
      return json({ bars: { QQQ: scriptedBars().map((b) => ({ t: new Date(b.ts).toISOString(), o: b.o, h: b.h, l: b.l, c: b.c })) } });
    }
    if (u.pathname === "/v2/orders:by_client_order_id") return state.order ? json(state.order) : json({ message: "not found" }, 404);
    if (u.pathname === "/v2/orders" && method === "POST") {
      const o = JSON.parse(init.body);
      state.order = { ...o, status: "accepted", legs: [{ id: "tp1", type: "limit", status: "new" }, { id: "sl1", type: "stop", status: "held" }] };
      return json(state.order);
    }
    if (u.pathname.startsWith("/v2/orders/") && method === "DELETE") return new Response(null, { status: 204 });
    if (u.pathname === "/v2/positions/QQQ" && method === "GET") return state.position ? json(state.position) : json({ message: "no position" }, 404);
    if (u.pathname === "/v2/positions/QQQ" && method === "DELETE") { state.position = null; return json({ id: "close" }); }
    return json({ message: "unexpected " + u.pathname }, 500);
  };
  return { calls, pushes, state };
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
  const { pushes } = fakeAlpaca();
  await tick({ ...ENV, STORE: kv }, Date.parse("2025-03-07T12:05:00-05:00"));    // Friday 12:05 ET
  const recap = pushes.find((p) => p.title === "QQQ week recap");
  assert.ok(recap, "recap sent");
  assert.equal(recap.message,
    "Trades 2 | Wins 1 | Losses 1\nP/L +$49.60 (+1.00R)\n\n" +
    "Mon  LONG +$99.20 (+2.00R) target\nTue  -\nWed  FOMC\nThu  SHORT -$49.60 (-1.00R) stop\nFri  no setup");
});
