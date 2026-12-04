// Storefront: hash routes, scroll-linked hero fade, bag, checkout, testimonials marquee.
let C = { products: [], collections: [], testimonials: [], settings: {} }, loaded = false;
let bag = []; try { bag = JSON.parse(localStorage.getItem("njr_bag") || "[]"); } catch {}
const RM = matchMedia("(prefers-reduced-motion: reduce)").matches;
const P = (id) => C.products.find((p) => p.id === id);
const saveBag = () => { try { localStorage.setItem("njr_bag", JSON.stringify(bag)); } catch {} updCount(); };
const pimg = (p, i = 0) => p.images[i] || p.images[0] || "";
$("#yr").textContent = new Date().getFullYear();

// ---------- data ----------
async function loadCatalog() {
  try { C = await (await fetch("/api/catalog")).json(); loaded = true; }
  catch { C = { products: [], collections: [], testimonials: [], settings: {} }; loaded = true; toast("Couldn't load the store — refresh to try again"); }
  // drop bag lines that no longer exist / clamp to current stock
  bag = bag.filter((l) => P(l.id)).map((l) => ({ ...l, qty: Math.min(l.qty, P(l.id).quantity) })).filter((l) => l.qty > 0);
  saveBag();
  if (C.settings.instagram) $("#igLink").href = "https://instagram.com/" + encodeURIComponent(C.settings.instagram);
  route();
}

// ---------- scroll-linked background + header ----------
const bgImg = $(".bg-img"), shade = $("#bgShade"), nav = $("#nav");
let ticking = false;
function onScroll() {
  if (ticking) return; ticking = true;
  requestAnimationFrame(() => {
    const y = scrollY, h = innerHeight;
    // 0 at top → 1 once the visitor has scrolled ~one screen. Fully reversible.
    const home = location.hash.replace("#", "").replace(/^\/?/, "/") === "/" || !location.hash || /^#\/(about|contact)$/.test(location.hash);
    const t = home ? Math.min(1, Math.max(0, y / (h * 0.95))) : 1;
    const e = t * t * (3 - 2 * t); // smoothstep
    bgImg.style.opacity = String(1 - e);
    bgImg.style.filter = `grayscale(1) contrast(1.05) brightness(${1 - e * 0.6})${RM ? "" : ` blur(${(e * 3).toFixed(2)}px)`}`;
    if (!RM) bgImg.style.transform = `scale(${1 + e * 0.04})`;
    shade.style.opacity = String(1 - e * 0.2);
    nav.classList.toggle("solid", y > 40 || !home);
    ticking = false;
  });
}
addEventListener("scroll", onScroll, { passive: true }); addEventListener("resize", onScroll);

// reveal-on-scroll
const io = "IntersectionObserver" in window ? new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } }), { rootMargin: "0px 0px -8% 0px" }) : null;
const reveals = () => $$(".reveal:not(.in)").forEach((el) => (io && !RM ? io.observe(el) : el.classList.add("in")));

// mobile menu
$("#menuBtn").onclick = () => document.body.classList.toggle("menu");
$$("#links a, footer a[data-scroll]").forEach((a) => a.addEventListener("click", () => document.body.classList.remove("menu")));

// ---------- routing ----------
addEventListener("hashchange", route);
function route() {
  if (!loaded) return ($("#view").innerHTML = `<div class="page wrap"><div class="grid">${"<div><div class='skel' style='aspect-ratio:4/5'></div></div>".repeat(4)}</div></div>`);
  const h = location.hash.slice(1) || "/", [, a, b] = h.split("/");
  closeAll();
  $$("#links a").forEach((x) => x.classList.toggle("on", x.getAttribute("href") === "#/" + (a || "") && a !== undefined));
  stopMarquee();
  if (!a || a === "about" || a === "contact") { viewHome(); if (a) requestAnimationFrame(() => $("#" + a)?.scrollIntoView({ behavior: RM ? "auto" : "smooth" })); else if (!b) scrollTo(0, 0); }
  else if (a === "shop") { viewList("All products", C.products.filter((p) => true), null); scrollTo(0, 0); }
  else if (a === "collections" && !b) { viewCollections(); scrollTo(0, 0); }
  else if (a === "collection") { const c = C.collections.find((x) => x.id === b); c ? viewList(c.name, C.products.filter((p) => p.collections.includes(c.id)), c) : notFound(); scrollTo(0, 0); }
  else if (a === "product") { const p = P(b); p ? viewProduct(p) : notFound(); scrollTo(0, 0); }
  else notFound();
  onScroll(); reveals();
}
const notFound = () => ($("#view").innerHTML = `<div class="page wrap"><a class="back" href="#/">← Home</a><h2 class="sh" style="font-weight:400;font-size:40px">NOT FOUND</h2><p class="mut">This page or listing no longer exists.</p></div>`);

