import { bestDeal } from "./deals.js";
// North Jersey Resells — Cloudflare Worker: JSON API + R2 media + static site (./public).
// Bindings (wrangler.toml): DB (D1), MEDIA (R2), ORDER_EMAIL (send_email), ASSETS (static).
// Secrets: ADMIN_PASSWORD_HASH (from scripts/hash-password.mjs). Vars: ADMIN_EMAIL, MAIL_FROM.
import { EmailMessage } from "cloudflare:email";
import STATIC from "./static.js";

const SESSION_DAYS = 7;
const STATUSES = ["pending", "confirmed", "processing", "shipped", "completed", "cancelled"];
const enc = new TextEncoder();
const uid = () => crypto.randomUUID();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });
const bad = (msg, status = 400) => json({ error: msg }, status);
const str = (v, max = 5000) => String(v ?? "").trim().slice(0, max);
const isEmail = (e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

async function sha256(s) { return b64(await crypto.subtle.digest("SHA-256", enc.encode(s))); }
function safeEq(a, b) { if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }
async function verifyPassword(pw, stored) {
  // stored: pbkdf2$<iterations>$<saltB64>$<hashB64>
  const [alg, it, salt, hash] = String(stored || "").split("$");
  if (alg !== "pbkdf2" || !hash) return false;
  const key = await crypto.subtle.importKey("raw", enc.encode(pw), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: Uint8Array.from(atob(salt), (c) => c.charCodeAt(0)), iterations: +it }, key, 256);
  return safeEq(b64(bits), hash);
}

// Sliding-window rate limit stored in D1. Returns true if allowed.
async function rateLimit(env, key, max, windowSec) {
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare("DELETE FROM rate_limits WHERE at < ?").bind(now - 86400).run();
  const { n } = await env.DB.prepare("SELECT COUNT(*) n FROM rate_limits WHERE k=? AND at>?").bind(key, now - windowSec).first();
  if (n >= max) return false;
  await env.DB.prepare("INSERT INTO rate_limits(k,at) VALUES(?,?)").bind(key, now).run();
  return true;
}

function cookie(req, name) { const m = (req.headers.get("cookie") || "").match(new RegExp("(?:^|; )" + name + "=([^;]+)")); return m && m[1]; }
async function isAdmin(req, env) {
  const t = cookie(req, "njr_s"); if (!t) return false;
  const row = await env.DB.prepare("SELECT expires_at FROM sessions WHERE token_hash=?").bind(await sha256(t)).first();
  return !!row && row.expires_at > Date.now();
}
const log = (env, action, detail = "") => env.DB.prepare("INSERT INTO activity_log(action,detail) VALUES(?,?)").bind(action, str(detail, 300)).run();

async function sendMail(env, subject, html, replyTo) {
  if (!env.ORDER_EMAIL || !env.ADMIN_EMAIL || !env.MAIL_FROM) return;
  const boundary = "b" + uid().replace(/-/g, "");
  const raw = [
    `From: North Jersey Resells <${env.MAIL_FROM}>`, `To: ${env.ADMIN_EMAIL}`,
    replyTo ? `Reply-To: ${replyTo}` : "", `Subject: ${subject.replace(/[\r\n]/g, " ")}`,
    `Message-ID: <${uid()}@${env.MAIL_FROM.split("@")[1]}>`, `Date: ${new Date().toUTCString()}`,
    "MIME-Version: 1.0", `Content-Type: multipart/alternative; boundary="${boundary}"`, "",
    `--${boundary}`, "Content-Type: text/html; charset=utf-8", "", html, `--${boundary}--`, "",
  ].filter((l, i) => l !== "" || i > 3).join("\r\n");
  await env.ORDER_EMAIL.send(new EmailMessage(env.MAIL_FROM, env.ADMIN_EMAIL, raw));
}

const salePrice = (p) => Math.round(p.price * (1 - Math.min(100, Math.max(0, p.discount || 0)) / 100) * 100) / 100;

// bulk pricing tiers: [{qty, percent}] — the biggest tier reached by that item's total quantity applies
const DEFAULT_BULK = '[{"qty":10,"percent":10},{"qty":20,"percent":15},{"qty":50,"percent":20}]';
// a listing's own bulk tiers win; otherwise the store-wide default applies, so every product can be bought in bulk
const effBulk = (own, def) => { const o = parseBulk(own); return o.length ? o : parseBulk(def == null ? DEFAULT_BULK : def); };
function parseBulk(raw) { try { return (JSON.parse(raw || "[]") || []).map((t) => ({ qty: Math.floor(+t.qty), total: Math.max(0, +t.total || 0), percent: Math.min(90, Math.max(0, +t.percent || 0)) })).filter((t) => t.qty >= 2 && (t.total > 0 || t.percent > 0)).sort((a, b) => a.qty - b.qty); } catch { return []; } }
// each tier is either a bundle total ("10 for $450" -> $45 each) or a % off; the biggest tier reached applies, never above the normal price
function bulkUnit(tiers, q, base) {
  const t = tiers.reduce((a, x) => (q >= x.qty ? x : a), null); if (!t) return base;
  const tu = t.total > 0 ? t.total / t.qty : base * (100 - t.percent) / 100;
  return Math.round(Math.min(base, tu) * 100) / 100;
}

async function catalog(env, admin) {
  // public: hide inactive, and hide sold-out listings unless "keep listed when sold out" is on
  const where = admin ? "" : "WHERE active=1 AND (quantity>0 OR keep_when_sold_out=1)";
  const [p, im, pc, c, t, s, sz, pu, pr] = await env.DB.batch([
    env.DB.prepare(`SELECT * FROM products ${where} ORDER BY created_at DESC`),
    env.DB.prepare("SELECT * FROM product_images ORDER BY display_order"),
    env.DB.prepare("SELECT * FROM product_collections"),
    env.DB.prepare(`SELECT * FROM collections ${admin ? "" : "WHERE active=1"} ORDER BY display_order, created_at`),
    env.DB.prepare(`SELECT * FROM testimonials ${admin ? "" : "WHERE active=1"} ORDER BY display_order, created_at`),
    env.DB.prepare("SELECT * FROM settings"),
    env.DB.prepare("SELECT * FROM product_sizes"),
    env.DB.prepare(`SELECT * FROM popups ${admin ? "" : "WHERE active=1"} ORDER BY created_at DESC`),
    env.DB.prepare(`SELECT * FROM promos ${admin ? "" : "WHERE active=1"} ORDER BY created_at DESC`),
  ]);
  const imgs = {}, cols = {}, sizes = {};
  im.results.forEach((r) => (imgs[r.product_id] ||= []).push(r.image_url));
  pc.results.forEach((r) => (cols[r.product_id] ||= []).push(r.collection_id));
  sz.results.forEach((r) => ((sizes[r.product_id] ||= {})[r.size] = r.quantity));
  const sets = Object.fromEntries(s.results.map((r) => [r.key, r.value]));
  const products = p.results.map((r) => ({ ...r, sale_price: salePrice(r), images: imgs[r.id] || [], collections: cols[r.id] || [], sizes: sizes[r.id] || {}, colors: (() => { try { return JSON.parse(r.colors || "[]"); } catch { return []; } })(), bulk: effBulk(r.bulk, sets.default_bulk), bulk_own: parseBulk(r.bulk).length > 0, cost: admin ? r.cost : undefined }));
  const collections = c.results.map((r) => ({ ...r, count: products.filter((x) => x.active && x.collections.includes(r.id)).length }));
  return { products, collections, testimonials: t.results, popups: pu.results, deals: pr.results, settings: Object.fromEntries(s.results.map((r) => [r.key, r.value])) };
}

// Returns {code, discount} or {error}
async function evalCode(env, raw, subtotal) {
  const code = str(raw, 40).toUpperCase(); if (!code) return { code: null, discount: 0 };
  const d = await env.DB.prepare("SELECT * FROM discount_codes WHERE code=?").bind(code).first();
  if (!d || !d.active) return { error: "That code isn't valid" };
  if (d.expires && d.expires < new Date().toISOString().slice(0, 10)) return { error: "That code has expired" };
  if (d.max_uses && d.uses >= d.max_uses) return { error: "That code has been fully used" };
  if (subtotal < (d.min_subtotal || 0)) return { error: `Code needs a $${d.min_subtotal} minimum` };
  const disc = d.type === "fixed" ? Math.min(subtotal, d.value) : subtotal * Math.min(100, d.value) / 100;
  return { code, discount: Math.round(disc * 100) / 100, label: d.type === "fixed" ? `$${d.value} off` : `${d.value}% off` };
}

