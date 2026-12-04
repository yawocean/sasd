// Admin dashboard. All data goes through the Worker API; the session is an HttpOnly cookie.
let D = { products: [], collections: [], testimonials: [], orders: [], log: [], messages: [], settings: {} };
const post = (p, b) => api(p, { method: "POST", body: JSON.stringify(b || {}) });
const patch = (p, b) => api(p, { method: "PATCH", body: JSON.stringify(b) });
const del = (p) => api(p, { method: "DELETE" });
const upload = async (file, folder) => {
  // shrink big photos in the browser before upload
  const blob = await new Promise((res) => { const img = new Image(); img.onload = () => { const m = 1800, s = Math.min(1, m / Math.max(img.width, img.height)), c = document.createElement("canvas"); c.width = img.width * s; c.height = img.height * s; c.getContext("2d").drawImage(img, 0, 0, c.width, c.height); c.toBlob(res, "image/jpeg", 0.86); URL.revokeObjectURL(img.src); }; img.src = URL.createObjectURL(file); });
  return (await api("/api/admin/upload?folder=" + folder, { method: "POST", body: blob, headers: { "content-type": "image/jpeg" } })).url;
};
const when = (s) => new Date(s.replace(" ", "T") + "Z").toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

// ---------- auth ----------
async function boot() {
  try { await api("/api/admin/me"); showApp(); } catch { $("#login").style.display = "block"; }
}
$("#loginForm").onsubmit = async (e) => {
  e.preventDefault(); $("#lMsg").textContent = "";
  try { await post("/api/admin/login", { password: $("#lPass").value }); $("#lPass").value = ""; $("#login").style.display = "none"; showApp(); }
  catch (err) { $("#lMsg").textContent = err.message; }
};
$("#logout").onclick = async () => { await post("/api/admin/logout").catch(() => {}); location.reload(); };
async function showApp() { $("#app").classList.add("on"); await load(); }
async function load() {
  try { D = await api("/api/admin/data"); }
  catch (e) { if (e.status === 401) return location.reload(); return toast(e.message); }
  renderAll();
}
const run = async (fn, msg) => { try { await fn(); if (msg) toast(msg); await load(); } catch (e) { toast(e.message); } };

// ---------- nav ----------
$$("aside [data-p]").forEach((b) => b.onclick = () => {
  $$("aside [data-p]").forEach((x) => x.classList.toggle("on", x === b));
  $$(".panel").forEach((p) => p.classList.toggle("on", p.id === "p-" + b.dataset.p));
  $("#side").classList.remove("on");
});
function renderAll() { renderOverview(); renderProducts(); renderOrders(); renderCollections(); renderTestimonials(); renderSettings(); }

// ---------- overview ----------
function renderOverview() {
  const P = D.products, live = P.filter((p) => p.active);
  const s = [["Total listings", P.length], ["Active", live.filter((p) => p.quantity > 0).length], ["Sold out", P.filter((p) => p.quantity < 1).length],
    ["Units in stock", P.reduce((a, p) => a + p.quantity, 0)], ["Pending orders", D.orders.filter((o) => o.status === "pending").length]];
  $("#ovStats").innerHTML = s.map(([k, v]) => `<div><b>${v}</b><span class="mut up">${k}</span></div>`).join("");
  $("#ovOrders").innerHTML = D.orders.slice(0, 8).map((o) => `<div><span><button class="xdel" title="Delete order" onclick="event.stopPropagation();delOrder('${o.id}','${o.confirmation_code}')">×</button><b>${o.confirmation_code}</b> · ${esc(o.customer_name)}${o.zelle_name ? ` <span class="mut">(Zelle: ${esc(o.zelle_name)})</span>` : ""}</span><span class="mut">${money(o.total)} · ${o.status}</span></div>`).join("") || `<p class="mut">No orders yet.</p>`;
  $("#ovLog").innerHTML = D.log.map((l) => `<div><span>${esc(l.action)} <span class="mut">${esc(l.detail || "")}</span></span><span class="mut">${when(l.created_at)} <button class="btn ghost sm" title="Delete" onclick="run(()=>del('/api/admin/log/${l.id}'))">×</button></span></div>`).join("") + (D.log.length ? `<p style="margin-top:12px"><button class="btn danger sm" onclick="confirm('Clear all recent activity?')&&run(()=>del('/api/admin/log/all'),'Activity cleared')">Clear all activity</button></p>` : "") || `<p class="mut">Nothing yet.</p>`;
}