// ---------- components ----------
function card(p) {
  const out = p.quantity < 1;
  return `<a class="card reveal ${out ? "out" : ""}" href="#/product/${p.id}">
    <div class="im">${p.images.length ? `<img loading="lazy" src="${esc(pimg(p))}" alt="${esc(p.name)}">${p.images[1] ? `<img loading="lazy" class="alt" src="${esc(p.images[1])}" alt="">` : ""}` : ""}
      <div class="tags">${out ? '<span class="badge">Sold out</span>' : p.new_arrival ? '<span class="badge">New</span>' : ""}</div></div>
    <div class="meta"><b>${esc(p.name)}</b><span>${money(p.price)}</span></div>
    <div class="st">${out ? "Sold out" : p.quantity <= 2 ? `Only ${p.quantity} left` : "In stock"}</div></a>`;
}
const colCard = (c, i) => `<a class="col reveal" href="#/collection/${c.id}" style="transition-delay:${(i % 3) * 90}ms">
  ${c.cover_image ? `<img loading="lazy" src="${esc(c.cover_image)}" alt="">` : ""}<span class="n">${String(i + 1).padStart(2, "0")} · ${c.count} ${c.count === 1 ? "listing" : "listings"}</span>
  <div class="ci"><h3>${esc(c.name)}</h3>${c.description ? `<p>${esc(c.description)}</p>` : ""}</div></a>`;
const empty = (msg) => `<div class="empty">${msg}</div>`;

