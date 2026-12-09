// Storefront: routes, scroll-fade hero, StockX-style sizes, bag, checkout (discount codes), my orders, popups, bag reminders.
let C = { products: [], collections: [], testimonials: [], popups: [], settings: {} }, loaded = false;
const LS = { get(k, d) { try { return JSON.parse(localStorage.getItem("njr_" + k)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem("njr_" + k, JSON.stringify(v)); } catch {} } };
let bag = LS.get("bag", []); // [{id, size, qty}]
const RM = matchMedia("(prefers-reduced-motion: reduce)").matches;
const SIZESETS = { shoes: ["8", "8.5", "9", "9.5", "10", "10.5", "11"], apparel: ["S", "M", "L"] };
const P = (id) => C.products.find((p) => p.id === id);
const sized = (p) => p && p.size_type && p.size_type !== "none";
const price = (p) => p.sale_price ?? p.price;
const lkey = (l) => l.id + "|" + (l.size || "") + "|" + (l.color || "");
const hasCol = (p) => p && p.colors && p.colors.length > 0;
const swStyle = (c) => (c.swatch ? `background:url('${esc(c.swatch)}') center/cover` : `background:${c.hex}`);
const vlabel = (p, l) => [l.color, l.size ? fullSize(p, l.size) : ""].filter(Boolean).join(" · ");
// stock for a (size, color) pick; null = any. Color variants are stored as "Color||size" keys.
const avail = (p, size = null, color = null) => {
  if (!p.colors || !p.colors.length) return sized(p) ? (size ? p.sizes[size] || 0 : p.quantity) : p.quantity;
  return Object.entries(p.sizes || {}).reduce((a, [k, n]) => { const [c, z] = k.split("||"); return a + ((!color || c === color) && (!size || z === size) ? n : 0); }, 0);
};
const WORD = { S: "Small", M: "Medium", L: "Large" };
const sizeLabel = (p, z, sex = "m") => (p.size_type === "shoes" ? (sex === "w" ? `W ${+z + 1.5}` : `M ${z}`) : WORD[z] || z);
const fullSize = (p, z) => (p.size_type === "shoes" ? `US M ${z} / W ${+z + 1.5}` : WORD[z] || z);
const saveBag = () => { LS.set("bag", bag); LS.set("bagAt", Date.now()); updCount(); };
const pimg = (p, i = 0) => p.images[i] || p.images[0] || "";
const limg = (p, l) => ((p.colors || []).find((c) => c.name === l.color)?.image) || pimg(p);
const IG = () => C.settings.instagram || "north_jerseyresells";
$("#yr").textContent = new Date().getFullYear();

// ---------- data ----------
async function loadCatalog() {
  try { C = await (await fetch("/api/catalog")).json(); }
  catch { toast("Couldn't load the store — refresh to try again"); }
  loaded = true;
  bag = bag.filter((l) => P(l.id) && (!sized(P(l.id)) || l.size) && (!hasCol(P(l.id)) || P(l.id).colors.some((c) => c.name === l.color))).map((l) => ({ ...l, qty: Math.min(l.qty, avail(P(l.id), l.size, l.color)) })).filter((l) => l.qty > 0);
  saveBag();
  if (C.settings.instagram) $("#igLink").href = "https://instagram.com/" + encodeURIComponent(IG());
  route(); schedulePopup(); scheduleNudge();
}

// ---------- scroll-linked background + header ----------
const bgImg = $(".bg-img"), shade = $("#bgShade"), nav = $("#nav");
let ticking = false;
const isHome = () => { const a = (location.hash.slice(1) || "/").split("/")[1]; return !a || ["about", "contact", "request"].includes(a); };
function onScroll() {
  if (ticking) return; ticking = true;
  requestAnimationFrame(() => {
    const y = scrollY, h = innerHeight, home = isHome();
    const t = home ? Math.min(1, Math.max(0, y / (h * 0.95))) : 1, e = t * t * (3 - 2 * t);
    bgImg.style.opacity = String(1 - e);
    bgImg.style.filter = `grayscale(1) contrast(1.05) brightness(${1 - e * 0.6})${RM ? "" : ` blur(${(e * 3).toFixed(2)}px)`}`;
    if (!RM) bgImg.style.transform = `scale(${1 + e * 0.04})`;
    shade.style.opacity = String(1 - e * 0.2);
    nav.classList.toggle("solid", y > 40 || !home);
    ticking = false;
  });
}
addEventListener("scroll", onScroll, { passive: true }); addEventListener("resize", onScroll);
const io = "IntersectionObserver" in window ? new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } }), { rootMargin: "0px 0px -8% 0px" }) : null;
const reveals = () => $$(".reveal:not(.in)").forEach((el) => (io && !RM ? io.observe(el) : el.classList.add("in")));
$("#menuBtn").onclick = () => document.body.classList.toggle("menu");
$$("#links a, footer a").forEach((a) => a.addEventListener("click", () => document.body.classList.remove("menu")));

// ---------- routing ----------
addEventListener("hashchange", route);
function route() {
  if (!loaded) return ($("#view").innerHTML = `<div class="page wrap"><div class="grid">${"<div><div class='skel' style='aspect-ratio:4/5'></div></div>".repeat(4)}</div></div>`);
  const [, a, b] = (location.hash.slice(1) || "/").split("/");
  closeAll();
  $$("#links a").forEach((x) => x.classList.toggle("on", a !== undefined && x.getAttribute("href") === "#/" + (a || "")));
  stopMarquee();
  if (!a || ["about", "contact", "request"].includes(a)) { viewHome(); if (a) requestAnimationFrame(() => $("#" + a)?.scrollIntoView({ behavior: RM ? "auto" : "smooth" })); else scrollTo(0, 0); }
  else if (a === "shop") { viewList("All products", C.products, null); scrollTo(0, 0); }
  else if (a === "collections" && !b) { viewCollections(); scrollTo(0, 0); }
  else if (a === "collection") { const c = C.collections.find((x) => x.id === b); c ? viewList(c.name, C.products.filter((p) => p.collections.includes(c.id)), c) : notFound(); scrollTo(0, 0); }
  else if (a === "product") { const p = P(b); p ? viewProduct(p) : notFound(); scrollTo(0, 0); }
  else if (a === "orders" || a === "account") { viewAccount(); scrollTo(0, 0); }
  else notFound();
  onScroll(); reveals();
}
const notFound = () => ($("#view").innerHTML = `<div class="page wrap"><a class="back" href="#/">← Home</a><h2 style="font-weight:400;font-size:40px">NOT FOUND</h2><p class="mut">This page or listing no longer exists.</p></div>`);

// ---------- components ----------
const priceHTML = (p, big) => p.discount > 0
  ? `<span class="${big ? "pbig" : ""}">${money(price(p))}</span> <s class="mut">${money(p.price)}</s> <span class="off">−${p.discount}%</span>`
  : `<span class="${big ? "pbig" : ""}">${money(p.price)}</span>`;
function stockNote(p) {
  if (p.quantity < 1) return "Sold out";
  if (p.low_stock > 0 && p.quantity <= p.low_stock) return `Only ${p.quantity} left`;
  if (sized(p)) { const n = SIZESETS[p.size_type].filter((z) => avail(p, z) > 0).length; return `${n} size${n === 1 ? "" : "s"} available`; }
  return "In stock";
}
function card(p) {
  const out = p.quantity < 1;
  return `<a class="card reveal ${out ? "out" : ""}" href="#/product/${p.id}">
    <div class="im">${p.images.length ? `<img loading="lazy" src="${esc(pimg(p))}" alt="${esc(p.name)}">${p.images[1] ? `<img loading="lazy" class="alt" src="${esc(p.images[1])}" alt="">` : ""}` : ""}
      <div class="tags">${out ? '<span class="badge">Sold out</span>' : p.discount > 0 ? `<span class="badge">−${p.discount}%</span>` : dealsOn(p).length ? `<span class="badge">Deal</span>` : (p.bulk || []).length ? `<span class="badge">Bulk deals</span>` : p.new_arrival ? '<span class="badge">New</span>' : ""}</div></div>
    ${hasCol(p) ? `<div class="dots">${p.colors.slice(0, 6).map((c) => `<i style="${swStyle(c)}" title="${esc(c.name)}" ${c.image ? `data-img="${esc(c.image)}"` : ""}></i>`).join("")}${p.colors.length > 6 ? `<span>+${p.colors.length - 6}</span>` : ""}</div>` : ""}
    <div class="cname">${esc(p.name)}</div>
    <div class="clabel">${p.discount > 0 ? "Sale price" : "Price"}</div>
    <div class="cprice">${priceHTML(p)}</div>
    <div class="st ${p.quantity > 0 && p.low_stock > 0 && p.quantity <= p.low_stock ? "lowst" : ""}">${stockNote(p)}</div></a>`;
}
const colCard = (c, i) => `<a class="col reveal" href="#/collection/${c.id}" style="transition-delay:${(i % 3) * 90}ms">
  ${c.cover_image ? `<img loading="lazy" src="${esc(c.cover_image)}" alt="">` : ""}<span class="n">${String(i + 1).padStart(2, "0")} · ${c.count} ${c.count === 1 ? "listing" : "listings"}</span>
  <div class="ci"><h3>${esc(c.name)}</h3>${c.description ? `<p>${esc(c.description)}</p>` : ""}</div></a>`;
const empty = (msg) => `<div class="empty">${msg}</div>`;