// ---------- products ----------
$("#pSearch").oninput = renderProducts;
function renderProducts() {
  const q = $("#pSearch").value.toLowerCase();
  const rows = D.products.filter((p) => !q || (p.name + p.category + p.description).toLowerCase().includes(q));
  $("#pRows").innerHTML = rows.map((p) => `<tr>
    <td><img class="th" src="${esc(p.images[0] || "")}" alt=""></td>
    <td><b>${esc(p.name)}</b><div class="mut" style="font-size:12px">${esc(p.category || "")} ${p.collections.map((c) => esc(D.collections.find((x) => x.id === c)?.name || "")).join(", ")}</div></td>
    <td>${money(p.price)}</td>
    <td><div class="qty"><button onclick="stock('${p.id}',-1)">−</button><input type="number" min="0" value="${p.quantity}" onchange="stockSet('${p.id}',this.value)"><button onclick="stock('${p.id}',1)">+</button></div></td>
    <td><div class="row">${p.quantity < 1 ? '<span class="badge">Sold out</span>' : ""}${!p.active ? '<span class="badge">Hidden</span>' : ""}${p.featured ? '<span class="badge w">Featured</span>' : ""}${p.new_arrival ? '<span class="badge">New</span>' : ""}</div></td>
    <td><div class="row" style="flex-wrap:nowrap">
      <button class="btn ghost sm" onclick="toggleP('${p.id}','active',${!p.active})">${p.active ? "Hide" : "Show"}</button>
      <button class="btn ghost sm" onclick="toggleP('${p.id}','featured',${!p.featured})">${p.featured ? "Unfeature" : "Feature"}</button>
      <button class="btn ghost sm" onclick="editProduct('${p.id}')">Edit</button>
      <button class="btn danger sm" onclick="delProduct('${p.id}')">Delete</button></div></td></tr>`).join("")
    || `<tr><td colspan="6" class="mut" style="padding:40px;text-align:center">No listings yet — click “Add listing”.</td></tr>`;
}
window.stock = (id, d) => run(() => post(`/api/admin/products/${id}/stock`, { delta: d }));
window.stockSet = (id, v) => run(() => post(`/api/admin/products/${id}/stock`, { set: Math.max(0, parseInt(v) || 0) }), "Stock updated");
window.toggleP = (id, k, v) => run(() => patch(`/api/admin/products/${id}`, { [k]: v }));
window.delProduct = (id) => confirm("Delete this listing for good?") && run(() => del(`/api/admin/products/${id}`), "Listing deleted");