// ---------- views ----------
function viewHome() {
  const s = C.settings, live = C.products.filter((p) => p.quantity > 0);
  const feat = (C.products.filter((p) => p.featured).length ? C.products.filter((p) => p.featured) : C.products).slice(0, 8);
  const fresh = C.products.filter((p) => p.new_arrival).slice(0, 4);
  $("#view").innerHTML = `
  <section class="hero" style="padding-top:0">
    <div class="wrap">
      <div class="up mut reveal" style="margin-bottom:18px">Est. North Jersey — Authenticated resale</div>
      <h1 class="reveal">North Jersey<br><b>Resells</b></h1>
      <p class="reveal">Sneakers, streetwear and accessories. Every piece hand-checked before it ships — or pick it up locally.</p>
      <div class="row reveal"><a class="btn" href="#/shop">Shop all products</a><a class="btn ghost" href="#/collections">Collections</a></div>
    </div>
    <div class="scrollcue">SCROLL<i></i></div>
  </section>
  <div class="wrap reveal"><div class="trust">
    <div><b>Authenticated</b><span>Every item inspected</span></div>
    <div><b>${money(s.shipping_cost ?? 10)} shipping</b><span>Flat rate, US wide</span></div>
    <div><b>Free pickup</b><span>North Jersey meetups</span></div>
    <div><b>Local delivery</b><span>Arranged after order</span></div>
  </div></div>
  <section><div class="wrap">
    <div class="sh reveal"><div><div class="up">01 — Browse</div><h2 style="margin-top:12px">Collections</h2></div><a class="more" href="#/collections">View all</a></div>
    ${C.collections.length ? `<div class="cols">${C.collections.slice(0, 6).map(colCard).join("")}</div>` : empty("Collections are coming soon.")}
  </div></section>
  <section style="padding-top:0"><div class="wrap">
    <div class="sh reveal"><div><div class="up">02 — Selected</div><h2 style="margin-top:12px">${C.products.some((p) => p.featured) ? "Featured" : "Latest"}</h2></div><a class="more" href="#/shop">Shop all (${live.length})</a></div>
    ${feat.length ? `<div class="grid">${feat.map(card).join("")}</div>` : empty("New drops are on the way. Follow us on Instagram for the next release.")}
  </div></section>
  ${fresh.length ? `<section style="padding-top:0"><div class="wrap"><div class="sh reveal"><div><div class="up">03 — Just in</div><h2 style="margin-top:12px">New arrivals</h2></div></div><div class="grid">${fresh.map(card).join("")}</div></div></section>` : ""}
  ${C.testimonials.length ? `<section class="tm"><div class="wrap"><div class="sh reveal"><div><div class="up">Reviews</div><h2 style="margin-top:12px">From our buyers</h2></div>
    <div class="arr"><button onclick="nudge(-1)" aria-label="Previous">←</button><button onclick="nudge(1)" aria-label="Next">→</button></div></div></div>
    <div class="track reveal" id="track">${[...C.testimonials, ...C.testimonials].map((t) => `<div class="t"><img loading="lazy" src="${esc(t.image_url)}" alt="Customer feedback screenshot"></div>`).join("")}</div></section>` : ""}
  <section id="about"><div class="wrap about">
    <div class="pics reveal"><img loading="lazy" src="${esc(s.about_image || "/assets/img/stock.jpg")}" alt=""><img class="sub" loading="lazy" src="/assets/img/labels.jpg" alt="Shipping labels printing"></div>
    <div class="reveal"><div class="up mut">About</div><h2 style="margin-top:16px">${esc(s.about_title || "")}</h2><p>${esc(s.about_text || "")}</p>
      <div class="trust" style="grid-template-columns:1fr 1fr;margin-top:34px;border-bottom:0"><div><b>${C.products.length}</b><span>Listings</span></div><div><b>Daily</b><span>Orders shipped</span></div></div></div>
  </div></section>
  <section id="contact"><div class="wrap contact">
    <div class="reveal"><div class="up mut">Contact</div><h2 style="margin-top:16px">Let's<br>talk.</h2>
      <p class="mut" style="margin-top:22px;max-width:360px">Looking for a size, want to sell or trade, or have a question about an order? Send a message or DM <a href="https://instagram.com/${esc(s.instagram || "north_jerseyresells")}" target="_blank" rel="noopener" style="color:#fff;border-bottom:1px solid #555">@${esc(s.instagram || "north_jerseyresells")}</a>.</p></div>
    <form class="reveal" id="cForm" novalidate>
      <label>Name</label><input name="name" required maxlength="120">
      <label>Email</label><input name="email" type="email" required maxlength="200">
      <label>Message</label><textarea name="message" rows="4" required maxlength="4000"></textarea>
      <button class="btn" style="margin-top:30px">Send message</button><div class="err" id="cErr"></div>
    </form>
  </div></section>`;
  $("#cForm").onsubmit = async (e) => {
    e.preventDefault(); const f = Object.fromEntries(new FormData(e.target)), btn = e.target.querySelector("button");
    $("#cErr").textContent = "";
    if (!f.name.trim() || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email) || f.message.trim().length < 2) return ($("#cErr").textContent = "Please fill in every field with a valid email.");
    btn.disabled = true;
    try { await api("/api/contact", { method: "POST", body: JSON.stringify(f) }); e.target.reset(); toast("Message sent — we'll get back to you"); }
    catch (err) { $("#cErr").textContent = err.message; }
    btn.disabled = false;
  };
  startMarquee();
}

function viewCollections() {
  $("#view").innerHTML = `<div class="page wrap"><div class="sh reveal"><div><div class="up">Browse</div><h2 style="margin-top:12px">Collections</h2></div><a class="more" href="#/shop">All products</a></div>
    ${C.collections.length ? `<div class="cols">${C.collections.map(colCard).join("")}</div>` : empty("No collections yet.")}</div><div style="height:100px"></div>`;
}