// ---------- local delivery quote: drive time from the pickup spot (OpenStreetMap geocoding + OSRM routing) ----------
const DEFAULT_PICKUP = "Myrtle Ave & Monroe St, Passaic, NJ 07055";
const DEFAULT_PICKUP_LL = [40.862912, -74.133053]; // OSM node where Myrtle Ave meets Monroe St, Passaic NJ 07055
const DEFAULT_TIERS = [[10, 5], [20, 10], [30, 15]]; // [max minutes, fee]
const geoCache = new Map();
const tfetch = (url, opt = {}) => fetch(url, { ...opt, signal: AbortSignal.timeout(6000), headers: { "user-agent": "store-delivery-quote/1.1 (contact via site)", accept: "application/json", ...(opt.headers || {}) } });
// Geocode a US address: US Census (best for street addresses) -> Photon -> Nominatim
async function geocode(q) {
  const k = q.toLowerCase().trim(); if (geoCache.has(k)) return geoCache.get(k);
  const tries = [
    async () => { const j = await (await tfetch("https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?benchmark=Public_AR_Current&format=json&address=" + encodeURIComponent(q))).json(); const mt = j?.result?.addressMatches?.[0], c = mt?.coordinates; return c ? [+c.y, +c.x, mt.addressComponents?.state || ""] : null; },
    async () => { const j = await (await tfetch("https://photon.komoot.io/api/?limit=1&lat=40.857&lon=-74.12&q=" + encodeURIComponent(q))).json(); const f = j?.features?.[0], c = f?.geometry?.coordinates; return c ? [+c[1], +c[0], f.properties?.state || ""] : null; },
    async () => { const j = await (await tfetch("https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=us&q=" + encodeURIComponent(q))).json(); return j?.[0] ? [+j[0].lat, +j[0].lon, /new york/i.test(j[0].display_name || "") ? "NY" : ""] : null; },
  ];
  for (const t of tries) { try { const ll = await t(); if (ll && isFinite(ll[0]) && isFinite(ll[1])) { geoCache.set(k, ll); return ll; } } catch (e) { console.log("geocode try failed", String(e)); } }
  return null;
}
// Exact corner of two streets from OpenStreetMap (used for the pickup spot)
async function corner(a, b, town) {
  try {
    const q = `[out:json][timeout:10];area["name"="${town}"]["boundary"="administrative"]->.t;way(area.t)["name"="${a}"]->.x;way(area.t)["name"="${b}"]->.y;node(w.x)(w.y);out 1;`;
    const j = await (await tfetch("https://overpass-api.de/api/interpreter", { method: "POST", body: "data=" + encodeURIComponent(q), headers: { "content-type": "application/x-www-form-urlencoded" } })).json();
    const n = j?.elements?.[0]; return n ? [+n.lat, +n.lon] : null;
  } catch (e) { console.log("overpass failed", String(e)); return null; }
}
const hav = (a, b) => { const R = 6371, r = Math.PI / 180, dl = (b[0] - a[0]) * r, dn = (b[1] - a[1]) * r, x = Math.sin(dl / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dn / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(x)); };
// No free live-traffic API: scale free-flow time by typical North Jersey traffic for the current hour/day.
function trafficFactor(now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23", weekday: "short" }).formatToParts(now).map((x) => [x.type, x.value]));
  const h = +p.hour, wkend = p.weekday === "Sat" || p.weekday === "Sun";
  if (!wkend && ((h >= 7 && h < 10) || (h >= 16 && h < 19))) return { f: 1.6, label: "rush hour" };
  if (h >= 10 && h < 20) return { f: wkend ? 1.3 : 1.35, label: "daytime traffic" };
  if (h >= 6 && h < 22) return { f: 1.15, label: "light traffic" };
  return { f: 1.05, label: "late night" };
}
async function driveMinutes(from, to) {
  try {
    const j = await (await tfetch(`https://router.project-osrm.org/route/v1/driving/${from[1]},${from[0]};${to[1]},${to[0]}?overview=false`)).json();
    const sec = j?.routes?.[0]?.duration; if (sec >= 0) { const t = trafficFactor(); return { minutes: Math.max(1, Math.ceil((sec / 60) * t.f)), base: Math.ceil(sec / 60), traffic: t.label, via: "route" }; }
  } catch (e) { console.log("osrm failed", String(e)); }
  // fallback: straight-line km x 1.35 road factor at ~40 km/h local driving, +2 min
  return { minutes: Math.max(1, Math.ceil((hav(from, to) * 1.35) / 40 * 60 + 2)), via: "estimate" };
}
async function deliverySettings(env) {
  const rows = await env.DB.prepare("SELECT key,value FROM settings WHERE key IN ('pickup_address','delivery_origin_ll','delivery_tiers')").all();
  const s = Object.fromEntries(rows.results.map((r) => [r.key, r.value]));
  let tiers = DEFAULT_TIERS; try { const t = JSON.parse(s.delivery_tiers || "null"); if (Array.isArray(t) && t.length) tiers = t.map(([m, f]) => [+m, +f]).filter(([m, f]) => m > 0 && f >= 0).sort((a, b) => a[0] - b[0]); } catch {}
  return { pickup: s.pickup_address || DEFAULT_PICKUP, ll: s.delivery_origin_ll || "", tiers };
}
async function originLL(env, cfg) {
  if (/^-?\d+(\.\d+)?\s*,\s*-?\d+(\.\d+)?$/.test(cfg.ll)) return cfg.ll.split(",").map(Number);
  if (cfg.pickup === DEFAULT_PICKUP || /myrtle/i.test(cfg.pickup) && /monroe/i.test(cfg.pickup)) return DEFAULT_PICKUP_LL;
  const cached = await env.DB.prepare("SELECT value FROM settings WHERE key='delivery_origin_auto'").first();
  if (cached?.value) { try { const c = JSON.parse(cached.value); if (c.for === cfg.pickup && c.ll) return c.ll; } catch {} }
  let ll = null;
  const m = cfg.pickup.match(/^(.+?)\s*(?:&|\/|and)\s*(.+?),\s*([^,]+),/i); // "Myrtle Ave & Monroe St, Passaic, NJ"
  if (m) { const full = (x) => x.trim().replace(/\bAve\.?$/i, "Avenue").replace(/\bSt\.?$/i, "Street").replace(/\bRd\.?$/i, "Road"); ll = await corner(full(m[1]), full(m[2]), m[3].trim()); }
  if (!ll) ll = await geocode(cfg.pickup.replace(/\s*(&|\/| and ).*?,/i, ","));
  if (ll) await env.DB.prepare("INSERT INTO settings VALUES('delivery_origin_auto',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(JSON.stringify({ for: cfg.pickup, ll })).run();
  return ll;
}
async function deliveryQuote(env, address) {
  address = str(address, 300); if (address.length < 5) return { error: "Enter your full address to get a delivery price" };
  const cfg = await deliverySettings(env);
  try {
    const from = await originLL(env, cfg);
    if (!from) return { error: "Delivery pricing isn't set up yet — choose shipping or pickup", step: "pickup spot not found (set the exact pin in admin Settings)" };
    const to = await geocode(address);
    if (!to) return { error: "Couldn't find that address — add the town and ZIP, or choose shipping or pickup", step: "address not found" };
    const nyc = /^(NY|New York)$/i.test(String(to[2] || "").trim());
    if (nyc) return { error: "We don't deliver to New York — choose USPS shipping or pickup in Passaic", step: "blocked: New York address" };
    const { minutes, via, base, traffic } = await driveMinutes(from, to), tier = cfg.tiers.find(([mx]) => minutes <= mx);
    if (!tier) return { error: `That's about ${minutes} min away — too far for local delivery (max ${cfg.tiers.at(-1)[0]} min). Choose shipping or pickup.`, minutes, via };
    return { minutes, fee: tier[1], via, base, traffic, from, to: to.slice(0, 2) };
  } catch (e) { console.log("quote error", String(e)); return { error: "Delivery pricing is unavailable right now — choose shipping or pickup", step: String(e) }; }
}

// ---------- customer accounts (separate from admin sessions) ----------
async function hashPassword(pw) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), it = 100000;
  const key = await crypto.subtle.importKey("raw", enc.encode(pw), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: it }, key, 256);
  return `pbkdf2$${it}$${b64(salt)}$${b64(bits)}`;
}
async function currentAccount(req, env) {
  const t = cookie(req, "njr_c"); if (!t) return null;
  return await env.DB.prepare("SELECT a.id,a.email,a.name,a.address,a.zelle_name FROM acct_sessions s JOIN accounts a ON a.id=s.account_id WHERE s.token_hash=? AND s.expires_at>?").bind(await sha256(t), Date.now()).first();
}
async function startAcctSession(env, id) {
  const token = b64(crypto.getRandomValues(new Uint8Array(32))).replace(/[+/=]/g, "");
  await env.DB.prepare("DELETE FROM acct_sessions WHERE expires_at<?").bind(Date.now()).run();
  await env.DB.prepare("INSERT INTO acct_sessions VALUES(?,?,?)").bind(await sha256(token), id, Date.now() + 30 * 864e5).run();
  return { "set-cookie": `njr_c=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${30 * 86400}` };
}
async function accountOrders(env, acct) {
  const os = await env.DB.prepare("SELECT id,confirmation_code,customer_name,fulfillment,shipping_information,subtotal,discount,promo,promo_discount,shipping_cost,total,status,payment_status,payment_method,created_at FROM orders WHERE account_id=? ORDER BY created_at DESC LIMIT 200").bind(acct.id).all();
  if (!os.results.length) return [];
  const its = await env.DB.prepare(`SELECT order_id,product_name,image_url,unit_price,quantity,size,color FROM order_items WHERE order_id IN (${os.results.map(() => "?").join(",")})`).bind(...os.results.map((o) => o.id)).all();
  return os.results.map(({ id, ...o }) => ({ ...o, items: its.results.filter((i) => i.order_id === id).map(({ order_id, ...i }) => i) }));
}
async function account(req, env, path) {
  const ip = req.headers.get("cf-connecting-ip") || "x", m = req.method;
  if (m !== "GET" && req.headers.get("x-njr") !== "1") return bad("Bad request", 403);
  const body = m === "POST" ? await req.json().catch(() => ({})) : {};
  if (path === "/api/account/register" && m === "POST") {
    if (!(await rateLimit(env, "reg:" + ip, 5, 3600))) return bad("Too many sign-ups — try later", 429);
    const email = str(body.email, 200).toLowerCase(), name = str(body.name, 120), pw = String(body.password || "");
    if (!name || !isEmail(email)) return bad("Add your name and a valid email");
    if (pw.length < 8 || pw.length > 200) return bad("Password needs at least 8 characters");
    if (await env.DB.prepare("SELECT 1 FROM accounts WHERE email=?").bind(email).first()) return bad("There's already an account with that email — sign in instead", 409);
    const id = uid();
    await env.DB.prepare("INSERT INTO accounts(id,email,name,pw_hash) VALUES(?,?,?,?)").bind(id, email, name, await hashPassword(pw)).run();
    return json({ ok: true }, 200, await startAcctSession(env, id));
  }
  if (path === "/api/account/login" && m === "POST") {
    if (!(await rateLimit(env, "alog:" + ip, 10, 900))) return bad("Too many tries — wait 15 minutes", 429);
    const email = str(body.email, 200).toLowerCase();
    const a = await env.DB.prepare("SELECT id,pw_hash FROM accounts WHERE email=?").bind(email).first();
    if (!a || !(await verifyPassword(String(body.password || ""), a.pw_hash))) return bad("Wrong email or password", 401);
    return json({ ok: true }, 200, await startAcctSession(env, a.id));
  }
  if (path === "/api/account/logout" && m === "POST") {
    const t = cookie(req, "njr_c"); if (t) await env.DB.prepare("DELETE FROM acct_sessions WHERE token_hash=?").bind(await sha256(t)).run();
    return json({ ok: true }, 200, { "set-cookie": "njr_c=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0" });
  }
  const acct = await currentAccount(req, env);
  if (!acct) return json({ account: null }, path === "/api/account" ? 200 : 401);
  if (path === "/api/account" && m === "GET") return json({ account: acct, orders: await accountOrders(env, acct) });
  if (path === "/api/account/profile" && m === "POST") {
    await env.DB.prepare("UPDATE accounts SET name=?,address=?,zelle_name=? WHERE id=?").bind(str(body.name, 120) || acct.name, str(body.address, 600), str(body.zelle_name, 120), acct.id).run();
    return json({ ok: true });
  }
  if (path === "/api/account/password" && m === "POST") {
    if (!(await rateLimit(env, "apw:" + ip, 10, 900))) return bad("Too many tries — wait 15 minutes", 429);
    const nw = String(body.next || "");
    if (nw.length < 8 || nw.length > 200) return bad("New password needs at least 8 characters");
    const row = await env.DB.prepare("SELECT pw_hash FROM accounts WHERE id=?").bind(acct.id).first();
    if (!(await verifyPassword(String(body.current || ""), row.pw_hash))) return bad("Current password is wrong", 401);
    const t = await sha256(cookie(req, "njr_c"));
    await env.DB.batch([
      env.DB.prepare("UPDATE accounts SET pw_hash=? WHERE id=?").bind(await hashPassword(nw), acct.id),
      env.DB.prepare("DELETE FROM acct_sessions WHERE account_id=? AND token_hash<>?").bind(acct.id, t), // sign out other devices
    ]);
    return json({ ok: true });
  }
  if (path === "/api/account/claim" && m === "POST") {
    // link an older order: needs its code AND the same email as the account
    if (!(await rateLimit(env, "claim:" + ip, 20, 900))) return bad("Too many tries", 429);
    const code = str(body.code, 20).toUpperCase();
    const r = await env.DB.prepare("UPDATE orders SET account_id=? WHERE confirmation_code=? AND customer_email=? AND (account_id IS NULL OR account_id=?)").bind(acct.id, code, acct.email, acct.id).run();
    if (!r.meta.changes) return bad("No order with that code under " + acct.email);
    return json({ ok: true });
  }
  return bad("Not found", 404);
}