let imgs = [];
window.editProduct = (id) => {
  const p = D.products.find((x) => x.id === id) || { name: "", description: "", price: "", quantity: 1, category: "", featured: 0, new_arrival: 1, active: 1, collections: [], images: [] };
  imgs = [...p.images];
  openDrawer(`<div class="head"><h2>${id ? "Edit listing" : "Add listing"}</h2><button class="btn ghost sm" onclick="closeDrawer()">Close</button></div>
    <form id="pf">
      <label>Title</label><input name="name" value="${esc(p.name)}" required>
      <label>Description</label><textarea name="description" rows="5">${esc(p.description)}</textarea>
      <div class="g3"><div><label>Price ($)</label><input name="price" type="number" step="0.01" min="0" value="${p.price}" required></div>
        <div><label>Quantity</label><input name="quantity" type="number" min="0" value="${p.quantity}"></div>
        <div><label>Category</label><input name="category" value="${esc(p.category || "")}" placeholder="Sneakers"></div></div>
      <label>Collections</label><div class="checks">${D.collections.map((c) => `<label><input type="checkbox" name="col" value="${c.id}" ${p.collections.includes(c.id) ? "checked" : ""}>${esc(c.name)}</label>`).join("") || '<span class="mut" style="font-size:13px">No collections yet — create one in Collections.</span>'}</div>
      <label>Options</label><div class="checks">
        <label><input type="checkbox" name="featured" ${p.featured ? "checked" : ""}>Featured</label>
        <label><input type="checkbox" name="new_arrival" ${p.new_arrival ? "checked" : ""}>New arrival</label>
        <label><input type="checkbox" name="active" ${p.active ? "checked" : ""}>Visible in store</label></div>
      <label>Photos <span class="mut" style="text-transform:none;letter-spacing:0">— first one is the cover</span></label>
      <label class="btn ghost sm" style="margin:0;color:#fff">Upload photos<input type="file" accept="image/*" multiple hidden id="pImgUp"></label>
      <div class="imgs" id="pImgs"></div>
      <button class="btn" style="margin-top:26px;width:100%">${id ? "Save changes" : "Publish listing"}</button>
    </form>`);
  renderImgs();
  $("#pImgUp").onchange = async (e) => {
    const files = [...e.target.files]; e.target.value = "";
    for (const f of files) { try { toast("Uploading…"); imgs.push(await upload(f, "products")); renderImgs(); } catch (err) { toast(err.message); } }
    toast("Photos added");
  };
  $("#pf").onsubmit = async (e) => {
    e.preventDefault(); const f = new FormData(e.target);
    await run(() => post("/api/admin/products", { id, name: f.get("name"), description: f.get("description"), price: f.get("price"), quantity: f.get("quantity"), category: f.get("category"),
      featured: !!f.get("featured"), new_arrival: !!f.get("new_arrival"), active: !!f.get("active"), collections: f.getAll("col"), images: imgs }), "Listing saved");
    closeDrawer();
  };
};
function renderImgs() {
  $("#pImgs").innerHTML = imgs.map((u, i) => `<div class="it ${i ? "" : "primary"}"><img src="${esc(u)}"><div class="row">
    <button type="button" title="Move left" onclick="mvImg(${i},-1)">←</button><button type="button" title="Make cover" onclick="mvImg(${i},-99)">★</button>
    <button type="button" title="Move right" onclick="mvImg(${i},1)">→</button><button type="button" title="Remove" onclick="imgs.splice(${i},1);renderImgs()">✕</button></div></div>`).join("");
}
window.renderImgs = renderImgs;
window.mvImg = (i, d) => { const [x] = imgs.splice(i, 1); imgs.splice(d === -99 ? 0 : Math.max(0, Math.min(imgs.length, i + d)), 0, x); renderImgs(); };

// ---------- orders ----------
$("#oSearch").oninput = renderOrders; $("#oFilter").onchange = renderOrders;
function renderOrders() {
  const q = $("#oSearch").value.trim().toLowerCase(), f = $("#oFilter").value;
  const list = D.orders.filter((o) => (!f || o.status === f) && (!q || (o.confirmation_code + o.customer_name + o.customer_email).toLowerCase().includes(q)));
  $("#oRows").innerHTML = list.map((o) => `<tr>
    <td><b>${o.confirmation_code}</b></td><td class="mut">${when(o.created_at)}</td>
    <td>${esc(o.customer_name)}<div class="mut" style="font-size:12px">${esc(o.customer_email)}</div></td>
    <td>${o.fulfillment}</td><td>${money(o.total)} <span class="badge">${o.payment_status}</span></td>
    <td><select style="width:auto;padding:6px 8px" onchange="setStatus('${o.id}',this.value)" ${o.status === "cancelled" ? "disabled" : ""}>${["pending", "confirmed", "processing", "shipped", "completed", "cancelled"].map((s) => `<option ${s === o.status ? "selected" : ""}>${s}</option>`).join("")}</select></td>
    <td><button class="btn ghost sm" onclick="this.closest('tr').nextElementSibling.hidden^=1">Details</button></td></tr>
    <tr hidden><td colspan="7"><div class="odetail">
      <div class="g2"><div><div class="up mut">Customer</div>${esc(o.customer_name)}<br>${esc(o.customer_email)}<br>${esc(o.shipping_information || "Pickup")}${o.notes ? `<br><span class="mut">Note: ${esc(o.notes)}</span>` : ""}</div>
      <div><div class="up mut">Totals</div>Subtotal ${money(o.subtotal)}<br>Shipping ${money(o.shipping_cost)}<br><b>Total ${money(o.total)}</b></div></div>
      <table style="margin-top:12px">${o.items.map((i) => `<tr><td><img class="th" src="${esc(i.image_url || "")}"></td><td>${esc(i.product_name)}${i.color ? " · " + esc(i.color) : ""}${i.size ? " · Size " + esc(i.size) : ""}</td><td>${money(i.unit_price)} × ${i.quantity}</td><td>${money(i.item_subtotal)}</td></tr>`).join("")}</table>
    </div></td></tr>`).join("") || `<tr><td colspan="7" class="mut" style="padding:40px;text-align:center">No orders.</td></tr>`;
}
window.setStatus = (id, s) => {
  if (s === "cancelled" && !confirm("Cancel this order? Its items go back into stock.")) return renderOrders();
  run(() => post(`/api/admin/orders/${id}/status`, { status: s }), "Order updated");
};