function viewList(title, items, col) {
  const cats = [...new Set(items.map((p) => p.category).filter(Boolean))];
  $("#view").innerHTML = `<div class="page wrap">
    ${col ? `<a class="back" href="#/collections">← All collections</a>` : ""}
    <div class="sh"><div><div class="up">${col ? "Collection" : "Shop"}</div><h2 style="margin-top:12px">${esc(title)}</h2>${col?.description ? `<p class="mut" style="margin-top:14px;max-width:520px">${esc(col.description)}</p>` : ""}</div></div>
    <div class="toolbar">
      <input id="fq" placeholder="Search" style="min-width:180px">
      ${cats.length > 1 ? `<select id="fc"><option value="">All categories</option>${cats.map((c) => `<option>${esc(c)}</option>`).join("")}</select>` : ""}
      <select id="fa"><option value="">All availability</option><option value="in">In stock</option><option value="out">Sold out</option></select>
      <span class="sp"></span>
      <select id="fs"><option value="new">Newest</option><option value="lo">Price: low to high</option><option value="hi">Price: high to low</option><option value="az">A – Z</option></select>
      <span class="mut" id="fn" style="font-size:12px"></span>
    </div>
    <div class="grid" id="lg"></div><div style="height:100px"></div></div>`;
  const draw = () => {
    const q = $("#fq").value.toLowerCase().trim(), c = $("#fc")?.value || "", a = $("#fa").value, s = $("#fs").value;
    let r = items.filter((p) => (!q || (p.name + " " + p.description + " " + p.category).toLowerCase().includes(q)) && (!c || p.category === c) && (!a || (a === "in" ? p.quantity > 0 : p.quantity < 1)));
    r.sort({ new: (x, y) => (y.created_at > x.created_at ? 1 : -1), lo: (x, y) => x.price - y.price, hi: (x, y) => y.price - x.price, az: (x, y) => x.name.localeCompare(y.name) }[s]);
    $("#lg").innerHTML = r.length ? r.map(card).join("") : `<div style="grid-column:1/-1">${empty("Nothing matches. Try another search or DM us — we may have it.")}</div>`;
    $("#fn").textContent = r.length + (r.length === 1 ? " item" : " items");
    reveals();
  };
  ["fq", "fc", "fa", "fs"].forEach((id) => $("#" + id) && ($("#" + id).oninput = draw));
  draw();
}

function viewProduct(p) {
  const out = p.quantity < 1, cols = C.collections.filter((c) => p.collections.includes(c.id));
  $("#view").innerHTML = `<div class="page wrap"><a class="back" href="#/shop" onclick="if(history.length>1){history.back();return false}">← Back</a>
    <div class="pd">
      <div class="gal"><div class="main" id="gm">${p.images.length ? `<img src="${esc(pimg(p))}" alt="${esc(p.name)}">` : ""}</div>
        ${p.images.length > 1 ? `<div class="thumbs">${p.images.map((u, i) => `<img src="${esc(u)}" class="${i ? "" : "on"}" onclick="$('#gm').innerHTML='<img src=&quot;'+this.src+'&quot;>';$$('.thumbs img').forEach(x=>x.classList.remove('on'));this.classList.add('on')" alt="">`).join("")}</div>` : ""}</div>
      <div class="pinfo">
        <div class="up mut">${esc(p.category || cols[0]?.name || "Listing")}</div>
        <h1 style="margin-top:12px">${esc(p.name)}</h1>
        <div class="price">${money(p.price)}</div>
        <div class="st up" style="color:${out ? "var(--err)" : "var(--mut)"}">${out ? "Sold out" : p.quantity <= 2 ? `Only ${p.quantity} left` : `${p.quantity} in stock`}</div>
        ${p.description ? `<div class="desc">${esc(p.description)}</div>` : ""}
        ${out ? `<button class="btn" disabled style="width:100%;margin-top:18px">Sold out</button><a class="btn ghost" style="width:100%;margin-top:10px" href="https://instagram.com/${esc(C.settings.instagram || "north_jerseyresells")}" target="_blank" rel="noopener">DM for restock</a>` : `
        <label>Quantity</label><div class="qty"><button onclick="pq(-1)" aria-label="Less">−</button><input id="pq" type="number" min="1" max="${p.quantity}" value="1"><button onclick="pq(1)" aria-label="More">+</button></div>
        <div class="acts"><button class="btn ghost" onclick="addToBag('${p.id}', +$('#pq').value)">Add to bag</button><button class="btn" onclick="buyNow('${p.id}', +$('#pq').value)">Buy now</button></div>`}
        <div class="facts"><div><span class="mut">Authenticity</span><span>Inspected by hand</span></div><div><span class="mut">Shipping</span><span>${money(C.settings.shipping_cost ?? 10)} flat</span></div><div><span class="mut">Pickup / delivery</span><span>North Jersey</span></div>
        ${cols.length ? `<div><span class="mut">Collections</span><span>${cols.map((c) => `<a href="#/collection/${c.id}" style="border-bottom:1px solid #555">${esc(c.name)}</a>`).join(", ")}</span></div>` : ""}</div>
      </div></div>
    ${(() => { const rel = C.products.filter((x) => x.id !== p.id && x.quantity > 0 && x.collections.some((c) => p.collections.includes(c))).slice(0, 4); return rel.length ? `<section style="padding-bottom:40px"><div class="sh"><h2>You may also like</h2></div><div class="grid">${rel.map(card).join("")}</div></section>` : ""; })()}
    <div style="height:80px"></div></div>`;
  window.pq = (d) => { const i = $("#pq"); i.value = Math.max(1, Math.min(p.quantity, (+i.value || 1) + d)); };
}