// Telegram alert to the owner's phone. Needs secrets TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID; silently skipped if missing.
async function sendTelegram(env, text) {
  const tok = String(env.TELEGRAM_BOT_TOKEN || "").trim().replace(/^bot/, ""), chat = String(env.TELEGRAM_CHAT_ID || "").trim().replace(/^"|"$/g, "");
  if (!tok || !chat) return { ok: false, description: "TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID is not set" };
  const r = await fetch(`https://api.telegram.org/bot${tok}/sendMessage`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: chat, text: text.slice(0, 4000), parse_mode: "HTML", disable_web_page_preview: true }) });
  const j = await r.json().catch(() => ({ ok: false, description: "HTTP " + r.status }));
  if (!j.ok) console.log("telegram error", j.error_code, j.description);
  return { ok: !!j.ok, description: j.description || "", error_code: j.error_code || null, chat_len: chat.length, token_shape: /^\d+:[\w-]{30,}$/.test(tok) ? "looks right" : "doesn't look like a bot token" };
}

async function placeOrder(req, env, ctx) {
  const ip = req.headers.get("cf-connecting-ip") || "x";
  const b = await req.json().catch(() => null); if (!b) return bad("Bad request");
  const key = str(b.key, 64), name = str(b.customer?.name, 120), email = str(b.customer?.email, 200).toLowerCase();
  const ful = str(b.customer?.fulfillment, 20); let ship = str(b.customer?.shipping, 600); const notes = str(b.customer?.notes, 1000);
  const dup = key && await env.DB.prepare("SELECT confirmation_code FROM orders WHERE idempotency_key=?").bind(key).first();
  if (dup) return json({ code: dup.confirmation_code, duplicate: true });
  const cash = b.customer?.payment_method === "cash", zelle = str(b.customer?.zelle_name, 120); if (!cash && zelle.length < 2) return bad("Add the name on your Zelle account so we can match your payment");
  if (!key || !name) return bad("Name is required");
  if (!isEmail(email)) return bad("A valid email is required");
  if (!["delivery", "pickup", "shipping"].includes(ful)) return bad("Choose shipping, local delivery or pickup");
  if (cash && ful !== "pickup") return bad("Cash is only for pickup");
  if (ful === "pickup") ship = "Pickup at " + (await deliverySettings(env)).pickup + (ship ? " — customer address: " + ship : "");
  if (ship.length < 3) return bad(ful === "meetup" ? "Add a meetup spot" : "Address is required");
  const items = Array.isArray(b.items) ? b.items.slice(0, 50).map((i) => ({ id: str(i.id, 64), size: i.size ? str(i.size, 10) : null, color: i.color ? str(i.color, 40) : null, qty: parseInt(i.qty) })) : [];
  if (!items.length || items.some((i) => !(i.qty > 0 && i.qty <= 99))) return bad("Your bag is empty");
  if (!(await rateLimit(env, "order:" + ip, 5, 600))) return bad("Too many orders — try again in a few minutes", 429);

  const ids = [...new Set(items.map((i) => i.id))];
  const [rows, szr, firstImg] = await env.DB.batch([
    env.DB.prepare(`SELECT * FROM products WHERE id IN (${ids.map(() => "?").join(",")})`).bind(...ids),
    env.DB.prepare(`SELECT * FROM product_sizes WHERE product_id IN (${ids.map(() => "?").join(",")})`).bind(...ids),
    env.DB.prepare(`SELECT product_id, image_url FROM product_images WHERE display_order=(SELECT MIN(display_order) FROM product_images x WHERE x.product_id=product_images.product_id)`),
  ]);
  const map = Object.fromEntries(rows.results.map((r) => [r.id, r]));
  const sizeQty = {}; szr.results.forEach((r) => (sizeQty[r.product_id + "|" + r.size] = r.quantity));
  const img = Object.fromEntries(firstImg.results.map((r) => [r.product_id, r.image_url]));
  let subtotal = 0; const need = {};
  for (const i of items) {
    const p = map[i.id];
    if (!p || !p.active) return bad("An item in your bag is no longer available", 409);
    let pc = []; try { pc = JSON.parse(p.colors || "[]"); } catch {}
    if (pc.length) { if (!i.color || !pc.some((c) => c.name === i.color)) return bad(`Pick a color for ${p.name}`, 409); } else i.color = null;
    const label = p.name + (i.size ? ` (${i.size})` : "");
    const isSized = p.size_type && p.size_type !== "none";
    if (isSized && !i.size) return bad(`Pick a size for ${p.name}`, 409);
    if (!isSized) i.size = null;
    i.vkey = i.color ? i.color + "||" + (i.size || "") : i.size;
    if (i.vkey) {
      const vq = p.id + "|" + i.vkey, lbl = p.name + " (" + [i.color, i.size].filter(Boolean).join(", ") + ")";
      if (!(vq in sizeQty)) return bad(`${lbl} isn't available`, 409);
      need[vq] = (need[vq] || 0) + i.qty;
      if (sizeQty[vq] < need[vq]) return bad(sizeQty[vq] ? `${lbl} only has ${sizeQty[vq]} left` : `${lbl} is sold out`, 409);
    }
    need[p.id] = (need[p.id] || 0) + i.qty;
    if (p.quantity < need[p.id]) return bad(p.quantity ? `${p.name} only has ${p.quantity} left` : `${p.name} is sold out`, 409);
    i.price = salePrice(p);
  }
  // listings with the same bulk deal share one pool, so different items can be mixed toward a tier
  const defRow = await env.DB.prepare("SELECT value FROM settings WHERE key='default_bulk'").first();
  const tiersOf = (id) => effBulk(map[id].bulk, defRow ? defRow.value : null), poolOf = (id) => JSON.stringify(tiersOf(id));
  const qtyBy = {}; items.forEach((i) => (qtyBy[poolOf(i.id)] = (qtyBy[poolOf(i.id)] || 0) + i.qty));
  for (const i of items) { i.price = bulkUnit(tiersOf(i.id), qtyBy[poolOf(i.id)], i.price); subtotal += i.price * i.qty; }
  subtotal = Math.round(subtotal * 100) / 100;
  const pcs = await env.DB.prepare(`SELECT * FROM product_collections WHERE product_id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all();
  const promos = await env.DB.prepare("SELECT * FROM promos WHERE active=1").all();
  const deal = bestDeal(promos.results, items.map((i) => ({ pid: i.id, price: i.price, qty: i.qty, collections: pcs.results.filter((r) => r.product_id === i.id).map((r) => r.collection_id) })), new Date().toISOString().slice(0, 10));
  const dealAmt = deal ? deal.amount : 0;
  const dc = await evalCode(env, b.discount_code, Math.round((subtotal - dealAmt) * 100) / 100);
  if (dc.error) return bad(dc.error, 409);
  const setting = await env.DB.prepare("SELECT value FROM settings WHERE key='shipping_cost'").first();
  let shipCost = ful === "shipping" ? Number(setting?.value ?? 10) : 0;
  if (ful === "delivery") { const q = await deliveryQuote(env, ship); if (q.error) return bad(q.error, 409); shipCost = q.fee; ship = `${ship} (≈${q.minutes} min drive)`; }
  const total = Math.round(Math.max(0, subtotal - dealAmt - dc.discount + shipCost) * 100) / 100;
  const A = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const code = "NJR-" + [...crypto.getRandomValues(new Uint8Array(6))].map((x) => A[x % 32]).join("");
  const orderId = uid(), acct = await currentAccount(req, env);
  if (acct && !acct.zelle_name) ctx.waitUntil(env.DB.prepare("UPDATE accounts SET zelle_name=? WHERE id=?").bind(zelle, acct.id).run());
  // One transaction: CHECK(quantity>=0) on products and product_sizes makes any oversell roll everything back.
  const stmts = [
    env.DB.prepare(`INSERT INTO orders(id,confirmation_code,idempotency_key,customer_name,customer_email,fulfillment,shipping_information,notes,subtotal,shipping_cost,total,discount_code,discount,promo,promo_discount,account_id,zelle_name,payment_method) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(orderId, code, key, name, email, ful, ship, notes, subtotal, shipCost, total, dc.code, dc.discount, deal ? deal.name : null, dealAmt, acct ? acct.id : null, zelle, cash ? "cash" : "zelle"),
  ];
  for (const i of items) {
    const p = map[i.id];
    stmts.push(env.DB.prepare("INSERT INTO order_items(id,order_id,product_id,product_name,image_url,unit_price,quantity,item_subtotal,size,color,cost) VALUES(?,?,?,?,?,?,?,?,?,?,?)")
      .bind(uid(), orderId, p.id, p.name, (() => { try { return JSON.parse(p.colors || "[]").find((c) => c.name === i.color)?.image || img[p.id] || null; } catch { return img[p.id] || null; } })(), i.price, i.qty, i.price * i.qty, i.size, i.color, p.cost ?? null));
    // stock is NOT taken here — only when the admin marks the order paid + confirmed (see orderState)
  }
  if (dc.code) stmts.push(env.DB.prepare("UPDATE discount_codes SET uses=uses+1 WHERE code=?").bind(dc.code));
  stmts.push(env.DB.prepare("INSERT INTO activity_log(action,detail) VALUES('order placed',?)").bind(code));
  try { await env.DB.batch(stmts); }
  catch (e) {
    const again = await env.DB.prepare("SELECT confirmation_code FROM orders WHERE idempotency_key=?").bind(key).first();
    if (again) return json({ code: again.confirmation_code, duplicate: true });
    return bad("Some items just sold out — please review your bag", 409);
  }
  const origin = new URL(req.url).origin;
  const lines = items.map((i) => { const p = map[i.id], u = img[p.id] ? origin + img[p.id] : ""; return `<tr><td>${u ? `<img src="${u}" width="64">` : ""}</td><td>${esc(p.name)}${i.color ? ` — ${esc(i.color)}` : ""}${i.size ? ` — size ${esc(i.size)}` : ""}${u ? `<br><a href="${u}">image</a>` : ""}</td><td>$${i.price.toFixed(2)}</td><td>×${i.qty}</td><td>$${(i.price * i.qty).toFixed(2)}</td></tr>`; }).join("");
  const tgItems = items.map((i) => `• ${esc(map[i.id].name)}${i.color ? " — " + esc(i.color) : ""}${i.size ? " — size " + esc(i.size) : ""} ×${i.qty}  $${(i.price * i.qty).toFixed(2)}`).join("\n");
  ctx.waitUntil(sendTelegram(env, `🛒 <b>New order ${code}</b> (unpaid)
${esc(name)} · ${esc(email)}
${cash ? "💵 <b>CASH at pickup</b>" : "Zelle: <b>" + esc(zelle) + "</b>"}
${ful === "delivery" ? "Local delivery" : ful === "shipping" ? "USPS shipping" : "Pickup"}: ${esc(ship)}${notes ? "\nNote: " + esc(notes) : ""}

${tgItems}

Subtotal $${subtotal.toFixed(2)}${deal ? `\nDeal ${esc(deal.name)} −$${dealAmt.toFixed(2)}` : ""}${dc.code ? `\nCode ${esc(dc.code)} −$${dc.discount.toFixed(2)}` : ""}${shipCost ? `\nFee $${shipCost.toFixed(2)}` : ""}
<b>Total $${total.toFixed(2)}</b>
${origin}/admin.html`).catch((e) => console.log("tg", e)));
  ctx.waitUntil(sendMail(env, `New order ${code} — $${total.toFixed(2)}`,
    `<h2>New order ${code}</h2><p><b>UNPAID order request</b> · ${new Date().toLocaleString("en-US", { timeZone: "America/New_York" })}</p>
     <p>${esc(name)} · ${esc(email)}<br>${cash ? "Payment: <b>CASH at pickup</b>" : "Zelle: <b>" + esc(zelle) + "</b>"}<br>Fulfillment: ${ful}<br>${esc(ship)}<br>${esc(notes)}</p>
     <table border="1" cellpadding="6" style="border-collapse:collapse">${lines}</table>
     <p>Subtotal $${subtotal.toFixed(2)}${deal ? `<br>Deal: ${esc(deal.name)} −$${dealAmt.toFixed(2)}` : ""}${dc.code ? `<br>Discount ${dc.code} −$${dc.discount.toFixed(2)}` : ""}<br>${ful === "delivery" ? "Local delivery" : ful === "shipping" ? "Shipping (USPS)" : "Fee"} $${shipCost.toFixed(2)}<br><b>Total $${total.toFixed(2)}</b></p>`, email).catch((e) => console.log("mail", e)));
  return json({ code, subtotal, deal: deal ? deal.name : null, deal_discount: dealAmt, discount: dc.discount, discount_code: dc.code, shipping: shipCost, total,
    items: items.map((i) => ({ name: map[i.id].name, size: i.size, color: i.color, qty: i.qty, price: i.price, image: img[i.id] || null })) });
}