// ---------- collections ----------
function renderCollections() {
  $("#cRows").innerHTML = D.collections.map((c, i) => `<tr>
    <td><div class="row" style="flex-wrap:nowrap"><button class="btn ghost sm" onclick="reorder('collections',${i},-1)">↑</button><button class="btn ghost sm" onclick="reorder('collections',${i},1)">↓</button></div></td>
    <td><img class="th" src="${esc(c.cover_image || "")}"></td><td><b>${esc(c.name)}</b><div class="mut" style="font-size:12px">${esc(c.description || "")}</div></td>
    <td>${D.products.filter((p) => p.collections.includes(c.id)).length}</td>
    <td><button class="btn ghost sm" onclick="run(()=>patch('/api/admin/collections/${c.id}',{active:${!c.active}}))">${c.active ? "Visible" : "Hidden"}</button></td>
    <td><div class="row" style="flex-wrap:nowrap"><button class="btn ghost sm" onclick="editCollection('${c.id}')">Edit</button><button class="btn danger sm" onclick="confirm('Delete this collection? Listings stay.')&&run(()=>del('/api/admin/collections/${c.id}'),'Deleted')">Delete</button></div></td></tr>`).join("")
    || `<tr><td colspan="6" class="mut" style="padding:40px;text-align:center">No collections yet.</td></tr>`;
}
window.run = run; window.patch = patch; window.del = del;
window.reorder = (t, i, d) => {
  const list = t === "collections" ? D.collections : D.testimonials, j = i + d;
  if (j < 0 || j >= list.length) return;
  const ids = list.map((x) => x.id); [ids[i], ids[j]] = [ids[j], ids[i]];
  run(() => post(`/api/admin/${t}/reorder`, { ids }));
};
let cover = null;
window.editCollection = (id) => {
  const c = D.collections.find((x) => x.id === id) || { name: "", description: "", cover_image: "", active: 1 };
  cover = c.cover_image;
  openDrawer(`<div class="head"><h2>${id ? "Edit collection" : "New collection"}</h2><button class="btn ghost sm" onclick="closeDrawer()">Close</button></div>
    <form id="cf"><label>Name</label><input name="name" value="${esc(c.name)}" required>
    <label>Short description</label><textarea name="description" rows="3">${esc(c.description || "")}</textarea>
    <label>Cover photo</label><div class="row"><img id="cCover" src="${esc(cover || "")}" style="width:160px;height:110px;object-fit:cover;background:var(--bg3)"><label class="btn ghost sm" style="margin:0;color:#fff">Upload<input type="file" accept="image/*" hidden id="cUp"></label></div>
    <label>Items in this collection</label><div class="checks" style="max-height:260px;overflow:auto;border:1px solid var(--line,#2a2a2a);padding:10px">${D.products.map((p) => `<label><input type="checkbox" name="prod" value="${p.id}" ${id && p.collections.includes(id) ? "checked" : ""}>${esc(p.name)}</label>`).join("") || '<span class="mut" style="font-size:13px">No listings yet.</span>'}</div>
    <div class="checks" style="margin-top:16px"><label><input type="checkbox" name="active" ${c.active ? "checked" : ""}>Visible in store</label></div>
    <button class="btn" style="margin-top:26px;width:100%">Save collection</button></form>`);
  $("#cUp").onchange = async (e) => { try { toast("Uploading…"); cover = await upload(e.target.files[0], "collections"); $("#cCover").src = cover; toast("Cover set"); } catch (err) { toast(err.message); } };
  $("#cf").onsubmit = async (e) => { e.preventDefault(); const f = new FormData(e.target);
    await run(() => post("/api/admin/collections", { id, name: f.get("name"), description: f.get("description"), cover_image: cover, active: !!f.get("active"), products: f.getAll("prod") }), "Collection saved"); closeDrawer(); };
};