// ---------- testimonials marquee (auto-scroll, pause on hover/touch, seamless loop, arrows, swipe) ----------
let mq = null;
function startMarquee() {
  const t = $("#track"); if (!t) return;
  let paused = false, pos = 0; const half = () => t.scrollWidth / 2;
  ["mouseenter", "touchstart", "focusin"].forEach((ev) => t.addEventListener(ev, () => (paused = true), { passive: true }));
  ["mouseleave", "touchend"].forEach((ev) => t.addEventListener(ev, () => { paused = false; pos = t.scrollLeft; }, { passive: true }));
  // drag to scroll on desktop
  let drag = null;
  t.addEventListener("pointerdown", (e) => { if (e.pointerType === "mouse") drag = { x: e.clientX, s: t.scrollLeft }; });
  addEventListener("pointermove", (e) => { if (drag) t.scrollLeft = drag.s - (e.clientX - drag.x); });
  addEventListener("pointerup", () => { if (drag) { pos = t.scrollLeft; drag = null; } });
  window.nudge = (d) => { const w = t.querySelector(".t").offsetWidth + 20; t.scrollBy({ left: d * w, behavior: "smooth" }); setTimeout(() => (pos = t.scrollLeft), 500); };
  const step = () => {
    if (!paused && !drag && !RM) { pos += 0.45; if (pos >= half()) pos -= half(); t.scrollLeft = pos; }
    else if (t.scrollLeft >= half()) { t.scrollLeft -= half(); pos = t.scrollLeft; }
    mq = requestAnimationFrame(step);
  };
  mq = requestAnimationFrame(step);
}
function stopMarquee() { if (mq) cancelAnimationFrame(mq); mq = null; }