// Stock comes off only while an order is paid AND confirmed (or further along); it goes back if that stops being true.
const TAKE_STATES = ["confirmed", "processing", "shipped", "completed"];
const VKEY = "(CASE WHEN color IS NOT NULL THEN color||'||'||COALESCE(size,'') ELSE size END)";
function stockStmts(env, id, sign) {
  return [
    env.DB.prepare(`UPDATE products SET quantity=quantity${sign}(SELECT SUM(quantity) FROM order_items WHERE order_id=? AND product_id=products.id), updated_at=datetime('now') WHERE id IN (SELECT product_id FROM order_items WHERE order_id=?)`).bind(id, id),
    env.DB.prepare(`UPDATE product_sizes SET quantity=quantity${sign}(SELECT SUM(quantity) FROM order_items WHERE order_id=? AND product_id=product_sizes.product_id AND ${VKEY}=product_sizes.size) WHERE EXISTS(SELECT 1 FROM order_items WHERE order_id=? AND product_id=product_sizes.product_id AND ${VKEY}=product_sizes.size)`).bind(id, id),
  ];
}
async function orderState(env, id, patch) {
  const o = await env.DB.prepare("SELECT status,payment_status,stock_taken,confirmation_code FROM orders WHERE id=?").bind(id).first();
  if (!o) return bad("Not found", 404);
  const n = { ...o, ...patch }, want = n.payment_status === "paid" && TAKE_STATES.includes(n.status) ? 1 : 0;
  const st = [env.DB.prepare("UPDATE orders SET status=?, payment_status=?, stock_taken=? WHERE id=?").bind(n.status, n.payment_status, want, id)];
  if (want && !o.stock_taken) st.push(...stockStmts(env, id, "-"));
  if (!want && o.stock_taken) st.push(...stockStmts(env, id, "+"));
  st.push(env.DB.prepare("INSERT INTO activity_log(action,detail) VALUES(?,?)").bind(patch.status ? "order → " + patch.status : "payment → " + patch.payment_status, o.confirmation_code + (want && !o.stock_taken ? " (stock taken)" : !want && o.stock_taken ? " (stock returned)" : "")));
  try { await env.DB.batch(st); } // one transaction: CHECK(quantity>=0) rolls everything back if stock ran out
  catch (e) { if (String(e).includes("CHECK")) return bad("Not enough stock left to confirm this order — another order already took it. Restock or cancel.", 409); throw e; }
  return json({ ok: true, stock_taken: want });
}