// ---------- views ----------
function viewHome() {
  const s = C.settings, live = C.products.filter((p) => p.quantity > 0);
  const feat = (C.products.some((p) => p.featured) ? C.products.filter((p) => p.featured) : C.products).slice(0, 8);
  const fresh = C.products.filter((p) => p.new_arrival).slice(0, 4);
  const onSale = C.products.filter((p) => p.discount > 0 && p.quantity > 0).slice(0, 4);
  const sec = (n, kicker, title, items, more) => items.length ? `<section style="padding-top:0"><div class="wrap"><div class="sh reveal"><div><div class="up">${n} — ${kicker}</div><h2 style="margin-top:12px">${title}</h2></div>${more || ""}</div><div class="grid">${items.map(card).join("")}</div></div></section>` : "";
  $("#view").innerHTML = `
  <section class="hero" style="padding-top:0">
    <div class="wrap">
      <div class="up mut reveal" style="margin-bottom:18px">${esc(s.home_kicker || "Est. North Jersey — Authenticated resale")}</div>
      <h1 class="reveal">${esc(s.home_title1 || "North Jersey")}<br><b>${esc(s.home_title2 || "Resells")}</b></h1>
      <p class="reveal">${esc(s.home_sub || "Hoodies, tees, joggers and everyday essentials. Every piece hand-checked — shipped, delivered, or picked up in Passaic.")}</p>
      <div class="row reveal"><a class="btn" href="#/shop">${esc(s.home_btn1 || "Shop all products")}</a><a class="btn ghost" href="#/request">${esc(s.home_btn2 || "Request an item")}</a></div>
    </div>
    <div class="scrollcue">SCROLL<i></i></div>
  </section>
  <div class="wrap reveal"><div class="trust">
    <div><b>${esc(s.home_t1 || "Authenticated")}</b><span>${esc(s.home_s1 || "Every item inspected")}</span></div>
    <div><b>${esc(s.home_t2 || "Shipping " + money(s.shipping_cost ?? 10))}</b><span>${esc(s.home_s2 || "USPS, anywhere in the US")}</span></div><div><b>${esc(s.home_t3 || "Local delivery")}</b><span>${esc(s.home_s3 || "From $" + tiers()[0][1] + " · we drive it")}</span></div>
    <div><b>${esc(s.home_t4 || "Free pickup")}</b><span>${esc(s.home_s4 || "Passaic, NJ")}</span></div>
    
  </div></div>
  <section><div class="wrap">
    <div class="sh reveal"><div><div class="up">01 — Browse</div><h2 style="margin-top:12px">Collections</h2></div><a class="more" href="#/collections">View all</a></div>
    ${C.collections.length ? `<div class="cols">${C.collections.slice(0, 6).map(colCard).join("")}</div>` : empty("Collections are coming soon.")}
  </div></section>
  ${feat.length ? sec("02", "Selected", C.products.some((p) => p.featured) ? "Featured" : "Latest", feat, `<a class="more" href="#/shop">Shop all (${live.length})</a>`) : `<section style="padding-top:0"><div class="wrap">${empty("New drops are on the way. Follow us on Instagram for the next release.")}</div></section>`}
  ${sec("03", "Price drops", "On sale", onSale)}
  ${sec("04", "Just in", "New arrivals", fresh)}
  ${C.testimonials.length ? `<section class="tm"><div class="wrap"><div class="sh reveal"><div><div class="up">Reviews</div><h2 style="margin-top:12px">From our buyers</h2></div>
    <div class="arr"><button onclick="nudge(-1)" aria-label="Previous">←</button><button onclick="nudge(1)" aria-label="Next">→</button></div></div></div>
    <div class="track reveal" id="track">${[...C.testimonials, ...C.testimonials].map((t) => `<div class="t"><img loading="lazy" src="${esc(t.image_url)}" alt="Customer feedback screenshot"></div>`).join("")}</div></section>` : ""}
  <section id="request"><div class="wrap contact">
    <div class="reveal"><div class="up mut">Custom order</div><h2 style="margin-top:16px">Can't find<br>it? Ask.</h2>
      <p class="mut" style="margin-top:22px;max-width:380px">Tell us exactly what you want — model, colorway, size, budget — and we'll source it and get back to you with a price.</p></div>
    <form class="reveal" id="rqForm" novalidate>
      <div class="g2f"><div><label>Name</label><input name="name" maxlength="120" autocomplete="name"></div><div><label>Email</label><input name="email" type="email" maxlength="200" autocomplete="email"></div></div>
      <label>What are you looking for?</label><textarea name="body" rows="5" maxlength="3000" placeholder="e.g. Jordan 4 'Black Cat', men's 10, under $400"></textarea>
      <button class="btn" style="margin-top:30px">Submit request</button><div class="err" id="rqErr"></div>
    </form>
  </div></section>
  <section id="about"><div class="wrap about">
    <div class="pics reveal"><img loading="lazy" src="${esc(s.about_image || "/assets/img/stock.jpg")}" alt=""><img class="sub" loading="lazy" src="/assets/img/labels.jpg" alt="Shipping labels printing"></div>
    <div class="reveal"><div class="up mut">About</div><h2 style="margin-top:16px">${esc(s.about_title || "")}</h2><p>${esc(s.about_text || "")}</p>
      <div class="trust" style="grid-template-columns:1fr 1fr;margin-top:34px;border-bottom:0"><div><b>${C.products.length}</b><span>Listings</span></div><div><b>Daily</b><span>Orders out</span></div></div></div>
  </div></section>
  <section id="contact"><div class="wrap contact">
    <div class="reveal"><div class="up mut">Contact</div><h2 style="margin-top:16px">Let's<br>talk.</h2>
      <p class="mut" style="margin-top:22px;max-width:360px">Questions about an order, selling or trading? Send a message or DM <a href="https://instagram.com/${esc(IG())}" target="_blank" rel="noopener" style="color:#fff;border-bottom:1px solid #555">@${esc(IG())}</a>.</p></div>
    <form class="reveal" id="cForm" novalidate>
      <label>Name</label><input name="name" maxlength="120">
      <label>Email</label><input name="email" type="email" maxlength="200">
      <label>Message</label><textarea name="message" rows="4" maxlength="4000"></textarea>
      <button class="btn" style="margin-top:30px">Send message</button><div class="err" id="cErr"></div>
    </form>
  </div></section>`;
  const prof = LS.get("profile", {});
  if (prof.name) { $("#rqForm").name.value = prof.name; $("#rqForm").email.value = prof.email || ""; }
  formHandler("#rqForm", "#rqErr", "/api/custom-request", (f) => f.name.trim() && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email) && f.body.trim().length > 2, "Request sent — we'll email you once we find it");
  formHandler("#cForm", "#cErr", "/api/contact", (f) => f.name.trim() && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email) && f.message.trim().length > 1, "Message sent — we'll get back to you");
  startMarquee();
}
function formHandler(sel, errSel, url, valid, ok) {
  $(sel).onsubmit = async (e) => {
    e.preventDefault(); const f = Object.fromEntries(new FormData(e.target)), btn = e.target.querySelector("button");
    $(errSel).textContent = "";
    if (!valid(f)) return ($(errSel).textContent = "Please fill in every field with a valid email.");
    btn.disabled = true;
    try { await api(url, { method: "POST", body: JSON.stringify(f) }); e.target.reset(); toast(ok); } catch (err) { $(errSel).textContent = err.message; }
    btn.disabled = false;
  };
}

function viewCollections() {
  $("#view").innerHTML = `<div class="page wrap"><div class="sh reveal"><div><div class="up">Browse</div><h2 style="margin-top:12px">Collections</h2></div><a class="more" href="#/shop">All products</a></div>
    ${C.collections.length ? `<div class="cols">${C.collections.map(colCard).join("")}</div>` : empty("No collections yet.")}</div><div style="height:100px"></div>`;
}

function viewList(title, items, col) {
  const cats = [...new Set(items.map((p) => p.category).filter(Boolean))];
  const hasShoes = items.some((p) => p.size_type === "shoes"), hasApp = items.some((p) => p.size_type === "apparel");
  $("#view").innerHTML = `<div class="page wrap">
    ${col ? `<a class="back" href="#/collections">← All collections</a>` : ""}
    <div class="sh"><div><div class="up">${col ? "Collection" : "Shop"}</div><h2 style="margin-top:12px">${esc(title)}</h2>${col?.description ? `<p class="mut" style="margin-top:14px;max-width:520px">${esc(col.description)}</p>` : ""}</div></div>
    <div class="toolbar">
      <input id="fq" placeholder="Search" style="min-width:180px">
      ${cats.length > 1 ? `<select id="fc"><option value="">All categories</option>${cats.map((c) => `<option>${esc(c)}</option>`).join("")}</select>` : ""}
      ${hasShoes || hasApp ? `<select id="fz"><option value="">All sizes</option>${hasShoes ? SIZESETS.shoes.map((z) => `<option value="${z}">US M ${z} / W ${+z + 1.5}</option>`).join("") : ""}${hasApp ? SIZESETS.apparel.map((z) => `<option value="${z}">${WORD[z]}</option>`).join("") : ""}</select>` : ""}
      <select id="fa"><option value="">All availability</option><option value="in">In stock</option><option value="sale">On sale</option><option value="out">Sold out</option></select>
      <span class="sp"></span>
      <select id="fs"><option value="new">Newest</option><option value="lo">Price: low to high</option><option value="hi">Price: high to low</option><option value="az">A – Z</option></select>
      <span class="mut" id="fn" style="font-size:12px"></span>
    </div>
    <div class="grid" id="lg"></div><div style="height:100px"></div></div>`;
  const draw = () => {
    const q = $("#fq").value.toLowerCase().trim(), c = $("#fc")?.value || "", z = $("#fz")?.value || "", a = $("#fa").value, s = $("#fs").value;
    let r = items.filter((p) => (!q || (p.name + " " + p.description + " " + p.category).toLowerCase().includes(q)) && (!c || p.category === c)
      && (!z || avail(p, z) > 0) && (!a || (a === "in" ? p.quantity > 0 : a === "sale" ? p.discount > 0 : p.quantity < 1)));
    r.sort({ new: (x, y) => (y.created_at > x.created_at ? 1 : -1), lo: (x, y) => price(x) - price(y), hi: (x, y) => price(y) - price(x), az: (x, y) => x.name.localeCompare(y.name) }[s]);
    $("#lg").innerHTML = r.length ? r.map(card).join("") : `<div style="grid-column:1/-1">${empty("Nothing matches. Try another search — or <a href='#/request' style='color:#fff;border-bottom:1px solid #555'>request it</a>.")}</div>`;
    $("#fn").textContent = r.length + (r.length === 1 ? " item" : " items");
    reveals();
  };
  ["fq", "fc", "fz", "fa", "fs"].forEach((id) => $("#" + id) && ($("#" + id).oninput = draw));
  draw();
}