// ---------- bag ----------
function updCount() {
  const n = bag.reduce((a, l) => a + l.qty, 0); // total individual items, not lines
  $("#bagCount").textContent = n;
}
window.addToBag = (id, qty = 1) => {
  const p = P(id); qty = Math.max(1, qty | 0);
  const l = bag.find((x) => x.id === id), have = l ? l.qty : 0;
  if (have + qty > p.quantity) { toast(have >= p.quantity ? "You already have all available stock in your bag" : `Only ${p.quantity} available`); qty = p.quantity - have; if (qty < 1) return; }
  l ? (l.qty += qty) : bag.push({ id, qty });
  saveBag(); const b = $(".bagbtn"); b.classList.remove("bump"); void b.offsetWidth; b.classList.add("bump");
  openBag();
};
window.setQty = (id, d) => { const l = bag.find((x) => x.id === id), p = P(id); if (!l) return; l.qty = Math.max(0, Math.min(p.quantity, l.qty + d)); if (d > 0 && l.qty === p.quantity) toast(`Only ${p.quantity} available`); if (!l.qty) bag = bag.filter((x) => x !== l); saveBag(); openBag(); };
window.rmLine = (id) => { bag = bag.filter((x) => x.id !== id); saveBag(); openBag(); };
const shipCost = () => Number(C.settings.shipping_cost ?? 10);
const sub = (lines) => lines.reduce((a, l) => a + P(l.id).price * l.qty, 0);
window.openBag = () => {
  const units = bag.reduce((a, l) => a + l.qty, 0);
  $("#bag").innerHTML = `<div class="dh"><h3>Bag (${units})</h3><button class="x" onclick="closeAll()" aria-label="Close">×</button></div>
    <div class="db">${bag.length ? bag.map((l) => { const p = P(l.id); return `<div class="li"><a href="#/product/${p.id}"><img src="${esc(pimg(p))}" alt=""></a>
      <div><div class="nm">${esc(p.name)}</div><div class="mut" style="font-size:12px;margin-top:3px">${money(p.price)}</div>
      <div class="qty" style="margin-top:10px"><button onclick="setQty('${p.id}',-1)">−</button><input value="${l.qty}" readonly><button onclick="setQty('${p.id}',1)">+</button></div>
      <button class="rm" onclick="rmLine('${p.id}')">Remove</button></div><div style="font-size:13px">${money(p.price * l.qty)}</div></div>`; }).join("")
      : `<div style="padding:60px 0;text-align:center"><p class="mut">Your bag is empty.</p><button class="btn ghost" style="margin-top:22px" onclick="closeAll();location.hash='#/shop'">Continue shopping</button></div>`}</div>
    ${bag.length ? `<div class="df"><div class="sum">
      <div><span>Products</span><span>${bag.length}</span></div><div><span>Items</span><span>${units}</span></div>
      <div><span>Subtotal</span><span>${money(sub(bag))}</span></div><div><span>Shipping</span><span>${money(shipCost())} or free pickup</span></div>
      <div class="tot"><span>Estimated total</span><span>${money(sub(bag) + shipCost())}</span></div></div>
      <button class="btn" style="width:100%;margin-top:18px" onclick="checkout()">Checkout</button>
      <button class="btn ghost" style="width:100%;margin-top:8px" onclick="closeAll()">Continue shopping</button></div>` : ""}`;
  $("#bag").classList.add("on"); $("#scrim").classList.add("on");
};
window.closeAll = () => { $("#bag").classList.remove("on"); $("#scrim").classList.remove("on"); $("#sheet").classList.remove("on"); document.body.style.overflow = ""; };
addEventListener("keydown", (e) => e.key === "Escape" && closeAll());