// ---------- testimonials ----------
$("#tUpload").onchange = async (e) => {
  const files = [...e.target.files]; e.target.value = "";
  for (const f of files) { try { toast("Uploading…"); const url = await upload(f, "testimonials"); await post("/api/admin/testimonials", { image_url: url }); } catch (err) { toast(err.message); } }
  toast("Testimonials added"); load();
};
function renderTestimonials() {
  $("#tGrid").innerHTML = D.testimonials.map((t, i) => `<div><div class="t169" style="${t.active ? "" : "opacity:.35"}"><img src="${esc(t.image_url)}"></div>
    <div class="row" style="margin-top:8px"><button class="btn ghost sm" onclick="reorder('testimonials',${i},-1)">←</button><button class="btn ghost sm" onclick="reorder('testimonials',${i},1)">→</button>
    <button class="btn ghost sm" onclick="run(()=>patch('/api/admin/testimonials/${t.id}',{active:${!t.active}}))">${t.active ? "Hide" : "Show"}</button>
    <button class="btn danger sm" onclick="confirm('Delete this testimonial?')&&run(()=>del('/api/admin/testimonials/${t.id}'),'Deleted')">Delete</button></div></div>`).join("")
    || `<div class="empty" style="grid-column:1/-1">No screenshots yet. Upload customer feedback screenshots.</div>`;
}

// ---------- settings ----------
let aboutImg = "";
const HOME_KEYS = ["home_kicker", "home_title1", "home_title2", "home_sub", "home_btn1", "home_btn2", "home_t1", "home_s1", "home_t2", "home_s2", "home_t3", "home_s3", "home_t4", "home_s4"];
function renderSettings() {
  const s = D.settings; aboutImg = s.about_image || "";
  $("#sAboutTitle").value = s.about_title || ""; $("#sAboutText").value = s.about_text || ""; $("#sAboutImg").src = aboutImg;
  try { $("#sBulk").value = JSON.parse(s.default_bulk ?? '[{"qty":10,"percent":10},{"qty":20,"percent":15},{"qty":50,"percent":20}]').map((t) => t.qty + ":" + t.percent).join(", "); } catch { $("#sBulk").value = ""; }
  HOME_KEYS.forEach((k) => ($("#" + k).value = s[k] || ""));
  $("#sIg").value = s.instagram || ""; $("#sShip").value = s.shipping_cost ?? 10; $("#sPick").value = s.pickup_address || ""; $("#sLL").value = s.delivery_origin_ll || "";
  try { tiersE = JSON.parse(s.delivery_tiers || "null") || [[10, 5], [20, 10], [30, 15]]; } catch { tiersE = [[10, 5], [20, 10], [30, 15]]; } drawTiers();
  $("#sMsgs").innerHTML = D.messages.map((m) => `<div style="display:block"><b>${esc(m.name)}</b> <a class="mut" href="mailto:${esc(m.email)}">${esc(m.email)}</a> <span class="mut" style="float:right">${when(m.created_at)}</span><button class="btn danger sm" style="float:right;margin-left:8px" onclick="confirm('Delete this message?')&&run(()=>del('/api/admin/messages/${m.id}'),'Deleted')">Delete</button><p class="mut" style="margin-top:4px;white-space:pre-wrap">${esc(m.message)}</p></div>`).join("") + (D.messages.length ? `<p style="margin-top:12px"><button class="btn danger sm" onclick="confirm('Delete ALL contact messages?')&&run(()=>del('/api/admin/messages/all'),'Messages cleared')">Delete all messages</button></p>` : "") || `<p class="mut">No messages yet.</p>`;
}
$("#sAboutUp").onchange = async (e) => { try { toast("Uploading…"); aboutImg = await upload(e.target.files[0], "about"); $("#sAboutImg").src = aboutImg; toast("Image ready — click Save"); } catch (err) { toast(err.message); } };
window.saveSettings = () => run(() => post("/api/admin/settings", { about_title: $("#sAboutTitle").value, about_text: $("#sAboutText").value, about_image: aboutImg, instagram: $("#sIg").value.replace(/^@/, ""), ...Object.fromEntries(HOME_KEYS.map((k) => [k, $("#" + k).value.trim()])), default_bulk: JSON.stringify($("#sBulk").value.split(",").map((x) => x.split(":").map((n) => +n.trim())).filter(([q, p]) => q >= 2 && p > 0 && p <= 90).map(([qty, percent]) => ({ qty, percent }))), shipping_cost: Math.max(0, +$("#sShip").value || 0), pickup_address: $("#sPick").value.trim(), delivery_origin_ll: $("#sLL").value.trim(), delivery_tiers: JSON.stringify(tiersE.filter(([m]) => +m > 0).sort((a, b) => a[0] - b[0])) }), "Settings saved");