// StockX-style product page
let sel = { size: null, sex: "m" };
function viewProduct(p) {
  sel = { size: null, sex: LS.get("sex", "m"), color: hasCol(p) && p.colors.length === 1 ? p.colors[0].name : null }; window.sel = sel;
  const out = p.quantity < 1, cols = C.collections.filter((c) => p.collections.includes(c.id));
  $("#view").innerHTML = `<div class="page wrap"><a class="back" href="#/shop" onclick="if(history.length>1){history.back();return false}">← Back</a>
    <div class="pd">
      <div class="gal"><div class="main" id="gm">${p.images.length ? `<img src="${esc(pimg(p))}" alt="${esc(p.name)}">` : ""}</div>
        ${p.images.length > 1 ? `<div class="thumbs">${p.images.map((u, i) => `<img src="${esc(u)}" class="${i ? "" : "on"}" data-i="${i}" alt="">`).join("")}</div>` : ""}</div>
      <div class="pinfo">
        <div class="up mut">${esc(p.category || cols[0]?.name || "Listing")}</div>
        <h1 style="margin-top:12px">${esc(p.name)}</h1>
        <div class="row" style="gap:10px;margin-top:12px"><span class="vchip">✓ Verified authentic</span>${p.new_arrival ? '<span class="vchip">New arrival</span>' : ""}</div>
        <div id="buybox"></div>
        ${p.description ? `<div class="desc">${esc(p.description)}</div>` : ""}
        <div class="facts"><div><span class="mut">Condition</span><span>Inspected by hand</span></div><div><span class="mut">Shipping</span><span>${money(C.settings.shipping_cost ?? 10)} · USPS</span></div><div><span class="mut">Local delivery</span><span>${tierText()}</span></div><div><span class="mut">Pickup</span><span>Free · Passaic, NJ</span></div>
        ${sized(p) ? `<div><span class="mut">Sizing</span><span>${p.size_type === "shoes" ? "US men's · women's = +1.5" : "Small / Medium / Large"}</span></div>` : ""}
        ${cols.length ? `<div><span class="mut">Collections</span><span>${cols.map((c) => `<a href="#/collection/${c.id}" style="border-bottom:1px solid #555">${esc(c.name)}</a>`).join(", ")}</span></div>` : ""}</div>
      </div></div>
    ${(() => { const rel = C.products.filter((x) => x.id !== p.id && x.quantity > 0 && x.collections.some((c) => p.collections.includes(c))).slice(0, 4); return rel.length ? `<section style="padding-bottom:40px"><div class="sh"><h2>You may also like</h2></div><div class="grid">${rel.map(card).join("")}</div></section>` : ""; })()}
    <div style="height:80px"></div></div>`;
  $$(".thumbs img").forEach((t) => (t.onclick = () => { $("#gm").innerHTML = `<img src="${t.src}" alt="">`; $$(".thumbs img").forEach((x) => x.classList.toggle("on", x === t)); }));
  drawBuy(p, out);
}
function showImg(u) { const g = $("#gm"); if (g && u && !g.querySelector(`img[src="${CSS.escape(u)}"]`)) g.innerHTML = `<img src="${esc(u)}" alt="">`; }
function drawBuy(p, out) {
  const needC = hasCol(p) && !sel.color, cur = hasCol(p) ? p.colors.find((c) => c.name === sel.color) : null;
  const colorBox = hasCol(p) ? `<div class="szhead"><span class="up mut">Color · <span style="color:#fff">${esc(sel.color || "Select")}</span></span></div>
    <div class="colgrid">${p.colors.map((c, k) => `<button class="colsw ${sel.color === c.name ? "on" : ""} ${avail(p, null, c.name) ? "" : "soldc"}" data-k="${k}" title="${esc(c.name)}${avail(p, null, c.name) ? "" : " — sold out"}"><i style="${swStyle(c)}"></i><span>${esc(c.name)}</span></button>`).join("")}</div>` : "";
  const z = sel.size, left = sized(p) ? (z ? avail(p, z, sel.color) : 0) : avail(p, null, sel.color);
  const grid = sized(p) ? `
    <div class="szhead"><span class="up mut">Select size</span>${p.size_type === "shoes" ? `<div class="seg sm">${[["m", "Men"], ["w", "Women"]].map(([k, l]) => `<button class="${sel.sex === k ? "on" : ""}" onclick="sel.sex='${k}';LS.set('sex','${k}');drawBuy(P('${p.id}'),${out})">${l}</button>`).join("")}</div>` : ""}</div>
    <div class="szgrid ${p.size_type}">${SIZESETS[p.size_type].map((s) => { const n = avail(p, s, sel.color); return `<button class="sztile ${z === s ? "on" : ""}" ${n ? "" : "disabled"} onclick="sel.size='${s}';drawBuy(P('${p.id}'),${out})"><b>${sizeLabel(p, s, sel.sex)}</b><span>${n ? money(price(p)) : "Sold out"}</span></button>`; }).join("")}</div>` : "";
  const status = out ? `<span style="color:var(--err)">Sold out</span>` : sized(p) ? (z ? (left <= (p.low_stock || 0) ? `Only ${left} left in ${fullSize(p, z)}` : `In stock · ${fullSize(p, z)}`) : "Pick a size to see availability") : stockNote(p);
  const dls = dealsOn(p);
  const bulkBox = (p.bulk || []).length ? `<div class="bulk"><div class="up mut">Bulk pricing</div>${p.bulk.map((t) => `<div><span>${t.qty}+ pieces</span><span>${t.total > 0 ? t.qty + " for " + money(t.total) : t.percent + "% off"}</span><b>${money(tierUnit(p, t))} each</b></div>`).join("")}<p class="mut">Applied automatically in your bag. Mix and match sizes, colors and any other items with the same bulk deal — they all count toward the tier.</p></div>` : "";
  $("#buybox").innerHTML = `${dls.map(dealTag).join("")}<div class="pricebox"><div class="up mut">${p.discount > 0 ? "Sale price" : "Price"}</div><div class="price">${priceHTML(p, true)}</div><div class="st up" style="margin-top:6px">${status}</div></div>
    ${bulkBox}
    ${colorBox}
    ${out ? `<button class="btn" disabled style="width:100%;margin-top:18px">Sold out</button><a class="btn ghost" style="width:100%;margin-top:10px" href="#/request">Request this item</a>` : `${grid}
    ${!sized(p) || z ? `<label>Quantity</label><div class="qty"><button onclick="pq(-1)" aria-label="Less">−</button><input id="pq" type="number" min="1" max="${left}" value="1"><button onclick="pq(1)" aria-label="More">+</button></div>` : ""}
    <div class="acts"><button class="btn" ${(sized(p) && !z) || needC ? "disabled" : ""} onclick="buyNow('${p.id}', +($('#pq')?.value||1), sel.size, sel.color)">Buy now${(sized(p) && !z) || needC ? "" : " · " + money(price(p))}</button><button class="btn ghost" ${(sized(p) && !z) || needC ? "disabled" : ""} onclick="addToBag('${p.id}', +($('#pq')?.value||1), sel.size, sel.color)">Add to bag</button></div>${needC ? '<p class="mut" style="font-size:12px;margin-top:10px">Pick a color' + (sized(p) && !z ? " and size" : "") + " to continue.</p>" : ""}`}`;
  $$("#buybox .colsw").forEach((b) => {
    const c = p.colors[+b.dataset.k];
    b.onmouseenter = () => c.image && showImg(c.image);
    b.onmouseleave = () => showImg((cur && cur.image) || pimg(p));
    b.onclick = () => { if (!avail(p, null, c.name)) return toast(c.name + " is sold out"); sel.color = c.name; if (sel.size && !avail(p, sel.size, c.name)) sel.size = null; if (c.image) showImg(c.image); drawBuy(p, out); };
  });
  if (cur && cur.image) showImg(cur.image);
  window.pq = (d) => { const i = $("#pq"); i.value = Math.max(1, Math.min(left, (+i.value || 1) + d)); };
}
window.drawBuy = drawBuy; window.sel = sel; window.P = P; window.LS = LS;