async function admin(req, env, path) {
  const m = req.method;
  if (path === "/api/admin/login" && m === "POST") {
    const ip = req.headers.get("cf-connecting-ip") || "x";
    if (!(await rateLimit(env, "login:" + ip, 5, 900))) return bad("Too many attempts. Try again in 15 minutes.", 429);
    const { password } = await req.json().catch(() => ({}));
    if (!env.ADMIN_PASSWORD_HASH) return bad("Admin password not configured on the server", 500);
    if (!(await verifyPassword(String(password || ""), env.ADMIN_PASSWORD_HASH))) return bad("Wrong password", 401);
    const token = b64(crypto.getRandomValues(new Uint8Array(32))).replace(/[+/=]/g, "");
    await env.DB.prepare("DELETE FROM sessions WHERE expires_at<?").bind(Date.now()).run();
    await env.DB.prepare("INSERT INTO sessions VALUES(?,?)").bind(await sha256(token), Date.now() + SESSION_DAYS * 864e5).run();
    await log(env, "admin login");
    return json({ ok: true }, 200, { "set-cookie": `njr_s=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}` });
  }
  if (path === "/api/admin/logout") {
    const t = cookie(req, "njr_s"); if (t) await env.DB.prepare("DELETE FROM sessions WHERE token_hash=?").bind(await sha256(t)).run();
    return json({ ok: true }, 200, { "set-cookie": "njr_s=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0" });
  }
  if (!(await isAdmin(req, env))) return bad("Not signed in", 401);
  // CSRF guard on writes: cookie is SameSite=Strict and we also require our custom header.
  if (m !== "GET" && req.headers.get("x-njr") !== "1") return bad("Forbidden", 403);
  const body = m === "GET" || path === "/api/admin/upload" ? null : await req.json().catch(() => ({}));
  const seg = path.split("/").slice(3); // e.g. ["products", id, "stock"]

  if (path === "/api/admin/me") return json({ ok: true });
  if (path === "/api/admin/data") {
    const cat = await catalog(env, true);
    const [o, oi, lg, msg, on, cu, tk, dcs, crq] = await env.DB.batch([
      env.DB.prepare("SELECT * FROM orders ORDER BY created_at DESC LIMIT 1000"),
      env.DB.prepare("SELECT * FROM order_items"),
      env.DB.prepare("SELECT * FROM activity_log ORDER BY id DESC LIMIT 60"),
      env.DB.prepare("SELECT * FROM contact_messages ORDER BY created_at DESC LIMIT 100"),
      env.DB.prepare("SELECT * FROM order_notes ORDER BY created_at"),
      env.DB.prepare("SELECT * FROM customers"),
      env.DB.prepare("SELECT * FROM tasks ORDER BY done, COALESCE(due,'9999'), created_at DESC"),
      env.DB.prepare("SELECT * FROM discount_codes ORDER BY created_at DESC"),
      env.DB.prepare("SELECT * FROM custom_requests ORDER BY created_at DESC LIMIT 300"),
    ]);
    const its = {}, nts = {}; oi.results.forEach((r) => (its[r.order_id] ||= []).push(r)); on.results.forEach((r) => (nts[r.order_id] ||= []).push(r));
    return json({ ...cat, orders: o.results.map((r) => ({ ...r, items: its[r.id] || [], notes_log: nts[r.id] || [] })), log: lg.results, messages: msg.results, customers: cu.results, tasks: tk.results, codes: dcs.results, requests: crq.results });
  }
  if (path === "/api/admin/upload" && m === "POST") {
    const type = req.headers.get("content-type") || "";
    if (!/^image\/(jpeg|png|webp|gif)$/.test(type)) return bad("Images only");
    const len = +req.headers.get("content-length") || 0; if (len > 8e6) return bad("Image too large (8MB max)");
    const key = `${str(new URL(req.url).searchParams.get("folder"), 20).replace(/[^a-z]/g, "") || "misc"}/${uid()}.${type.split("/")[1]}`;
    if (env.MEDIA) await env.MEDIA.put(key, req.body, { httpMetadata: { contentType: type, cacheControl: "public, max-age=31536000, immutable" } });
    else { // fallback until R2 is enabled: store the (already resized) image in D1
      const buf = await req.arrayBuffer(); if (buf.byteLength > 1.8e6) return bad("Image too large");
      await env.DB.prepare("INSERT INTO media(key,type,data) VALUES(?,?,?)").bind(key, type, buf).run();
    }
    return json({ url: "/media/" + key });
  }
  if (seg[0] === "products") {
    const id = seg[1];
    if (m === "POST" && !id) { // create or full update
      const pid = str(body.id, 64) || uid(), name = str(body.name, 200);
      const price = Number(body.price), qty = Math.max(0, parseInt(body.quantity) || 0);
      if (!name || !(price >= 0)) return bad("Name and price are required");
      const images = (Array.isArray(body.images) ? body.images : []).map((u) => str(u, 500)).filter((u) => u.startsWith("/media/") || u.startsWith("/assets/")).slice(0, 20);
      const cols = (Array.isArray(body.collections) ? body.collections : []).map((c) => str(c, 64)).slice(0, 50);
      const exists = await env.DB.prepare("SELECT 1 FROM products WHERE id=?").bind(pid).first();
      const stype = ["none", "shoes", "apparel"].includes(body.size_type) ? body.size_type : "none";
      const SIZES = { shoes: ["8", "8.5", "9", "9.5", "10", "10.5", "11"], apparel: ["S", "M", "L"], none: [] }[stype];
      const med = (u) => { u = str(u, 500); return u.startsWith("/media/") ? u : ""; };
      const colArr = (Array.isArray(body.colors) ? body.colors : []).slice(0, 24).map((c) => ({ name: str(c?.name, 40), hex: /^#[0-9a-f]{6}$/i.test(c?.hex) ? c.hex : "#888888", swatch: med(c?.swatch), image: med(c?.image) })).filter((c) => c.name);
      const colors = JSON.stringify(colArr), bulk = JSON.stringify(parseBulk(JSON.stringify(Array.isArray(body.bulk) ? body.bulk.slice(0, 8) : [])));
      const n0 = (v) => Math.max(0, parseInt(v) || 0);
      const sizeRows = colArr.length
        ? colArr.flatMap((c) => (SIZES.length ? SIZES : [""]).map((z) => { const k = c.name + "||" + z; return [k, n0(body.vstock?.[k])]; }))
        : SIZES.map((z) => [z, n0(body.sizes?.[z])]);
      const q2 = stype === "none" && !colArr.length ? qty : sizeRows.reduce((a, [, n]) => a + n, 0);
      const vals = [name, str(body.description, 5000), price, q2, str(body.category, 80), body.featured ? 1 : 0, body.new_arrival ? 1 : 0, body.active === false ? 0 : 1,
        Math.min(100, Math.max(0, Number(body.discount) || 0)), stype, body.keep_when_sold_out === false ? 0 : 1, Math.max(0, parseInt(body.low_stock ?? 2) || 0), colors, bulk, body.cost === "" || body.cost == null || !(Number(body.cost) >= 0) ? null : Number(body.cost)];
      const st = [exists
        ? env.DB.prepare("UPDATE products SET name=?,description=?,price=?,quantity=?,category=?,featured=?,new_arrival=?,active=?,discount=?,size_type=?,keep_when_sold_out=?,low_stock=?,colors=?,bulk=?,cost=?,updated_at=datetime('now') WHERE id=?").bind(...vals, pid)
        : env.DB.prepare("INSERT INTO products(name,description,price,quantity,category,featured,new_arrival,active,discount,size_type,keep_when_sold_out,low_stock,colors,bulk,cost,id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(...vals, pid),
        env.DB.prepare("DELETE FROM product_sizes WHERE product_id=?").bind(pid),
        ...sizeRows.map(([z, n]) => env.DB.prepare("INSERT INTO product_sizes VALUES(?,?,?)").bind(pid, z, n)),
        env.DB.prepare("DELETE FROM product_images WHERE product_id=?").bind(pid),
        env.DB.prepare("DELETE FROM product_collections WHERE product_id=?").bind(pid),
        ...images.map((u, i) => env.DB.prepare("INSERT INTO product_images VALUES(?,?,?,?)").bind(uid(), pid, u, i)),
        ...cols.map((c) => env.DB.prepare("INSERT OR IGNORE INTO product_collections SELECT ?, id FROM collections WHERE id=?").bind(pid, c)),
        env.DB.prepare("INSERT INTO activity_log(action,detail) VALUES(?,?)").bind(exists ? "listing updated" : "listing added", name)];
      await env.DB.batch(st);
      return json({ id: pid });
    }
    if (id && seg[2] === "stock" && m === "POST") {
      const st0 = await env.DB.prepare("SELECT COUNT(*) n FROM product_sizes WHERE product_id=?").bind(id).first();
      if (st0 && st0.n > 0) {
        const z = str(body.size, 60); if (!z) return bad("This listing has sizes/colors — edit stock per variant");
        if (body.set !== undefined) await env.DB.prepare("UPDATE product_sizes SET quantity=MAX(0,?) WHERE product_id=? AND size=?").bind(parseInt(body.set) || 0, id, z).run();
        else await env.DB.prepare("UPDATE product_sizes SET quantity=MAX(0,quantity+?) WHERE product_id=? AND size=?").bind(parseInt(body.delta) || 0, id, z).run();
        await env.DB.prepare("UPDATE products SET quantity=(SELECT COALESCE(SUM(quantity),0) FROM product_sizes WHERE product_id=?),updated_at=datetime('now') WHERE id=?").bind(id, id).run();
        const r = await env.DB.prepare("SELECT name,quantity FROM products WHERE id=?").bind(id).first();
        await log(env, `stock ${z} updated`, r?.name);
        return json({ quantity: r?.quantity ?? 0 });
      }
      if (body.set !== undefined) await env.DB.prepare("UPDATE products SET quantity=MAX(0,?),updated_at=datetime('now') WHERE id=?").bind(parseInt(body.set) || 0, id).run();
      else await env.DB.prepare("UPDATE products SET quantity=MAX(0,quantity+?),updated_at=datetime('now') WHERE id=?").bind(parseInt(body.delta) || 0, id).run();
      const r = await env.DB.prepare("SELECT name,quantity FROM products WHERE id=?").bind(id).first();
      await log(env, "stock → " + r?.quantity, r?.name);
      return json({ quantity: r?.quantity ?? 0 });
    }
    if (id && m === "PATCH") {
      if ("cost" in body) { const c = body.cost === "" || body.cost == null || !(Number(body.cost) >= 0) ? null : Number(body.cost); await env.DB.prepare("UPDATE products SET cost=? WHERE id=?").bind(c, id).run(); return json({ ok: true }); }
      const f = ["active", "featured", "new_arrival", "keep_when_sold_out"].filter((k) => k in body);
      if ("discount" in body) await env.DB.prepare("UPDATE products SET discount=? WHERE id=?").bind(Math.min(100, Math.max(0, Number(body.discount) || 0)), id).run();
      if ("low_stock" in body) await env.DB.prepare("UPDATE products SET low_stock=? WHERE id=?").bind(Math.max(0, parseInt(body.low_stock) || 0), id).run();
      for (const k of f) await env.DB.prepare(`UPDATE products SET ${k}=? WHERE id=?`).bind(body[k] ? 1 : 0, id).run();
      if ("price" in body && Number(body.price) >= 0) await env.DB.prepare("UPDATE products SET price=? WHERE id=?").bind(Number(body.price), id).run();
      return json({ ok: true });
    }
    if (id && m === "DELETE") {
      const r = await env.DB.prepare("SELECT name FROM products WHERE id=?").bind(id).first();
      await env.DB.batch([env.DB.prepare("DELETE FROM product_images WHERE product_id=?").bind(id), env.DB.prepare("DELETE FROM product_collections WHERE product_id=?").bind(id), env.DB.prepare("DELETE FROM products WHERE id=?").bind(id)]);
      await log(env, "listing deleted", r?.name);
      return json({ ok: true });
    }
  }
  if (seg[0] === "collections" || seg[0] === "testimonials") {
    const t = seg[0], id = seg[1];
    if (id === "reorder" && m === "POST") {
      await env.DB.batch((body.ids || []).slice(0, 500).map((x, i) => env.DB.prepare(`UPDATE ${t} SET display_order=? WHERE id=?`).bind(i, str(x, 64))));
      return json({ ok: true });
    }
    if (m === "POST" && !id) {
      if (t === "collections") {
        const cid = str(body.id, 64) || uid(), name = str(body.name, 120); if (!name) return bad("Name required");
        const cover = str(body.cover_image, 500) || null, act = body.active === false ? 0 : 1, desc = str(body.description, 1000);
        const ex = await env.DB.prepare("SELECT 1 FROM collections WHERE id=?").bind(cid).first();
        if (ex) await env.DB.prepare("UPDATE collections SET name=?,description=?,cover_image=?,active=? WHERE id=?").bind(name, desc, cover, act, cid).run();
        else await env.DB.prepare("INSERT INTO collections(id,name,description,cover_image,active,display_order) VALUES(?,?,?,?,?,(SELECT COALESCE(MAX(display_order),0)+1 FROM collections))").bind(cid, name, desc, cover, act).run();
        if (Array.isArray(body.products)) {
          const pids = body.products.map((x) => str(x, 64)).slice(0, 2000);
          await env.DB.batch([env.DB.prepare("DELETE FROM product_collections WHERE collection_id=?").bind(cid), ...pids.map((pid) => env.DB.prepare("INSERT OR IGNORE INTO product_collections SELECT id, ? FROM products WHERE id=?").bind(cid, pid))]);
        }
        await log(env, ex ? "collection updated" : "collection added", name);
        return json({ id: cid });
      }
      const url = str(body.image_url, 500); if (!url.startsWith("/media/")) return bad("Upload an image first");
      await env.DB.prepare("INSERT INTO testimonials(id,image_url,display_order) VALUES(?,?,(SELECT COALESCE(MAX(display_order),0)+1 FROM testimonials))").bind(uid(), url).run();
      await log(env, "testimonial added");
      return json({ ok: true });
    }
    if (id && m === "PATCH") { await env.DB.prepare(`UPDATE ${t} SET active=? WHERE id=?`).bind(body.active ? 1 : 0, id).run(); return json({ ok: true }); }
    if (id && m === "DELETE") { await env.DB.prepare(`DELETE FROM ${t} WHERE id=?`).bind(id).run(); await log(env, t.slice(0, -1) + " deleted"); return json({ ok: true }); }
  }
  if ((seg[0] === "messages" || seg[0] === "log") && m === "DELETE") {
    const tbl = seg[0] === "messages" ? "contact_messages" : "activity_log";
    if (seg[1] === "all") await env.DB.prepare(`DELETE FROM ${tbl}`).run();
    else await env.DB.prepare(`DELETE FROM ${tbl} WHERE id=?`).bind(seg[0] === "log" ? +seg[1] || 0 : str(seg[1], 64)).run();
    return json({ ok: true });
  }
  if (seg[0] === "orders" && m === "DELETE") {
    // delete one order (seg[1]) or every order ("all"); stock that was taken goes back first
    const ids = seg[1] === "all" ? (await env.DB.prepare("SELECT id FROM orders").all()).results.map((r) => r.id) : [seg[1]];
    if (seg[1] === "all" && body.confirm !== "DELETE") return bad("Confirmation missing");
    for (const id of ids) {
      const o = await env.DB.prepare("SELECT stock_taken, confirmation_code FROM orders WHERE id=?").bind(id).first(); if (!o) continue;
      await env.DB.batch([...(o.stock_taken ? stockStmts(env, id, "+") : []),
        env.DB.prepare("DELETE FROM order_items WHERE order_id=?").bind(id), env.DB.prepare("DELETE FROM order_notes WHERE order_id=?").bind(id),
        env.DB.prepare("DELETE FROM orders WHERE id=?").bind(id)]);
    }
    await log(env, seg[1] === "all" ? "all orders deleted" : "order deleted", seg[1] === "all" ? ids.length + " orders" : "");
    return json({ ok: true, deleted: ids.length });
  }
  if (seg[0] === "orders" && seg[1] && seg[2] === "status" && m === "POST") {
    const st = str(body.status, 20); if (!STATUSES.includes(st)) return bad("Bad status");
    return orderState(env, seg[1], { status: st });
  }
  // ---------- CRM ----------
  if (seg[0] === "orders" && seg[1] && seg[2] === "payment" && m === "POST") {
    const ps = ["unpaid", "paid", "refunded"].includes(body.payment_status) ? body.payment_status : "unpaid";
    return orderState(env, seg[1], { payment_status: ps });
  }
  if (seg[0] === "orders" && seg[1] && seg[2] === "notes" && m === "POST") {
    const t = str(body.body, 4000); if (!t) return bad("Empty note");
    await env.DB.prepare("INSERT INTO order_notes(id,order_id,body) VALUES(?,?,?)").bind(uid(), seg[1], t).run();
    return json({ ok: true });
  }
  if (seg[0] === "notes" && seg[1] && m === "DELETE") { await env.DB.prepare("DELETE FROM order_notes WHERE id=?").bind(seg[1]).run(); return json({ ok: true }); }
  if (seg[0] === "customers" && m === "POST") {
    const e = str(body.email, 200).toLowerCase(); if (!isEmail(e)) return bad("Bad email");
    await env.DB.prepare("INSERT INTO customers(email,notes,tags) VALUES(?,?,?) ON CONFLICT(email) DO UPDATE SET notes=excluded.notes, tags=excluded.tags, updated_at=datetime('now')").bind(e, str(body.notes, 5000), str(body.tags, 300)).run();
    return json({ ok: true });
  }
  if (seg[0] === "tasks") {
    if (m === "POST" && !seg[1]) {
      const id = str(body.id, 64) || uid(), title = str(body.title, 300); if (!title) return bad("Task needs a title");
      const due = /^\d{4}-\d{2}-\d{2}$/.test(body.due || "") ? body.due : null, pr = ["low", "normal", "high"].includes(body.priority) ? body.priority : "normal";
      await env.DB.prepare("INSERT INTO tasks(id,title,done,due,order_code,priority) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,done=excluded.done,due=excluded.due,order_code=excluded.order_code,priority=excluded.priority")
        .bind(id, title, body.done ? 1 : 0, due, str(body.order_code, 20).toUpperCase() || null, pr).run();
      return json({ id });
    }
    if (seg[1] && m === "DELETE") { await env.DB.prepare("DELETE FROM tasks WHERE id=?").bind(seg[1]).run(); return json({ ok: true }); }
  }
  if (seg[0] === "codes") {
    if (m === "POST") {
      const c = str(body.code, 40).toUpperCase().replace(/[^A-Z0-9_-]/g, ""); if (!c) return bad("Code required");
      const v = Number(body.value); if (!(v > 0)) return bad("Value must be above 0");
      const t = body.type === "fixed" ? "fixed" : "percent"; if (t === "percent" && v > 100) return bad("Max 100%");
      await env.DB.prepare("INSERT INTO discount_codes(code,type,value,min_subtotal,max_uses,expires,active) VALUES(?,?,?,?,?,?,?) ON CONFLICT(code) DO UPDATE SET type=excluded.type,value=excluded.value,min_subtotal=excluded.min_subtotal,max_uses=excluded.max_uses,expires=excluded.expires,active=excluded.active")
        .bind(c, t, v, Math.max(0, Number(body.min_subtotal) || 0), parseInt(body.max_uses) > 0 ? parseInt(body.max_uses) : null, /^\d{4}-\d{2}-\d{2}$/.test(body.expires || "") ? body.expires : null, body.active === false ? 0 : 1).run();
      await log(env, "discount code saved", c);
      return json({ ok: true });
    }
    if (seg[1] && m === "DELETE") { await env.DB.prepare("DELETE FROM discount_codes WHERE code=?").bind(decodeURIComponent(seg[1])).run(); return json({ ok: true }); }
  }
  if (seg[0] === "promos") {
    if (m === "POST") {
      const type = ["bxgy", "qty", "spend"].includes(body.type) ? body.type : null; if (!type) return bad("Pick a deal type");
      const n = (v) => Math.max(0, Number(v) || 0), date = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v || "") ? v : null);
      const d = { min_qty: Math.floor(n(body.min_qty)), get_qty: Math.floor(n(body.get_qty)), percent: Math.min(100, n(body.percent)), amount: n(body.amount), min_subtotal: n(body.min_subtotal) };
      if (type === "bxgy" && !(d.min_qty >= 1 && d.get_qty >= 1 && d.percent > 0)) return bad("Set buy qty, get qty and % off (100 = free)");
      if (type === "qty" && !(d.min_qty >= 1 && d.percent > 0)) return bad("Set the quantity and % off");
      if (type === "spend" && !(d.min_subtotal > 0 && (d.amount > 0 || d.percent > 0))) return bad("Set the spend amount and a $ or % off");
      const scope = ["all", "collection", "product"].includes(body.scope) ? body.scope : "all";
      const id = str(body.id, 64) || uid();
      await env.DB.prepare("INSERT INTO promos(id,name,type,min_qty,get_qty,percent,amount,min_subtotal,scope,scope_id,starts,ends,active) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,type=excluded.type,min_qty=excluded.min_qty,get_qty=excluded.get_qty,percent=excluded.percent,amount=excluded.amount,min_subtotal=excluded.min_subtotal,scope=excluded.scope,scope_id=excluded.scope_id,starts=excluded.starts,ends=excluded.ends,active=excluded.active")
        .bind(id, str(body.name, 80), type, d.min_qty, d.get_qty, d.percent, d.amount, d.min_subtotal, scope, scope === "all" ? null : str(body.scope_id, 64), date(body.starts), date(body.ends), body.active === false ? 0 : 1).run();
      await log(env, "deal saved", str(body.name, 80) || type);
      return json({ id });
    }
    if (seg[1] && m === "DELETE") { await env.DB.prepare("DELETE FROM promos WHERE id=?").bind(seg[1]).run(); return json({ ok: true }); }
  }
  if (seg[0] === "popups") {
    if (m === "POST") {
      const id = str(body.id, 64) || uid(), title = str(body.title, 120); if (!title) return bad("Title required");
      const link = str(body.cta_link, 300); if (link && !/^(#|\/|https:\/\/)/.test(link)) return bad("Link must start with #, / or https://");
      await env.DB.prepare("INSERT INTO popups(id,title,body,image,cta_text,cta_link,code,delay,active) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,body=excluded.body,image=excluded.image,cta_text=excluded.cta_text,cta_link=excluded.cta_link,code=excluded.code,delay=excluded.delay,active=excluded.active")
        .bind(id, title, str(body.body, 1000), str(body.image, 500) || null, str(body.cta_text, 60) || null, link || null, str(body.code, 40).toUpperCase() || null, Math.min(60, Math.max(0, parseInt(body.delay) || 0)), body.active ? 1 : 0).run();
      await log(env, "popup saved", title);
      return json({ id });
    }
    if (seg[1] && m === "DELETE") { await env.DB.prepare("DELETE FROM popups WHERE id=?").bind(seg[1]).run(); return json({ ok: true }); }
  }
  if (seg[0] === "requests" && seg[1]) {
    if (m === "POST") { await env.DB.prepare("UPDATE custom_requests SET status=? WHERE id=?").bind(["new", "sourcing", "quoted", "done", "declined"].includes(body.status) ? body.status : "new", seg[1]).run(); return json({ ok: true }); }
    if (m === "DELETE") { await env.DB.prepare("DELETE FROM custom_requests WHERE id=?").bind(seg[1]).run(); return json({ ok: true }); }
  }
  if (path === "/api/admin/telegram-test" && m === "POST") {
    return json(await sendTelegram(env, "✅ Test from your store — Telegram alerts are working."));
  }
  if (path === "/api/admin/settings" && m === "POST") {
    const allowed = ["about_title", "about_text", "about_image", "instagram", "shipping_cost", "contact_text", "pickup_address", "delivery_origin_ll", "delivery_tiers", "default_bulk", "home_kicker", "home_title1", "home_title2", "home_sub", "home_btn1", "home_btn2", "home_t1", "home_s1", "home_t2", "home_s2", "home_t3", "home_s3", "home_t4", "home_s4"];
    await env.DB.batch(Object.entries(body).filter(([k]) => allowed.includes(k)).map(([k, v]) => env.DB.prepare("INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(k, str(v, 5000))));
    await log(env, "settings updated");
    return json({ ok: true });
  }
  return bad("Not found", 404);
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url), path = url.pathname;
    try {
      if (path.startsWith("/media/")) {
        const k = decodeURIComponent(path.slice(7));
        if (!env.MEDIA) {
          const r = await env.DB.prepare("SELECT type,data FROM media WHERE key=?").bind(k).first();
          if (!r) return new Response("Not found", { status: 404 });
          return new Response(new Uint8Array(r.data), { headers: { "content-type": r.type, "cache-control": "public, max-age=31536000, immutable" } });
        }
        const obj = await env.MEDIA.get(k);
        if (!obj) return new Response("Not found", { status: 404 });
        const h = new Headers(); obj.writeHttpMetadata(h); h.set("etag", obj.httpEtag);
        return new Response(obj.body, { headers: h });
      }
      if (path === "/api/catalog" && req.method === "GET") return json(await catalog(env, false), 200, { "cache-control": "public, max-age=15" });
      if (path === "/api/orders" && req.method === "POST") return await placeOrder(req, env, ctx);
      if (path === "/api/my-orders" && req.method === "POST") {
        if (!(await rateLimit(env, "mine:" + (req.headers.get("cf-connecting-ip") || "x"), 30, 600))) return bad("Too many lookups — try again later", 429);
        const bd = await req.json().catch(() => ({})); const e = str(bd.email, 200).toLowerCase();
        const codes = (Array.isArray(bd.codes) ? bd.codes : []).slice(0, 50).map((c) => str(c, 20).toUpperCase()).filter(Boolean);
        if (!isEmail(e) || !codes.length) return json({ orders: [] });
        const os = await env.DB.prepare(`SELECT id,confirmation_code,customer_name,fulfillment,shipping_information,subtotal,discount,promo,promo_discount,shipping_cost,total,status,payment_status,created_at FROM orders WHERE customer_email=? AND confirmation_code IN (${codes.map(() => "?").join(",")}) ORDER BY created_at DESC`).bind(e, ...codes).all();
        if (!os.results.length) return json({ orders: [] });
        const its = await env.DB.prepare(`SELECT order_id,product_name,image_url,unit_price,quantity,size,color FROM order_items WHERE order_id IN (${os.results.map(() => "?").join(",")})`).bind(...os.results.map((o) => o.id)).all();
        return json({ orders: os.results.map(({ id, ...o }) => ({ ...o, items: its.results.filter((i) => i.order_id === id).map(({ order_id, ...i }) => i) })) });
      }
      if (path === "/api/account" || path.startsWith("/api/account/")) return await account(req, env, path);
      if (path === "/api/delivery-quote" && req.method === "POST") {
        if (!(await rateLimit(env, "dq:" + (req.headers.get("cf-connecting-ip") || "x"), 30, 600))) return bad("Too many tries — wait a few minutes", 429);
        const bd = await req.json().catch(() => ({})); const q = await deliveryQuote(env, bd.address);
        const adm = await isAdmin(req, env);
        return json(q.error ? { error: q.error, minutes: q.minutes ?? null, ...(adm ? { step: q.step, via: q.via } : {}) } : { minutes: q.minutes, fee: q.fee, traffic: q.traffic || null, ...(adm ? { via: q.via, base: q.base, from: q.from, to: q.to } : {}) });
      }
      if (path === "/api/discount" && req.method === "POST") {
        if (!(await rateLimit(env, "code:" + (req.headers.get("cf-connecting-ip") || "x"), 20, 600))) return bad("Too many tries", 429);
        const bd = await req.json().catch(() => ({})); const r = await evalCode(env, bd.code, Math.max(0, Number(bd.subtotal) || 0));
        return r.error ? bad(r.error) : json(r);
      }
      if (path === "/api/custom-request" && req.method === "POST") {
        const bd = await req.json().catch(() => ({}));
        const n = str(bd.name, 120), e = str(bd.email, 200).toLowerCase(), t = str(bd.body, 3000);
        if (!n || !isEmail(e) || t.length < 3) return bad("Add your name, a valid email and what you're looking for.");
        if (!(await rateLimit(env, "req:" + (req.headers.get("cf-connecting-ip") || "x"), 3, 600))) return bad("Too many requests — try again later.", 429);
        await env.DB.prepare("INSERT INTO custom_requests(id,name,email,body) VALUES(?,?,?,?)").bind(uid(), n, e, t).run();
        await log(env, "custom request", n);
        ctx.waitUntil(sendMail(env, `Custom order request from ${n}`, `<p><b>${esc(n)}</b> (${esc(e)})</p><p>${esc(t).replace(/\n/g, "<br>")}</p>`, e).catch(() => {}));
        return json({ ok: true });
      }
      if (path === "/api/contact" && req.method === "POST") {
        const b = await req.json().catch(() => ({}));
        const n = str(b.name, 120), e = str(b.email, 200).toLowerCase(), msg = str(b.message, 4000);
        if (!n || !isEmail(e) || msg.length < 2) return bad("Please fill in every field.");
        if (!(await rateLimit(env, "contact:" + (req.headers.get("cf-connecting-ip") || "x"), 3, 600))) return bad("Too many messages — try again later.", 429);
        await env.DB.prepare("INSERT INTO contact_messages VALUES(?,?,?,?,datetime('now'))").bind(uid(), n, e, msg).run();
        ctx.waitUntil(sendMail(env, `Message from ${n}`, `<p><b>${esc(n)}</b> (${esc(e)})</p><p>${esc(msg).replace(/\n/g, "<br>")}</p>`, e).catch(() => {}));
        return json({ ok: true });
      }
      if (path.startsWith("/api/admin/")) return await admin(req, env, path);
      if (path.startsWith("/api/")) return bad("Not found", 404);
      const file = STATIC[path === "/" ? "/index.html" : path] || STATIC[path + ".html"];
      if (!file) return new Response("Not found", { status: 404 });
      const res = new Response(file[0], { headers: { "content-type": file[1], "cache-control": file[1].startsWith("image") ? "public, max-age=86400" : "public, max-age=60" } });
      const h = new Headers(res.headers);
      h.set("x-content-type-options", "nosniff"); h.set("referrer-policy", "strict-origin-when-cross-origin"); h.set("x-frame-options", "DENY");
      return new Response(res.body, { status: res.status, headers: h });
    } catch (e) {
      console.log(e);
      return bad("Server error", 500);
    }
  },
};