// ---------- checkout ----------
let co = null; // { lines, ful, key, step, info }
window.buyNow = (id, qty) => { const p = P(id); qty = Math.max(1, Math.min(p.quantity, qty | 0)); startCheckout([{ id, qty }], true); };
window.checkout = () => startCheckout(bag.map((l) => ({ ...l })), false);
function startCheckout(lines, direct) {
  if (!lines.length) return;
  co = { lines, direct, ful: co?.ful || "shipping", key: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random(), step: 1, info: co?.info || {} };
  $("#bag").classList.remove("on"); $("#scrim").classList.remove("on");
  document.body.style.overflow = "hidden"; $("#sheet").classList.add("on"); drawCheckout();
}
const fee = () => (co.ful === "shipping" ? shipCost() : 0);
function summary() {
  const units = co.lines.reduce((a, l) => a + l.qty, 0);
  return `<div><div class="up mut" style="margin-bottom:14px">Order summary</div>
    ${co.lines.map((l) => { const p = P(l.id); return `<div class="li" style="grid-template-columns:64px 1fr auto"><img src="${esc(pimg(p))}" style="width:64px;height:78px" alt=""><div><div class="nm">${esc(p.name)}</div><div class="mut" style="font-size:12px">${money(p.price)} × ${l.qty}</div></div><div style="font-size:13px">${money(p.price * l.qty)}</div></div>`; }).join("")}
    <div class="sum" style="margin-top:14px"><div><span>Items</span><span>${units}</span></div><div><span>Subtotal</span><span>${money(sub(co.lines))}</span></div>
    <div><span>${co.ful === "shipping" ? "Shipping" : co.ful === "pickup" ? "Pickup" : "Local delivery"}</span><span>${fee() ? money(fee()) : "Free"}</span></div>
    <div class="tot"><span>Total</span><span>${money(sub(co.lines) + fee())}</span></div></div>
    <p class="mut" style="font-size:12px;margin-top:16px;line-height:1.6">This is an order request. No payment is taken on the site — we'll contact you to arrange payment before your order ships or is handed over.</p></div>`;
}
function drawCheckout(err = "") {
  const i = co.info;
  const head = `<div class="dh" style="position:fixed;top:0;left:0;right:0;background:#000;z-index:2"><h3>${co.step === 3 ? "Order received" : "Checkout"}</h3><button class="x" onclick="closeAll()" aria-label="Close">×</button></div>`;
  if (co.step === 1) {
    $("#sheet").innerHTML = head + `<div class="wrap co"><form id="coF" novalidate>
      <div class="up mut">1 / 2 — Details</div>
      <label>Fulfillment</label><div class="opts">
        <button type="button" class="opt ${co.ful === "shipping" ? "on" : ""}" data-f="shipping"><b>Shipping</b>${money(shipCost())} flat</button>
        <button type="button" class="opt ${co.ful === "pickup" ? "on" : ""}" data-f="pickup"><b>Pickup</b>Free · North Jersey</button>
        <button type="button" class="opt ${co.ful === "delivery" ? "on" : ""}" data-f="delivery"><b>Local delivery</b>Arranged after order</button></div>
      <label>Full name</label><input name="name" value="${esc(i.name || "")}" maxlength="120" autocomplete="name">
      <label>Email</label><input name="email" type="email" value="${esc(i.email || "")}" maxlength="200" autocomplete="email">
      ${co.ful !== "pickup" ? `<label>${co.ful === "shipping" ? "Shipping address" : "Delivery address"}</label><textarea name="shipping" rows="3" maxlength="600" autocomplete="street-address" placeholder="Street, city, state, ZIP">${esc(i.shipping || "")}</textarea>` : `<p class="mut" style="font-size:13px;margin-top:16px">We'll email you to set a pickup time and spot.</p>`}
      <label>Notes (optional)</label><textarea name="notes" rows="2" maxlength="1000" placeholder="Instagram handle, size questions, preferred times…">${esc(i.notes || "")}</textarea>
      <button class="btn" style="width:100%;margin-top:26px">Review order</button><div class="err">${esc(err)}</div>
    </form>${summary()}</div>`;
    $$(".opt").forEach((b) => (b.onclick = () => { keep(); co.ful = b.dataset.f; drawCheckout(); }));
    $("#coF").onsubmit = (e) => { e.preventDefault(); keep(); const v = co.info;
      if (!v.name?.trim()) return drawCheckout("Please enter your name.");
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.email || "")) return drawCheckout("Please enter a valid email.");
      if (co.ful !== "pickup" && (v.shipping || "").trim().length < 5) return drawCheckout("Please enter your address.");
      co.step = 2; drawCheckout(); $("#sheet").scrollTop = 0; };
  } else if (co.step === 2) {
    $("#sheet").innerHTML = head + `<div class="wrap co"><div>
      <div class="up mut">2 / 2 — Confirm</div>
      <div class="facts" style="border-top:1px solid var(--line);margin-top:20px">
        ${[["Name", i.name], ["Email", i.email], ["Fulfillment", co.ful], co.ful !== "pickup" ? ["Address", i.shipping] : null, i.notes ? ["Notes", i.notes] : null].filter(Boolean).map(([k, v]) => `<div style="display:flex;justify-content:space-between;gap:20px;padding:13px 0;border-bottom:1px solid var(--line);font-size:13px"><span class="mut">${k}</span><span style="text-align:right;white-space:pre-wrap">${esc(v)}</span></div>`).join("")}</div>
      <button class="btn" id="placeBtn" style="width:100%;margin-top:26px">Place order request</button>
      <button class="btn ghost" style="width:100%;margin-top:8px" onclick="co.step=1;drawCheckout()">Edit details</button><div class="err">${esc(err)}</div>
    </div>${summary()}</div>`;
    $("#placeBtn").onclick = place;
  }
}
function keep() { const f = $("#coF"); if (!f) return; const d = Object.fromEntries(new FormData(f)); co.info = { ...co.info, ...d }; }
async function place() {
  const b = $("#placeBtn"); b.disabled = true; b.textContent = "Placing…";
  try {
    const r = await api("/api/orders", { method: "POST", body: JSON.stringify({ key: co.key, items: co.lines, customer: { ...co.info, fulfillment: co.ful } }) });
    const placed = co.lines.map((l) => ({ ...P(l.id), qty: l.qty }));
    if (!co.direct) bag = []; else bag = bag.map((l) => { const x = co.lines.find((y) => y.id === l.id); return x ? { ...l, qty: l.qty - x.qty } : l; }).filter((l) => l.qty > 0);
    saveBag(); co.step = 3;
    const total = r.total ?? sub(co.lines) + fee();
    $("#sheet").innerHTML = `<div class="dh" style="position:fixed;top:0;left:0;right:0;background:#000;z-index:2"><h3>Order received</h3><button class="x" onclick="closeAll()">×</button></div>
      <div class="wrap" style="max-width:720px;padding:120px 18px 80px">
        <div class="up mut">Thank you, ${esc(co.info.name.split(" ")[0])}</div>
        <h2 style="font-weight:400;font-size:clamp(34px,5vw,60px);letter-spacing:-.03em;text-transform:uppercase;margin-top:14px;line-height:1">Order request received</h2>
        <div class="code">${esc(r.code)}</div>
        <p class="mut" style="line-height:1.7">Keep this confirmation code. Your items are reserved and we'll email <b style="color:#fff">${esc(co.info.email)}</b> to arrange payment and ${co.ful === "shipping" ? "shipping" : co.ful === "pickup" ? "your pickup" : "delivery"}. You can also DM the code to <a style="color:#fff;border-bottom:1px solid #555" href="https://instagram.com/${esc(C.settings.instagram || "north_jerseyresells")}" target="_blank" rel="noopener">@${esc(C.settings.instagram || "north_jerseyresells")}</a>. <b style="color:#fff">Not paid yet.</b></p>
        <div style="margin-top:34px">${placed.map((p) => `<div class="li" style="grid-template-columns:64px 1fr auto"><img src="${esc(pimg(p))}" style="width:64px;height:78px" alt=""><div><div class="nm">${esc(p.name)}</div><div class="mut" style="font-size:12px">${money(p.price)} × ${p.qty}</div></div><div style="font-size:13px">${money(p.price * p.qty)}</div></div>`).join("")}</div>
        <div class="sum" style="margin-top:16px"><div><span>Subtotal</span><span>${money(r.subtotal ?? sub(co.lines))}</span></div><div><span>${co.ful === "shipping" ? "Shipping" : co.ful === "pickup" ? "Pickup" : "Delivery"}</span><span>${(r.shipping ?? fee()) ? money(r.shipping ?? fee()) : "Free"}</span></div><div class="tot"><span>Total</span><span>${money(total)}</span></div></div>
        <div class="sum" style="margin-top:26px">${[["Name", co.info.name], ["Email", co.info.email], ["Fulfillment", co.ful], co.ful !== "pickup" ? ["Address", co.info.shipping] : null].filter(Boolean).map(([k, v]) => `<div><span>${k}</span><span style="text-align:right;white-space:pre-wrap">${esc(v)}</span></div>`).join("")}</div>
        <div style="display:flex;gap:10px;margin-top:34px;flex-wrap:wrap"><button class="btn" onclick="navigator.clipboard?.writeText('${esc(r.code)}');toast('Code copied')">Copy code</button><button class="btn ghost" onclick="closeAll();location.hash='#/shop'">Continue shopping</button></div>
      </div>`;
    co.info = {}; loadCatalogQuiet();
  } catch (e) {
    loadCatalogQuiet(); drawCheckout(e.message);
  }
}
async function loadCatalogQuiet() { try { C = await (await fetch("/api/catalog", { cache: "no-store" })).json(); } catch {} }

updCount(); route(); loadCatalog();