// ---------- account ----------
let ME = null; // {account, orders}
async function loadMe() { try { ME = await (await fetch("/api/account", { cache: "no-store" })).json(); } catch { ME = { account: null }; } $("#acctLink").textContent = ME.account ? ME.account.name.split(" ")[0] : "Account"; return ME; }
const pwField = (n, ph, ac) => `<div class="pwf"><input name="${n}" type="password" placeholder="${ph}" autocomplete="${ac}" minlength="8" maxlength="200"><button type="button" class="eye" onclick="const i=this.previousElementSibling;i.type=i.type==='password'?'text':'password';this.textContent=i.type==='password'?'Show':'Hide'">Show</button></div>`;
async function viewAccount(tab) {
  $("#view").innerHTML = `<div class="page wrap" style="max-width:900px"><p class="mut">Loading…</p></div>`;
  await loadMe();
  const A = ME.account;
  if (!A) {
    const t = tab || "in";
    $("#view").innerHTML = `<div class="page wrap acct">
      <div class="sh"><div><div class="up">Account</div><h2 style="margin-top:12px">${t === "in" ? "Sign in" : "Create account"}</h2></div></div>
      <div class="acgrid"><div>
        <div class="seg" style="margin-bottom:22px"><button class="${t === "in" ? "on" : ""}" onclick="viewAccount('in')">Sign in</button><button class="${t === "up" ? "on" : ""}" onclick="viewAccount('up')">Create account</button></div>
        <form id="authF" novalidate>
          ${t === "up" ? `<label>Full name</label><input name="name" autocomplete="name" maxlength="120">` : ""}
          <label>Email</label><input name="email" type="email" autocomplete="email" maxlength="200" value="${esc(LS.get("profile", {}).email || "")}">
          <label>Password${t === "up" ? " (8+ characters)" : ""}</label>${pwField("password", "", t === "up" ? "new-password" : "current-password")}
          <button class="btn" style="width:100%;margin-top:26px">${t === "in" ? "Sign in" : "Create account"}</button><div class="err" id="authErr"></div>
        </form></div>
        <div class="acside"><div class="up mut">Why an account</div><ul><li>Every confirmation code in one place</li><li>Track pending &amp; past orders</li><li>Saved address at checkout</li></ul>
          <p class="mut" style="font-size:13px;margin-top:22px">Ordered as a guest? <a href="#" onclick="guestLookup();return false" style="color:#fff;border-bottom:1px solid #555">Look up an order with its code</a></p></div></div></div>`;
    $("#authF").onsubmit = async (e) => {
      e.preventDefault(); const f = Object.fromEntries(new FormData(e.target)), b = e.target.querySelector(".btn"); $("#authErr").textContent = ""; b.disabled = true;
      try {
        await api(t === "in" ? "/api/account/login" : "/api/account/register", { method: "POST", body: JSON.stringify(f) });
        // link this device's guest orders that match the account email
        const mine = LS.get("orders", []); for (const o of mine.filter((o) => o.email === f.email.trim().toLowerCase())) { try { await api("/api/account/claim", { method: "POST", body: JSON.stringify({ code: o.code }) }); } catch {} }
        toast(t === "in" ? "Signed in" : "Account created"); viewAccount();
      } catch (err) { $("#authErr").textContent = err.message; b.disabled = false; }
    };
    return;
  }
  const orders = ME.orders || [], open = orders.filter((o) => !["completed", "cancelled"].includes(o.status)), past = orders.filter((o) => ["completed", "cancelled"].includes(o.status));
  $("#view").innerHTML = `<div class="page wrap acct">
    <div class="sh"><div><div class="up">Account</div><h2 style="margin-top:12px">Hi, ${esc(A.name.split(" ")[0])}</h2><p class="mut" style="margin-top:10px">${esc(A.email)}</p></div><button class="btn ghost sm" onclick="signOut()">Sign out</button></div>
    <div class="seg" style="margin-bottom:26px" id="acTabs"><button class="on" data-t="orders">Orders (${orders.length})</button><button data-t="codes">Confirmation codes</button><button data-t="settings">Settings</button></div>
    <div id="acBody"></div></div>`;
  const tabs = {
    orders: () => `${open.length ? `<div class="up mut" style="margin-bottom:12px">Current · ${open.length}</div>${open.map(orderCard).join("")}` : ""}
      ${past.length ? `<div class="up mut" style="margin:30px 0 12px">Past · ${past.length}</div>${past.map(orderCard).join("")}` : ""}
      ${orders.length ? "" : empty("No orders yet. Orders you place while signed in show up here.")}${claimForm()}`,
    codes: () => orders.length ? `<div class="tbl2">${orders.map((o) => `<div class="crow"><b>${esc(o.confirmation_code)}</b><span class="mut">${new Date(o.created_at.replace(" ", "T") + "Z").toLocaleDateString()}</span><span class="badge">${o.status === "cancelled" ? "Cancelled" : STEPL[STEP.indexOf(o.status)] || o.status}</span><span>${money(o.total)}</span><button class="btn ghost sm" onclick="navigator.clipboard?.writeText('${esc(o.confirmation_code)}');toast('Copied')">Copy</button></div>`).join("")}</div>${claimForm()}` : empty("No confirmation codes yet.") + claimForm(),
    settings: () => `<div class="acgrid"><form id="profF"><div class="up mut">Profile</div>
        <label>Name</label><input name="name" value="${esc(A.name)}" maxlength="120">
        <label>Name on your Zelle account</label><input name="zelle_name" value="${esc(A.zelle_name || "")}" maxlength="120" placeholder="Exactly as it shows on Zelle">
        <p class="mut" style="font-size:12px;margin-top:6px">Filled in at checkout so we can match your payments.</p>
        <label>Saved address (used at checkout)</label><textarea name="address" rows="3" maxlength="600">${esc(A.address || "")}</textarea>
        <button class="btn" style="margin-top:20px">Save</button></form>
      <form id="pwF"><div class="up mut">Change password</div>
        <label>Current password</label>${pwField("current", "", "current-password")}
        <label>New password (8+ characters)</label>${pwField("next", "", "new-password")}
        <label>Repeat new password</label>${pwField("again", "", "new-password")}
        <button class="btn" style="margin-top:20px">Update password</button><div class="err" id="pwErr"></div></form></div>`,
  };
  const show = (k) => {
    $$("#acTabs button").forEach((b) => b.classList.toggle("on", b.dataset.t === k)); $("#acBody").innerHTML = tabs[k]();
    $("#claimF") && ($("#claimF").onsubmit = async (e) => { e.preventDefault(); try { await api("/api/account/claim", { method: "POST", body: JSON.stringify({ code: e.target.code.value }) }); toast("Order added"); viewAccount(); } catch (err) { toast(err.message); } });
    $("#profF") && ($("#profF").onsubmit = async (e) => { e.preventDefault(); const f = Object.fromEntries(new FormData(e.target)); try { await api("/api/account/profile", { method: "POST", body: JSON.stringify(f) }); LS.set("profile", { ...LS.get("profile", {}), name: f.name, email: A.email, address: f.address }); toast("Saved"); loadMe(); } catch (err) { toast(err.message); } });
    $("#pwF") && ($("#pwF").onsubmit = async (e) => {
      e.preventDefault(); const f = Object.fromEntries(new FormData(e.target)); $("#pwErr").textContent = "";
      if (f.next.length < 8) return ($("#pwErr").textContent = "New password needs at least 8 characters.");
      if (f.next !== f.again) return ($("#pwErr").textContent = "New passwords don't match.");
      try { await api("/api/account/password", { method: "POST", body: JSON.stringify({ current: f.current, next: f.next }) }); e.target.reset(); toast("Password updated — other devices signed out"); } catch (err) { $("#pwErr").textContent = err.message; }
    });
  };
  $$("#acTabs button").forEach((b) => (b.onclick = () => show(b.dataset.t))); show("orders");
}
const claimForm = () => `<form id="claimF" class="toolbar" style="margin-top:30px;gap:10px"><span class="mut" style="font-size:13px">Ordered before signing up? Add it with its code:</span><input name="code" placeholder="NJR-XXXXXX" style="max-width:200px;text-transform:uppercase"><button class="btn ghost sm">Add order</button></form>`;
window.viewAccount = viewAccount;
window.saveReceipt = () => {
  const r = window.lastReceipt; if (!r) return;
  const t = ["NORTH JERSEY RESELLS — ORDER RECEIPT", "", "Confirmation code: " + r.code, "Name: " + r.name, "Email: " + r.email, "Method: " + r.method, "", ...r.items.map((x) => `${x.qty} x ${x.name}${x.label ? " (" + x.label + ")" : ""} — $${(x.price * x.qty).toFixed(2)}`), "", "Total: $" + Number(r.total).toFixed(2), "", "Pay by Zelle — make sure the name says Jack.", "Keep this code to check your order."].join("\n");
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([t], { type: "text/plain" })); a.download = "order-" + r.code + ".txt"; document.body.appendChild(a); a.click(); a.remove();
  toast("Receipt saved");
};
const savedCodes = () => { const l = LS.get("orders", []); return l.length ? `<div class="up mut" style="margin-top:26px">Saved codes on this device</div>${l.map((o) => `<div style="display:flex;justify-content:space-between;gap:10px;padding:8px 0;border-bottom:1px solid #222"><b>${esc(o.code)}</b><span class="mut">${o.total != null ? money(o.total) : ""}</span></div>`).join("")}` : ""; };
window.signOut = async () => { try { await api("/api/account/logout", { method: "POST" }); } catch {} ME = { account: null }; $("#acctLink").textContent = "Account"; toast("Signed out"); if (!$("#sheet").classList.contains("on")) viewAccount(); };
window.guestLookup = () => viewOrders();