// ---------- drawer ----------
window.openDrawer = (html) => { $("#drawer").innerHTML = html; $("#drawer").classList.add("on"); $("#scrim").classList.add("on"); $("#drawer").scrollTop = 0; };
window.closeDrawer = () => { $("#drawer").classList.remove("on"); $("#scrim").classList.remove("on"); };
boot();

var tiersE = [[10, 5], [20, 10], [30, 15]];
function drawTiers() {
  $("#sTiers").innerHTML = tiersE.map(([m, f], i) => `<div class="tier"><span class="mut">${i ? "Up to" : "0 –"}</span><input type="number" min="1" value="${m}" data-i="${i}" data-k="0"><span class="mut">min → $</span><input type="number" min="0" step="0.5" value="${f}" data-i="${i}" data-k="1"><button type="button" class="btn danger sm" onclick="tiersE.splice(${i},1);drawTiers()">×</button></div>`).join("") + `<p class="mut" style="font-size:12px;margin-top:6px">Farther than the last tier = no local delivery (they can ship or pick up).</p>`;
  $$("#sTiers input").forEach((el) => (el.oninput = () => (tiersE[el.dataset.i][el.dataset.k] = +el.value)));
}
window.addTier = () => { const l = tiersE[tiersE.length - 1] || [0, 0]; tiersE.push([l[0] + 10, l[1] + 5]); drawTiers(); };
window.testQuote = async () => {
  $("#sTestOut").textContent = "Checking… (save settings first if you changed the pin or tiers)";
  try { const r = await post("/api/delivery-quote", { address: $("#sTestAddr").value }); $("#sTestOut").innerHTML = r.error ? esc(r.error) + (r.step ? ` <span class="mut">(${esc(r.step)})</span>` : "")
      : `≈ ${r.minutes} min drive${r.base ? ` (${r.base} min without traffic, ${esc(r.traffic || "")})` : ""} → <b>$${r.fee}</b> delivery <span class="mut">(${r.via === "route" ? "real driving route" : "estimate — routing service didn't answer"})</span>${r.from ? ` · <a href="https://www.google.com/maps/dir/${r.from.join(",")}/${r.to.join(",")}" target="_blank" style="border-bottom:1px solid #555">check on Google Maps ↗</a>` : ""}`; } catch (e) { $("#sTestOut").textContent = e.message; }
};

window.tgTest = async () => {
  $("#tgOut").textContent = "Sending…";
  try { const r = await post("/api/admin/telegram-test"); $("#tgOut").textContent = r.ok ? "Sent ✓ — check your phone" : `Failed: ${r.description || "unknown"}${r.error_code ? " (" + r.error_code + ")" : ""} · token ${r.token_shape || "?"}${r.chat_len != null ? " · chat id " + r.chat_len + " chars" : ""}`; }
  catch (e) { $("#tgOut").textContent = e.message; }
};

// collapsible overview panels (state remembered)
$$("details.ovp").forEach((d) => { try { if (localStorage.getItem("njr_ovp_" + d.id) === "0") d.open = false; } catch {} d.addEventListener("toggle", () => { try { localStorage.setItem("njr_ovp_" + d.id, d.open ? "1" : "0"); } catch {} }); });

window.delOrder = (id, code) => { if (!confirm(`Delete order ${code}? This can't be undone. Any stock it took goes back.`)) return; run(() => del("/api/admin/orders/" + id), "Order deleted"); window._openOrder = null; closeDrawer(); };
window.delAllOrders = () => {
  const t = prompt(`Delete ALL ${D.orders.length} orders (test runs too)? Stock taken by them goes back. Type DELETE to confirm.`);
  if (t !== "DELETE") return toast("Not deleted");
  run(() => api("/api/admin/orders/all", { method: "DELETE", body: JSON.stringify({ confirm: "DELETE" }) }), "All orders deleted");
};