// ---------- guest order lookup ----------
async function viewOrders() {
  const prof = LS.get("profile", {}), mine = LS.get("orders", []);
  $("#view").innerHTML = `<div class="page wrap" style="max-width:900px"><div class="sh"><div><div class="up">Account</div><h2 style="margin-top:12px">My orders</h2></div></div>
    <form id="lookF" class="toolbar" style="gap:10px"><input name="email" type="email" placeholder="Email used at checkout" value="${esc(prof.email || "")}" style="flex:1;min-width:200px"><input name="code" placeholder="Add an order code (NJR-…)" style="flex:1;min-width:180px"><button class="btn sm">Look up</button></form>
    <div id="myo">${mine.length ? '<p class="mut">Loading…</p>' : empty("No orders on this device yet. Enter your email and an order code to look one up.")}</div></div>`;
  const load = async (email, codes) => {
    if (!email || !codes.length) return;
    try {
      const r = await api("/api/my-orders", { method: "POST", body: JSON.stringify({ email, codes }) });
      $("#myo").innerHTML = r.orders.length ? r.orders.map(orderCard).join("") : empty("No orders found for that email and code.");
    } catch (e) { $("#myo").innerHTML = empty(e.message); }
  };
  $("#lookF").onsubmit = (e) => {
    e.preventDefault(); const em = e.target.email.value.trim().toLowerCase(), c = e.target.code.value.trim().toUpperCase();
    const list = LS.get("orders", []); if (c && !list.some((o) => o.code === c)) list.unshift({ code: c, email: em }); LS.set("orders", list);
    load(em, list.filter((o) => o.email === em).map((o) => o.code));
  };
  const em = prof.email || mine[0]?.email; if (em) load(em, mine.filter((o) => o.email === em).map((o) => o.code));
}
const STEP = ["pending", "confirmed", "processing", "shipped", "completed"], STEPL = ["Placed", "Confirmed", "Packing", "On the way", "Done"];
function orderCard(o) {
  const i = STEP.indexOf(o.status), cancelled = o.status === "cancelled";
  return `<div class="ocard2"><div class="row" style="justify-content:space-between"><div><b style="letter-spacing:.08em">${esc(o.confirmation_code)}</b> <span class="mut" style="font-size:12px">· ${new Date(o.created_at.replace(" ", "T") + "Z").toLocaleDateString()}</span></div>
    <div><span class="badge ${o.payment_status === "paid" ? "w" : ""}">${o.payment_status}</span> <span class="badge">${cancelled ? "Cancelled" : STEPL[i] || o.status}</span></div></div>
    ${cancelled ? "" : `<div class="steps">${STEPL.map((l, k) => `<div class="${k <= i ? "on" : ""}"><i></i><span>${o.fulfillment !== "delivery" && o.fulfillment !== "shipping" && k === 3 ? "Ready" : l}</span></div>`).join("")}</div>`}
    ${o.payment_status === "unpaid" && o.status !== "cancelled" ? `${o.payment_method === "cash" ? `<p class="mut" style="font-size:13px;margin-top:10px">Paying cash at pickup — give your confirmation code.</p>` : `<details class="paydet"><summary>Pay with Zelle</summary>${zelleBox(o.confirmation_code, o.total)}</details>`}` : ""}
    ${o.items.map((it) => `<div class="li" style="grid-template-columns:56px 1fr auto;padding:10px 0"><img src="${esc(it.image_url || "")}" style="width:56px;height:68px" alt=""><div><div class="nm">${esc(it.product_name)}</div><div class="mut" style="font-size:12px">${it.color ? esc(it.color) + " · " : ""}${it.size ? "Size " + esc(it.size) + " · " : ""}${money(it.unit_price)} × ${it.quantity}</div></div><div style="font-size:13px">${money(it.unit_price * it.quantity)}</div></div>`).join("")}
    <div class="sum" style="margin-top:10px">${o.promo_discount ? `<div><span>Deal · ${esc(o.promo || "")}</span><span>−${money(o.promo_discount)}</span></div>` : ""}${o.discount ? `<div><span>Discount</span><span>−${money(o.discount)}</span></div>` : ""}<div><span>${fulName(o.fulfillment)}</span><span>${o.shipping_cost ? money(o.shipping_cost) : "Free"}</span></div><div class="tot"><span>Total</span><span>${money(o.total)}</span></div></div></div>`;
}
const zelleBox = (code, total) => `<div class="zelle"><img src="/assets/img/zelle.png" alt="Zelle QR code">
  <div><div class="up mut">Pay with Zelle</div><b class="zt">${total != null ? money(total) : ""}</b>
  <ol><li>Scan the QR in your bank app</li><li><b>Make sure the name says Jack</b> before you send</li><li>Put <b>${esc(code)}</b> in the memo</li></ol>
  <p class="mut">We confirm your order once payment comes through.</p></div></div>`;
const fulName = (f) => ({ delivery: "Local delivery", shipping: "Shipping (USPS)", pickup: "Pickup", meetup: "Meetup" }[f] || f);
const PICKUP = () => C.settings.pickup_address || "Myrtle Ave & Monroe St, Passaic, NJ";

// ---------- testimonials marquee ----------
let mq = null;
function startMarquee() {
  const t = $("#track"); if (!t) return;
  let paused = false, pos = 0, drag = null; const half = () => t.scrollWidth / 2;
  ["mouseenter", "touchstart", "focusin"].forEach((ev) => t.addEventListener(ev, () => (paused = true), { passive: true }));
  ["mouseleave", "touchend"].forEach((ev) => t.addEventListener(ev, () => { paused = false; pos = t.scrollLeft; }, { passive: true }));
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
function updCount() { $("#bagCount").textContent = bag.reduce((a, l) => a + l.qty, 0); }
window.addToBag = (id, qty = 1, size = null, color = null) => {
  const p = P(id); qty = Math.max(1, qty | 0);
  if (sized(p) && !size) return toast("Pick a size first");
  if (hasCol(p) && !color) return toast("Pick a color first");
  const max = avail(p, size, color), k0 = lkey({ id, size, color }), l = bag.find((x) => lkey(x) === k0), have = l ? l.qty : 0;
  if (have + qty > max) { toast(have >= max ? "You already have all available stock in your bag" : `Only ${max} available`); qty = max - have; if (qty < 1) return; }
  l ? (l.qty += qty) : bag.push({ id, size: size || null, color: color || null, qty });
  saveBag(); const b = $(".bagbtn"); b.classList.remove("bump"); void b.offsetWidth; b.classList.add("bump");
  openBag();
};
window.setQty = (k, d) => { const l = bag.find((x) => lkey(x) === k); if (!l) return; const max = avail(P(l.id), l.size, l.color); l.qty = Math.max(0, Math.min(max, l.qty + d)); if (d > 0 && l.qty === max) toast(`Only ${max} available`); if (!l.qty) bag = bag.filter((x) => x !== l); saveBag(); openBag(); };
window.rmLine = (k) => { bag = bag.filter((x) => lkey(x) !== k); saveBag(); openBag(); };
const fee = (ful) => (ful === "shipping" ? Number(C.settings.shipping_cost ?? 10) : ful === "delivery" ? (co && co.quote && co.quote.fee) || 0 : 0);
const tiers = () => { try { const t = JSON.parse(C.settings.delivery_tiers || "null"); if (Array.isArray(t) && t.length) return t; } catch {} return [[10, 5], [20, 10], [30, 15]]; };
const tierText = () => tiers().map(([m, f], i, a) => `${i ? a[i - 1][0] + 1 : 0}–${m} min $${f}`).join(" · ");
// bulk tiers: the item's total qty across the bag picks the tier
const bulkTier = (p, q) => (p.bulk || []).reduce((a, t) => (q >= t.qty ? t : a), null);
const tierUnit = (p, t) => Math.round(Math.min(price(p), t.total > 0 ? t.total / t.qty : price(p) * (100 - t.percent) / 100) * 100) / 100;
const unit = (lines, l) => { const p = P(l.id), t = bulkTier(p, lines.filter((x) => JSON.stringify(P(x.id).bulk) === JSON.stringify(p.bulk)).reduce((a, x) => a + x.qty, 0)); return t ? tierUnit(p, t) : price(p); };
const sub = (lines) => lines.reduce((a, l) => a + unit(lines, l) * l.qty, 0);
const TODAY = () => new Date().toISOString().slice(0, 10);
const dealFor = (lines) => bestDeal(C.deals, lines.map((l) => ({ pid: l.id, price: unit(lines, l), qty: l.qty, collections: P(l.id).collections })), TODAY());
const dealsOn = (p) => (C.deals || []).filter((d) => dealLive(d, TODAY()) && dealFits(d, { pid: p.id, collections: p.collections }));
const dealTag = (d) => `<div class="deal"><b>Deal</b>${esc(d.name && d.name !== dealLabel(d) ? d.name + " — " + dealLabel(d) : dealLabel(d))}${d.ends ? `<span>Ends ${esc(d.ends)}</span>` : ""}</div>`;
const lineHTML = (l, editable, all = bag) => { const p = P(l.id), k = lkey(l), u = unit(all, l), bp = u < price(p); return `<div class="li"><a href="#/product/${p.id}"><img src="${esc(limg(p, l))}" alt=""></a>
  <div><div class="nm">${esc(p.name)}</div><div class="mut" style="font-size:12px;margin-top:3px">${vlabel(p, l) ? esc(vlabel(p, l)) + " · " : ""}${money(u)}${bp ? ` <s class="mut">${money(price(p))}</s> <span class="off">Bulk price</span>` : ""}</div>
  ${editable ? `<div class="qty" style="margin-top:10px"><button onclick="setQty('${k}',-1)">−</button><input value="${l.qty}" readonly><button onclick="setQty('${k}',1)">+</button></div><button class="rm" onclick="rmLine('${k}')">Remove</button>` : `<div class="mut" style="font-size:12px">Qty ${l.qty}</div>`}</div>
  <div style="font-size:13px">${money(u * l.qty)}</div></div>`; };
window.openBag = () => {
  const units = bag.reduce((a, l) => a + l.qty, 0);
  $("#bag").innerHTML = `<div class="dh"><h3>Bag (${units})</h3><button class="x" onclick="closeAll()" aria-label="Close">×</button></div>
    <div class="db">${bag.length ? bag.map((l) => lineHTML(l, true)).join("") : `<div style="padding:60px 0;text-align:center"><p class="mut">Your bag is empty.</p><button class="btn ghost" style="margin-top:22px" onclick="closeAll();location.hash='#/shop'">Continue shopping</button></div>`}</div>
    ${bag.length ? `<div class="df"><div class="sum">
      <div><span>Products</span><span>${bag.length}</span></div><div><span>Items</span><span>${units}</span></div>
      <div><span>Subtotal</span><span>${money(sub(bag))}</span></div>${(() => { const d = dealFor(bag); return d ? `<div><span>Deal · ${esc(d.name)}</span><span>−${money(d.amount)}</span></div>` : ""; })()}<div><span>Shipping / delivery / pickup</span><span>At checkout</span></div></div>
      <button class="btn" style="width:100%;margin-top:18px" onclick="checkout()">Checkout · ${money(sub(bag) - (dealFor(bag)?.amount || 0))}</button>
      <button class="btn ghost" style="width:100%;margin-top:8px" onclick="closeAll()">Continue shopping</button></div>` : ""}`;
  $("#bag").classList.add("on"); $("#scrim").classList.add("on");
};
window.closeAll = () => { $("#bag").classList.remove("on"); $("#scrim").classList.remove("on"); $("#sheet").classList.remove("on"); $("#pop")?.remove(); document.body.style.overflow = ""; };
addEventListener("keydown", (e) => e.key === "Escape" && closeAll());

// ---------- checkout ----------
let co = null;
window.buyNow = (id, qty, size, color) => { const p = P(id); if (sized(p) && !size) return toast("Pick a size first"); if (hasCol(p) && !color) return toast("Pick a color first"); qty = Math.max(1, Math.min(avail(p, size, color), qty | 0)); startCheckout([{ id, size: size || null, color: color || null, qty }], true); };
window.checkout = () => startCheckout(bag.map((l) => ({ ...l })), false);
function startCheckout(lines, direct) {
  if (!lines.length) return;
  const prof = { ...LS.get("profile", {}), ...(ME && ME.account ? { name: ME.account.name, email: ME.account.email, ...(ME.account.address ? { address: ME.account.address } : {}), ...(ME.account.zelle_name ? { zelle: ME.account.zelle_name } : {}) } : {}) };
  co = { lines, direct, ful: ["shipping", "delivery", "pickup"].includes(prof.ful) ? prof.ful : "shipping", key: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random(), step: 1,
    zk: /^Phone /.test(prof.zelle || "") ? "phone" : "name",
    info: { name: prof.name || "", email: prof.email || "", address: prof.address || "", spot: prof.spot || "", zelle: (prof.zelle || "").replace(/^Phone /, ""), notes: "" }, save: true, code: null, disc: 0, codeLabel: "" };
  $("#bag").classList.remove("on"); $("#scrim").classList.remove("on");
  document.body.style.overflow = "hidden"; $("#sheet").classList.add("on"); drawCheckout();
}
function summary() {
  const units = co.lines.reduce((a, l) => a + l.qty, 0), s = sub(co.lines), f = fee(co.ful), dl = dealFor(co.lines), da = dl ? dl.amount : 0;
  return `<div><div class="up mut" style="margin-bottom:14px">Order summary</div>
    ${co.lines.map((l) => lineHTML(l, false, co.lines)).join("")}
    <form id="codeF" class="row" style="flex-wrap:nowrap;margin-top:16px"><input name="c" placeholder="Discount code" value="${esc(co.code || "")}" style="text-transform:uppercase"><button class="btn ghost sm" style="white-space:nowrap">${co.code ? "Change" : "Apply"}</button></form>
    <div class="err" id="codeErr" style="min-height:0"></div>
    <div class="sum" style="margin-top:12px"><div><span>Items</span><span>${units}</span></div><div><span>Subtotal</span><span>${money(s)}</span></div>
    ${dl ? `<div><span>Deal · ${esc(dl.name)}</span><span>−${money(da)}</span></div>` : ""}
    ${co.disc ? `<div><span>Discount · ${esc(co.code)} (${esc(co.codeLabel)}) <a href="#" onclick="co.code=null;co.disc=0;drawCheckout();return false" style="border-bottom:1px solid #555">remove</a></span><span>−${money(co.disc)}</span></div>` : ""}
    <div><span>${fulName(co.ful)}${co.ful === "delivery" && co.quote?.minutes ? ` · ≈${co.quote.minutes} min` : ""}</span><span>${co.ful === "delivery" && !co.quote?.fee ? "Enter address" : f ? money(f) : "Free"}</span></div>
    <div class="tot"><span>Total</span><span>${money(Math.max(0, s - da - co.disc) + f)}</span></div></div>
    <p class="mut" style="font-size:12px;margin-top:16px;line-height:1.6">This is an order request. No payment is taken on the site — we'll reach out to arrange payment before handing it off.</p></div>`;
}
function bindCode() {
  $("#codeF").onsubmit = async (e) => {
    e.preventDefault(); keep(); const c = e.target.c.value.trim(); $("#codeErr").textContent = "";
    if (!c) { co.code = null; co.disc = 0; return drawCheckout(); }
    try { const r = await api("/api/discount", { method: "POST", body: JSON.stringify({ code: c, subtotal: sub(co.lines) - (dealFor(co.lines)?.amount || 0) }) }); co.code = r.code; co.disc = r.discount; co.codeLabel = r.label; drawCheckout(); toast("Code applied"); }
    catch (err) { $("#codeErr").textContent = err.message; }
  };
}
function drawCheckout(err = "") {
  const i = co.info;
  const head = `<div class="dh" style="position:fixed;top:0;left:0;right:0;background:#000;z-index:2"><h3>Checkout</h3><button class="x" onclick="closeAll()" aria-label="Close">×</button></div>`;
  if (co.step === 1 && !(ME && ME.account) && !co.guest) {
    const t = co.authTab || "up";
    $("#sheet").innerHTML = head + `<div class="wrap co"><div>
      <div class="up mut">Account needed</div>
      <h3 style="font-weight:400;font-size:28px;text-transform:uppercase;letter-spacing:-.02em;margin-top:12px">${t === "up" ? "Create an account" : "Sign in"} or check out as a guest</h3>
      <p class="mut" style="font-size:13px;margin-top:10px;line-height:1.6">Your bag is saved. An account keeps every confirmation code and order status in one place.</p>
      <div class="warnbox">WARNING: NOT CREATING AN ACCOUNT CAN LEAD TO CONFUSING OR LOST OF CONFIRMATION CODE</div><button type="button" class="btn ghost" style="width:100%;margin-top:10px" onclick="co.guest=true;drawCheckout()">Continue as guest</button>
      <div class="seg" style="margin:22px 0 6px"><button class="${t === "up" ? "on" : ""}" onclick="co.authTab='up';drawCheckout()">Create account</button><button class="${t === "in" ? "on" : ""}" onclick="co.authTab='in';drawCheckout()">Sign in</button></div>
      <form id="coAuth" novalidate>
        ${t === "up" ? `<label>Full name</label><input name="name" autocomplete="name" maxlength="120" value="${esc(co.info.name)}">` : ""}
        <label>Email</label><input name="email" type="email" autocomplete="email" maxlength="200" value="${esc(co.info.email)}">
        <label>Password${t === "up" ? " (8+ characters)" : ""}</label>${pwField("password", "", t === "up" ? "new-password" : "current-password")}
        <button class="btn" style="width:100%;margin-top:26px">${t === "up" ? "Create account & continue" : "Sign in & continue"}</button><div class="err">${esc(err)}</div>
      </form></div>${summary()}</div>`;
    bindCode();
    $("#coAuth").onsubmit = async (e) => {
      e.preventDefault(); const f = Object.fromEntries(new FormData(e.target)), b = e.target.querySelector(".btn"); b.disabled = true;
      try {
        await api(t === "up" ? "/api/account/register" : "/api/account/login", { method: "POST", body: JSON.stringify(f) });
        await loadMe(); const A = ME.account;
        co.info = { ...co.info, name: co.info.name || A.name, email: A.email, address: co.info.address || A.address || "", zelle: co.info.zelle || A.zelle_name || "" };
        toast(t === "up" ? "Account created" : "Signed in"); drawCheckout();
      } catch (err2) { drawCheckout(err2.message); }
    };
    return;
  }
  if (co.step === 1) {
    const addrLabel = { shipping: "Shipping address", delivery: "Delivery address", pickup: "", meetup: "Meetup spot" }[co.ful];
    const addrPh = co.ful === "meetup" ? "e.g. Willowbrook Mall entrance, Wayne — or anywhere in North Jersey" : "Street, city, state, ZIP";
    $("#sheet").innerHTML = head + `<div class="wrap co"><form id="coF" novalidate>
      <div class="up mut">1 / 2 — Details</div>
      <label>How do you want it?</label><div class="opts">
        <button type="button" class="opt ${co.ful === "shipping" ? "on" : ""}" data-f="shipping"><b>Shipping</b>${money(Number(C.settings.shipping_cost ?? 10))} · USPS, anywhere in the US</button>
        <button type="button" class="opt ${co.ful === "delivery" ? "on" : ""}" data-f="delivery"><b>Local delivery</b>$${tiers()[0][1]}–$${tiers().at(-1)[1]} · we drive it to you</button>
        <button type="button" class="opt ${co.ful === "pickup" ? "on" : ""}" data-f="pickup"><b>Pickup</b>Free · Passaic, NJ</button></div>
      <label>Full name</label><input name="name" value="${esc(i.name)}" maxlength="120" autocomplete="name">
      <label>Email</label>${ME && ME.account ? `<input name="email" type="email" value="${esc(ME.account.email)}" readonly style="opacity:.7"><p class="mut" style="font-size:12px;margin-top:6px">Signed in as ${esc(ME.account.email)} · <a href="#" onclick="signOut().then(()=>drawCheckout());return false" style="color:#fff;border-bottom:1px solid #555">not you?</a></p>` : `<input name="email" type="email" value="${esc(co.info.email)}" autocomplete="email" maxlength="200" placeholder="you@example.com"><div class="warnbox">WARNING: NOT CREATING AN ACCOUNT CAN LEAD TO CONFUSING OR LOST OF CONFIRMATION CODE</div><p class="mut" style="font-size:12px;margin-top:6px">Guest checkout · <a href="#" onclick="co.guest=false;co.authTab='in';drawCheckout();return false" style="color:#fff;border-bottom:1px solid #555">sign in instead</a></p>`}
      ${co.ful === "pickup" ? `<div class="pickbox"><span class="up mut">Pickup spot</span><b>${esc(PICKUP())}</b><a href="https://maps.google.com/?q=${encodeURIComponent(PICKUP())}" target="_blank" rel="noopener">Open in Maps ↗</a><p class="mut">We'll email you to set a pickup time.</p></div>` : `
      <label>${addrLabel}</label><textarea name="${co.ful === "meetup" ? "spot" : "address"}" rows="3" maxlength="600" ${co.ful === "meetup" ? "" : 'autocomplete="street-address"'} placeholder="${addrPh}">${esc(co.ful === "meetup" ? i.spot : i.address)}</textarea>`}
      ${co.ful === "delivery" ? `<div class="quote" id="quoteBox">${quoteHTML()}</div>` : ""}
      ${LS.get("profile", {}).address && (co.ful === "delivery" || co.ful === "shipping") ? `<p class="mut" style="font-size:12px;margin-top:6px">Using your saved address.</p>` : ""}
      ${co.ful === "pickup" ? `<label>How will you pay?</label><div class="seg" style="margin-bottom:8px"><button type="button" data-pay="zelle" class="${co.pay !== "cash" ? "on" : ""}">Zelle</button><button type="button" data-pay="cash" class="${co.pay === "cash" ? "on" : ""}">Cash at pickup</button></div>` : ""}
      ${co.ful === "pickup" && co.pay === "cash" ? `<p class="mut" style="font-size:13px;line-height:1.6;margin-top:6px">Pay in cash when you pick up. Nothing to send now — just give us your confirmation code.</p>` : `
      <label>Your Zelle — how will the payment show up?</label>
      <div class="seg zk" style="margin-bottom:8px">${[["name", "Name"], ["phone", "Phone number"]].map(([k, l]) => `<button type="button" data-zk="${k}" class="${(co.zk || "name") === k ? "on" : ""}">${l}</button>`).join("")}</div>
      ${(co.zk || "name") === "phone"
        ? `<input name="zelle" type="tel" inputmode="tel" value="${esc(i.zelle || "")}" maxlength="20" placeholder="Phone number on your Zelle, e.g. 973-555-0123" autocomplete="tel">`
        : `<input name="zelle" value="${esc(i.zelle || "")}" maxlength="120" placeholder="Name exactly as it shows on Zelle" autocomplete="off">`}
      <p class="mut" style="font-size:12px;margin-top:6px">Pay with Zelle after you order — this is how we know the money came from you.</p>`}
      <label>Notes (optional)</label><textarea name="notes" rows="2" maxlength="1000" placeholder="Instagram handle, best times, questions…">${esc(i.notes)}</textarea>
      <div class="checks" style="margin-top:14px"><label style="display:flex;gap:8px;align-items:center;text-transform:none;letter-spacing:0;font-size:13px;color:#fff;margin:0"><input type="checkbox" id="saveP" ${co.save ? "checked" : ""}>Save my details for next time</label></div>
      <button class="btn" style="width:100%;margin-top:26px">Review order</button><div class="err">${esc(err)}</div>
    </form>${summary()}</div>`;
    $$(".opt").forEach((b) => (b.onclick = () => { keep(); co.ful = b.dataset.f; drawCheckout(); if (co.ful === "delivery" && co.info.address.trim().length > 5 && co.quote?.addr !== co.info.address.trim()) getQuote(); }));
    const ta = $('#coF textarea[name=address]'); if (ta && co.ful === "delivery") ta.onchange = () => { keep(); getQuote(); };
    bindCode();
    $$("[data-pay]").forEach((b) => (b.onclick = () => { keep(); co.pay = b.dataset.pay; drawCheckout(); }));
    $$(".zk button").forEach((b) => (b.onclick = () => { keep(); if ((co.zk || "name") !== b.dataset.zk) { co.zk = b.dataset.zk; co.info.zelle = ""; } drawCheckout(); }));
    $("#coF").onsubmit = (e) => { e.preventDefault(); keep(); const v = co.info;
      if (!(co.ful === "pickup" && co.pay === "cash") && ((co.zk || "name") === "phone" ? (v.zelle || "").replace(/\D/g, "").length < 10 : (v.zelle || "").trim().length < 2)) return drawCheckout((co.zk || "name") === "phone" ? "Enter the 10-digit phone number on your Zelle." : "Add the name on your Zelle account so we can match your payment.");
      if (!v.name.trim()) return drawCheckout("Please enter your name.");
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.email)) return drawCheckout("Please enter a valid email.");
      if (co.ful !== "pickup" && (co.ful === "meetup" ? v.spot : v.address).trim().length < 3) return drawCheckout(co.ful === "meetup" ? "Please add a meetup spot." : "Please enter your address.");
      if (co.ful === "delivery" && (!co.quote?.fee || co.quote.addr !== v.address.trim())) { getQuote(true); return; }
      if (co.save) LS.set("profile", { name: v.name, email: v.email, address: v.address, zelle: ((co.zk || "name") === "phone" ? "Phone " : "") + v.zelle, ful: co.ful }); else LS.set("profile", {});
      co.step = 2; drawCheckout(); $("#sheet").scrollTop = 0; };
  } else if (co.step === 2) {
    const where = co.ful === "meetup" ? i.spot : co.ful === "pickup" ? PICKUP() : i.address;
    $("#sheet").innerHTML = head + `<div class="wrap co"><div>
      <div class="up mut">2 / 2 — Confirm</div>
      <div style="border-top:1px solid var(--line);margin-top:20px">
        ${[["Name", i.name], ["Email", i.email], ["Payment", isCash() ? "Cash at pickup" : "Zelle " + ((co.zk || "name") === "phone" ? "(phone) " : "") + i.zelle], ["Method", fulName(co.ful)], [co.ful === "meetup" ? "Meetup spot" : co.ful === "pickup" ? "Pickup spot" : "Address", where], i.notes ? ["Notes", i.notes] : null].filter(Boolean).map(([k, v]) => `<div style="display:flex;justify-content:space-between;gap:20px;padding:13px 0;border-bottom:1px solid var(--line);font-size:13px"><span class="mut">${k}</span><span style="text-align:right;white-space:pre-wrap">${esc(v)}</span></div>`).join("")}</div>
      <button class="btn" id="placeBtn" style="width:100%;margin-top:26px">Place order request</button>
      <button class="btn ghost" style="width:100%;margin-top:8px" onclick="co.step=1;drawCheckout()">Edit details</button><div class="err">${esc(err)}</div>
    </div>${summary()}</div>`;
    bindCode(); $("#placeBtn").onclick = place;
  }
}
window.drawCheckout = drawCheckout;
function quoteHTML() {
  const q = co.quote;
  if (!q) return `<span class="mut">Price depends on drive time from Passaic: ${tierText()}. Enter your address to see yours.</span>`;
  if (q.loading) return `<span class="mut">Checking drive time…</span>`;
  if (q.error) return `<span style="color:var(--err)">${esc(q.error)}</span>`;
  return `<b>${money(q.fee)}</b> local delivery · about ${q.minutes} min from Passaic${q.traffic ? ` <span class="mut">(with ${esc(q.traffic)} right now)</span>` : ""}`;
}
async function getQuote(thenNext) {
  const addr = (co.info.address || "").trim(); if (addr.length < 6) { co.quote = null; return drawCheckout(thenNext ? "Please enter your full address." : ""); }
  co.quote = { loading: true, addr }; const qb = $("#quoteBox"); if (qb) qb.innerHTML = quoteHTML();
  try { const r = await api("/api/delivery-quote", { method: "POST", body: JSON.stringify({ address: addr }) }); co.quote = { ...r, addr }; }
  catch (e) { co.quote = { error: e.message, addr }; }
  if (thenNext && co.quote.fee) { $("#coF").requestSubmit(); return; }
  drawCheckout();
}
const isCash = () => co.ful === "pickup" && co.pay === "cash";
function keep() { const f = $("#coF"); if (!f) return; const d = Object.fromEntries(new FormData(f)); co.info = { ...co.info, ...d }; co.save = $("#saveP")?.checked ?? co.save; }
async function place() {
  const b = $("#placeBtn"); b.disabled = true; b.textContent = "Placing…";
  const i = co.info, where = co.ful === "meetup" ? i.spot : co.ful === "pickup" ? "" : i.address;
  try {
    const r = await api("/api/orders", { method: "POST", body: JSON.stringify({ key: co.key, items: co.lines, discount_code: co.code, customer: { name: i.name, email: i.email, payment_method: isCash() ? "cash" : "zelle", zelle_name: isCash() ? "" : ((co.zk || "name") === "phone" ? "Phone " : "") + i.zelle.trim(), fulfillment: co.ful, shipping: where, notes: i.notes } }) });
    if (!co.direct) bag = []; else bag = bag.map((l) => { const x = co.lines.find((y) => lkey(y) === lkey(l)); return x ? { ...l, qty: l.qty - x.qty } : l; }).filter((l) => l.qty > 0);
    saveBag();
    const mine = LS.get("orders", []); mine.unshift({ code: r.code, email: i.email.toLowerCase(), total: r.total, at: new Date().toISOString() }); LS.set("orders", mine.slice(0, 50));
    window.lastReceipt = { code: r.code, total: r.total, name: i.name, email: i.email, method: fulName(co.ful), items: co.lines.map((l, k) => ({ name: P(l.id).name, label: vlabel(P(l.id), l), qty: l.qty, price: r.items?.[k]?.price ?? unit(co.lines, l) })) };
    const placed = co.lines.map((l, k) => ({ p: P(l.id), ...l, u: r.items?.[k]?.price ?? unit(co.lines, l) }));
    $("#sheet").innerHTML = `<div class="dh" style="position:fixed;top:0;left:0;right:0;background:#000;z-index:2"><h3>Order received</h3><button class="x" onclick="closeAll()">×</button></div>
      <div class="wrap" style="max-width:720px;padding:120px 18px 80px">
        <div class="up mut">Thank you, ${esc(i.name.split(" ")[0])}</div>
        <h2 style="font-weight:400;font-size:clamp(34px,5vw,60px);letter-spacing:-.03em;text-transform:uppercase;margin-top:14px;line-height:1">Order request received</h2>
        <div class="code">${esc(r.code)}</div>
        ${isCash() ? `<div class="warnbox" style="border-color:#2a2a2a;color:#fff;background:#0a0a0a;margin:0 0 22px">Paying cash at pickup — bring ${money(r.total)} and just give us this confirmation code.</div>` : zelleBox(r.code, r.total)}
        ${ME && ME.account ? "" : `<div class="warnbox">WARNING: NOT CREATING AN ACCOUNT CAN LEAD TO CONFUSING OR LOST OF CONFIRMATION CODE</div>`}<p class="mut" style="line-height:1.7">Keep this code${ME && ME.account ? ` — it's also saved under <a href="#/account" onclick="closeAll()" style="color:#fff;border-bottom:1px solid #555">My orders</a>` : " — screenshot it or write it down"}. We'll email <b style="color:#fff">${esc(i.email)}</b> to arrange payment and your ${fulName(co.ful).toLowerCase()}. Your items are confirmed once payment is received. You can also DM the code to <a style="color:#fff;border-bottom:1px solid #555" href="https://instagram.com/${esc(IG())}" target="_blank" rel="noopener">@${esc(IG())}</a>. <b style="color:#fff">Not paid yet.</b></p>
        <div style="margin-top:34px">${placed.map((x) => `<div class="li" style="grid-template-columns:64px 1fr auto"><img src="${esc(limg(x.p, x))}" style="width:64px;height:78px" alt=""><div><div class="nm">${esc(x.p.name)}</div><div class="mut" style="font-size:12px">${vlabel(x.p, x) ? esc(vlabel(x.p, x)) + " · " : ""}${money(x.u)} × ${x.qty}</div></div><div style="font-size:13px">${money(x.u * x.qty)}</div></div>`).join("")}</div>
        <div class="sum" style="margin-top:16px"><div><span>Subtotal</span><span>${money(r.subtotal)}</span></div>${r.deal_discount ? `<div><span>Deal · ${esc(r.deal)}</span><span>−${money(r.deal_discount)}</span></div>` : ""}${r.discount ? `<div><span>Discount ${esc(r.discount_code)}</span><span>−${money(r.discount)}</span></div>` : ""}<div><span>${fulName(co.ful)}</span><span>${r.shipping ? money(r.shipping) : "Free"}</span></div><div class="tot"><span>Total</span><span>${money(r.total)}</span></div></div>
        <div class="sum" style="margin-top:26px">${[["Name", i.name], ["Email", i.email], ["Payment", isCash() ? "Cash at pickup" : "Zelle " + ((co.zk || "name") === "phone" ? "(phone) " : "") + i.zelle], ["Method", fulName(co.ful)], [co.ful === "meetup" ? "Meetup spot" : co.ful === "pickup" ? "Pickup spot" : "Address", where || PICKUP()]].map(([k, v]) => `<div><span>${k}</span><span style="text-align:right;white-space:pre-wrap">${esc(v)}</span></div>`).join("")}</div>
        <div style="display:flex;gap:10px;margin-top:34px;flex-wrap:wrap"><button class="btn" onclick="navigator.clipboard?.writeText('${esc(r.code)}');toast('Code copied')">Copy code</button><button class="btn ghost" onclick="closeAll();location.hash='#/account'">${ME && ME.account ? "My orders" : "Create account to track"}</button><button class="btn ghost" onclick="closeAll();location.hash='#/shop'">Continue shopping</button></div>
      </div>`;
    loadCatalogQuiet();
  } catch (e) { await loadCatalogQuiet(); if (/sign in/i.test(e.message)) { await loadMe(); co.step = 1; } drawCheckout(e.message); }
}
async function loadCatalogQuiet() { try { C = await (await fetch("/api/catalog", { cache: "no-store" })).json(); } catch {} }

// ---------- popups (admin-made) ----------
function showModal(html) {
  if ($("#pop") || $("#sheet").classList.contains("on") || $("#bag").classList.contains("on")) return false;
  const d = document.createElement("div"); d.id = "pop"; d.className = "pop";
  d.innerHTML = `<div class="popbox">${html}<button class="x popx" aria-label="Close" onclick="$('#pop').remove()">×</button></div>`;
  d.onclick = (e) => e.target === d && d.remove();
  document.body.append(d); return true;
}
function schedulePopup() {
  const p = (C.popups || [])[0]; if (!p) return;
  let seen = false; try { seen = sessionStorage.getItem("njr_pop_" + p.id); } catch {}
  if (seen) return;
  setTimeout(() => {
    const ok = showModal(`${p.image ? `<img src="${esc(p.image)}" alt="" class="popimg">` : ""}<div class="popin"><h3>${esc(p.title)}</h3>${p.body ? `<p>${esc(p.body)}</p>` : ""}
      ${p.code ? `<button class="popcode" onclick="navigator.clipboard?.writeText('${esc(p.code)}');toast('Code copied — use it at checkout')">${esc(p.code)}<span>Tap to copy</span></button>` : ""}
      ${p.cta_text && p.cta_link ? `<a class="btn" style="width:100%;margin-top:18px" href="${esc(p.cta_link)}" ${p.cta_link.startsWith("http") ? 'target="_blank" rel="noopener"' : ""} onclick="$('#pop').remove()">${esc(p.cta_text)}</a>` : ""}</div>`);
    if (ok) try { sessionStorage.setItem("njr_pop_" + p.id, "1"); } catch {}
    else setTimeout(schedulePopup, 15000);
  }, Math.max(0, p.delay) * 1000);
}

// ---------- abandoned bag reminders ----------
let nudges = 0;
function scheduleNudge() {
  // first reminder ~45s after load if the bag has been sitting, then every ~3 min, max 3 per visit
  setTimeout(function tick() {
    const left = bag.filter((l) => P(l.id));
    if (left.length && nudges < 3 && !document.hidden) {
      const units = left.reduce((a, l) => a + l.qty, 0), p = P(left[0].id), nimg = limg(p, left[0]);
      const ok = showModal(`<div class="popin nudge"><img src="${esc(nimg)}" alt="" style="width:72px;height:88px;object-fit:cover;float:left;margin-right:16px">
        <div class="up mut">Still thinking it over?</div><h3 style="margin-top:8px">You've got ${units} item${units > 1 ? "s" : ""} in your bag</h3>
        <p style="clear:both;padding-top:10px">${esc(p.name)}${left.length > 1 ? ` + ${left.length - 1} more` : ""} — stock is limited and pieces go fast.</p>
        <button class="btn" style="width:100%;margin-top:16px" onclick="$('#pop').remove();checkout()">Finish my order · ${money(sub(left))}</button>
        <button class="btn ghost" style="width:100%;margin-top:8px" onclick="$('#pop').remove();openBag()">View bag</button></div>`);
      if (ok) nudges++;
    }
    setTimeout(tick, 180000);
  }, (Date.now() - LS.get("bagAt", Date.now())) > 600000 ? 20000 : 45000);
}

updCount(); route(); loadCatalog(); loadMe();

// card swatch hover -> preview that color's photo
document.addEventListener("mouseover", (e) => {
  const d = e.target.closest?.(".dots i[data-img]"); if (!d) return;
  const im = d.closest(".card").querySelector(".im img"); if (!im) return;
  im.dataset.orig ||= im.getAttribute("src"); im.src = d.dataset.img; d.closest(".card").classList.add("swv");
});
document.addEventListener("mouseout", (e) => {
  const d = e.target.closest?.(".dots i[data-img]"); if (!d) return;
  const c = d.closest(".card"), im = c.querySelector(".im img"); if (im?.dataset.orig) im.src = im.dataset.orig; c.classList.remove("swv");
});
