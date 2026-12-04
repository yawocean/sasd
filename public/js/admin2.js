// Admin v2: sizes, sale %, sold-out / low-stock behaviour, discount codes, popups, custom requests.
const SIZESETS = { shoes: ["8", "8.5", "9", "9.5", "10", "10.5", "11"], apparel: ["S", "M", "L"], none: [] };
const sized = (p) => p.size_type && p.size_type !== "none";
const sale = (p) => Math.round(p.price * (1 - (p.discount || 0) / 100) * 100) / 100;

const _ra2 = renderAll;
renderAll = function () { _ra2(); renderSales(); renderCodes(); renderPopups(); renderRequests(); };

// ---------- products table (override) ----------
renderProducts = function () {
  const q = $("#pSearch").value.toLowerCase();
  const rows = D.products.filter((p) => !q || (p.name + p.category + p.description).toLowerCase().includes(q));
  $("#pRows").innerHTML = rows.map((p) => {
    const low = p.quantity > 0 && p.low_stock > 0 && p.quantity <= p.low_stock;
    const stock = sized(p)
      ? `<div>${SIZESETS[p.size_type].map((z) => `<span class="sz ${p.sizes[z] ? "" : "z"}" title="${p.sizes[z] || 0} in stock">${z}${p.sizes[z] ? "·" + p.sizes[z] : ""}</span>`).join("")}</div><button class="btn ghost sm" style="margin-top:6px" onclick="editProduct('${p.id}')">Edit sizes</button>`
      : `<div class="qty"><button onclick="stock('${p.id}',-1)">−</button><input type="number" min="0" value="${p.quantity}" onchange="stockSet('${p.id}',this.value)"><button onclick="stock('${p.id}',1)">+</button></div>`;
    return `<tr>
    <td><img class="th" src="${esc(p.images[0] || "")}" alt=""></td>
    <td><b>${esc(p.name)}</b><div class="mut" style="font-size:12px">${esc(p.category || "")} ${sized(p) ? "· " + (p.size_type === "shoes" ? "US 8–11" : "Small / Medium / Large") : ""}</div></td>
    <td>${p.discount > 0 ? `${money(sale(p))} <s class="mut">${money(p.price)}</s>` : money(p.price)}</td>
    <td>${stock}</td>
    <td><div class="row">${p.quantity < 1 ? `<span class="badge">Sold out${p.keep_when_sold_out ? " · listed" : " · hidden"}</span>` : ""}${low ? '<span class="badge">Low stock</span>' : ""}${p.discount > 0 ? `<span class="badge w">−${p.discount}%</span>` : ""}${!p.active ? '<span class="badge">Hidden</span>' : ""}${p.featured ? '<span class="badge w">Featured</span>' : ""}${p.new_arrival ? '<span class="badge">New</span>' : ""}</div></td>
    <td><div class="row" style="flex-wrap:nowrap">
      <button class="btn ghost sm" onclick="toggleP('${p.id}','active',${!p.active})">${p.active ? "Hide" : "Show"}</button>
      <button class="btn ghost sm" onclick="toggleP('${p.id}','featured',${!p.featured})">${p.featured ? "Unfeature" : "Feature"}</button>
      <button class="btn ghost sm" onclick="editProduct('${p.id}')">Edit</button>
      <button class="btn danger sm" onclick="delProduct('${p.id}')">Delete</button></div></td></tr>`;
  }).join("") || `<tr><td colspan="6" class="mut" style="padding:40px;text-align:center">No listings yet — click “Add listing”.</td></tr>`;
};
$("#pSearch").oninput = renderProducts;

// ---------- product editor (override) ----------
editProduct = function (id) {
  const p = D.products.find((x) => x.id === id) || { name: "", description: "", price: "", quantity: 1, category: "", featured: 0, new_arrival: 1, active: 1, collections: [], images: [], discount: 0, size_type: "none", sizes: {}, keep_when_sold_out: 1, low_stock: 2 };
  imgs = [...p.images];
  openDrawer(`<div class="head"><h2>${id ? "Edit listing" : "Add listing"}</h2><button class="btn ghost sm" onclick="closeDrawer()">Close</button></div>
    <form id="pf">
      <label>Title</label><input name="name" value="${esc(p.name)}" required>
      <label>Description</label><textarea name="description" rows="5">${esc(p.description)}</textarea>
      <div class="g3"><div><label>Price ($)</label><input name="price" type="number" step="0.01" min="0" value="${p.price}" required></div>
        <div><label>Sale (% off)</label><input name="discount" type="number" min="0" max="100" step="1" value="${p.discount || 0}"></div>
        <div><label>Category</label><input name="category" value="${esc(p.category || "")}" placeholder="Sneakers"></div></div>
      <label>Sizes</label>
      <div class="seg" id="stype">${[["none", "One size"], ["shoes", "Shoes · US 8–11"], ["apparel", "Clothing · Small / Medium / Large"]].map(([k, l]) => `<button type="button" data-k="${k}" class="${(p.size_type || "none") === k ? "on" : ""}">${l}</button>`).join("")}</div>
      <div id="stockBox"></div>
      <div class="g2"><div><label>When sold out</label><select name="keep_when_sold_out"><option value="1" ${p.keep_when_sold_out ? "selected" : ""}>Keep listed (shows “Sold out”)</option><option value="0" ${p.keep_when_sold_out ? "" : "selected"}>Hide from store</option></select></div>
        <div><label>Low-stock label at</label><select name="low_stock">${[0, 1, 2, 3, 5].map((n) => `<option value="${n}" ${+p.low_stock === n ? "selected" : ""}>${n ? `${n} or fewer left` : "Never show"}</option>`).join("")}</select></div></div>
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
  let stype = p.size_type || "none"; const sz = { ...p.sizes };
  const drawStock = () => {
    $("#stockBox").innerHTML = stype === "none"
      ? `<label>Quantity</label><div class="qty"><button type="button" onclick="const i=$('#pqty');i.value=Math.max(0,+i.value-1)">−</button><input id="pqty" name="quantity" type="number" min="0" value="${p.quantity}"><button type="button" onclick="const i=$('#pqty');i.value=+i.value+1">+</button></div>`
      : `<p class="mut" style="font-size:12px;margin-top:10px">Stock per size${stype === "shoes" ? " (men's US — women's sizes are shown automatically, +1.5)" : ""}. Leave 0 for sizes you don't have.</p>
         <div class="sizegrid">${SIZESETS[stype].map((z) => `<div><span>${stype === "shoes" ? `M ${z} / W ${+z + 1.5}` : { S: "Small", M: "Medium", L: "Large" }[z]}</span><input type="number" min="0" data-z="${z}" value="${sz[z] || 0}"></div>`).join("")}</div>`;
    $$("#stockBox [data-z]").forEach((i) => (i.oninput = () => (sz[i.dataset.z] = +i.value || 0)));
  };
  $$("#stype button").forEach((b) => (b.onclick = () => { stype = b.dataset.k; $$("#stype button").forEach((x) => x.classList.toggle("on", x === b)); drawStock(); }));
  drawStock(); renderImgs();
  $("#pImgUp").onchange = async (e) => {
    const files = [...e.target.files]; e.target.value = "";
    for (const f of files) { try { toast("Uploading…"); imgs.push(await upload(f, "products")); renderImgs(); } catch (err) { toast(err.message); } }
    toast("Photos added");
  };
  $("#pf").onsubmit = async (e) => {
    e.preventDefault(); const f = new FormData(e.target);
    await run(() => post("/api/admin/products", { id, name: f.get("name"), description: f.get("description"), price: f.get("price"), discount: f.get("discount"),
      quantity: f.get("quantity") ?? 0, category: f.get("category"), size_type: stype, sizes: sz,
      keep_when_sold_out: f.get("keep_when_sold_out") === "1", low_stock: f.get("low_stock"),
      featured: !!f.get("featured"), new_arrival: !!f.get("new_arrival"), active: !!f.get("active"), collections: f.getAll("col"), images: imgs }), "Listing saved");
    closeDrawer();
  };
};

// ---------- discounts ----------
$("#dcForm").onsubmit = (e) => { e.preventDefault(); const f = Object.fromEntries(new FormData(e.target)); run(() => post("/api/admin/codes", f), "Code saved"); e.target.reset(); };
function renderCodes() {
  const td = new Date().toISOString().slice(0, 10);
  $("#dcRows").innerHTML = (D.codes || []).map((c) => {
    const live = c.active && (!c.expires || c.expires >= td) && (!c.max_uses || c.uses < c.max_uses);
    return `<tr><td><b>${esc(c.code)}</b></td><td>${c.type === "fixed" ? money(c.value) : c.value + "%"} off</td><td>${c.min_subtotal ? money(c.min_subtotal) : "—"}</td>
    <td>${c.uses}${c.max_uses ? " / " + c.max_uses : ""}</td><td class="mut">${c.expires || "Never"}</td><td>${live ? '<span class="badge w">Live</span>' : '<span class="badge">Off</span>'}</td>
    <td><div class="row" style="flex-wrap:nowrap"><button class="btn ghost sm" onclick='run(()=>post("/api/admin/codes",${JSON.stringify({ ...c, active: !c.active }).replace(/'/g, "&#39;")}))'>${c.active ? "Turn off" : "Turn on"}</button>
    <button class="btn danger sm" onclick="confirm('Delete code?')&&run(()=>del('/api/admin/codes/${encodeURIComponent(c.code)}'))">Delete</button></div></td></tr>`;
  }).join("") || `<tr><td colspan="7" class="mut" style="padding:30px;text-align:center">No codes yet.</td></tr>`;
}
function renderSales() {
  $("#saleRows").innerHTML = D.products.map((p) => `<tr><td><img class="th" src="${esc(p.images[0] || "")}"></td><td>${esc(p.name)}</td><td>${money(p.price)}</td>
    <td><input type="number" min="0" max="100" value="${p.discount || 0}" style="width:80px;padding:6px" onchange="run(()=>patch('/api/admin/products/${p.id}',{discount:this.value}),'Sale updated')"></td>
    <td>${p.discount > 0 ? money(sale(p)) : '<span class="mut">—</span>'}</td></tr>`).join("") || `<tr><td colspan="5" class="mut" style="padding:30px;text-align:center">No listings.</td></tr>`;
}

// ---------- popups ----------
function renderPopups() {
  $("#puGrid").innerHTML = (D.popups || []).map((p) => `<div class="pucard">
    ${p.image ? `<img src="${esc(p.image)}" style="width:100%;aspect-ratio:16/9;object-fit:cover;margin-bottom:12px">` : ""}
    <div class="row" style="justify-content:space-between"><b>${esc(p.title)}</b>${p.active ? '<span class="badge w">Live</span>' : '<span class="badge">Off</span>'}</div>
    <p class="mut" style="font-size:13px;margin:8px 0">${esc(p.body || "")}</p>
    <div class="mut" style="font-size:12px">${p.code ? "Code " + esc(p.code) + " · " : ""}${p.cta_text ? esc(p.cta_text) + " → " + esc(p.cta_link || "") + " · " : ""}after ${p.delay}s</div>
    <div class="row" style="margin-top:12px"><button class="btn ghost sm" onclick="editPopup('${p.id}')">Edit</button>
    <button class="btn ghost sm" onclick="togglePopup('${p.id}')">${p.active ? "Turn off" : "Turn on"}</button>
    <button class="btn danger sm" onclick="confirm('Delete popup?')&&run(()=>del('/api/admin/popups/${p.id}'))">Delete</button></div></div>`).join("")
    || `<div class="empty" style="grid-column:1/-1">No popups. Use one to announce a drop or a discount code.</div>`;
}
window.togglePopup = async (id) => {
  const p = D.popups.find((x) => x.id === id), on = !p.active;
  await run(async () => {
    if (on) for (const o of D.popups.filter((x) => x.active && x.id !== id)) await post("/api/admin/popups", { ...o, active: false });
    await post("/api/admin/popups", { ...p, active: on });
  }, on ? "Popup is live" : "Popup off");
};
let puImg = null;
window.editPopup = (id) => {
  const p = (D.popups || []).find((x) => x.id === id) || { title: "", body: "", cta_text: "Shop now", cta_link: "#/shop", code: "", delay: 4, active: 0, image: "" };
  puImg = p.image;
  openDrawer(`<div class="head"><h2>${id ? "Edit popup" : "New popup"}</h2><button class="btn ghost sm" onclick="closeDrawer()">Close</button></div>
    <form id="puF"><label>Headline</label><input name="title" value="${esc(p.title)}" required placeholder="New drop this Friday">
    <label>Text</label><textarea name="body" rows="3">${esc(p.body || "")}</textarea>
    <div class="g2"><div><label>Discount code to show (optional)</label><input name="code" value="${esc(p.code || "")}" placeholder="NJ10" style="text-transform:uppercase"></div>
      <div><label>Show after (seconds)</label><input name="delay" type="number" min="0" max="60" value="${p.delay}"></div></div>
    <div class="g2"><div><label>Button text</label><input name="cta_text" value="${esc(p.cta_text || "")}"></div><div><label>Button link</label><input name="cta_link" value="${esc(p.cta_link || "")}" placeholder="#/shop or https://…"></div></div>
    <label>Image (optional)</label><div class="row"><img id="puPrev" src="${esc(puImg || "")}" style="width:160px;aspect-ratio:16/9;object-fit:cover;background:var(--bg3)"><label class="btn ghost sm" style="margin:0;color:#fff">Upload<input type="file" accept="image/*" hidden id="puUp"></label><button type="button" class="btn ghost sm" onclick="puImg=null;$('#puPrev').src=''">Remove</button></div>
    <div class="checks" style="margin-top:16px"><label><input type="checkbox" name="active" ${p.active ? "checked" : ""}>Live (turns other popups off)</label></div>
    <button class="btn" style="margin-top:24px;width:100%">Save popup</button></form>`);
  $("#puUp").onchange = async (e) => { try { toast("Uploading…"); puImg = await upload(e.target.files[0], "popups"); $("#puPrev").src = puImg; } catch (err) { toast(err.message); } };
  $("#puF").onsubmit = async (e) => {
    e.preventDefault(); const f = Object.fromEntries(new FormData(e.target)); const on = !!f.active;
    await run(async () => {
      if (on) for (const o of D.popups.filter((x) => x.active && x.id !== id)) await post("/api/admin/popups", { ...o, active: false });
      await post("/api/admin/popups", { ...f, id, image: puImg, active: on });
    }, "Popup saved");
    closeDrawer();
  };
};

// ---------- custom requests ----------
$("#rqFilter").onchange = renderRequests;
function renderRequests() {
  const R = D.requests || [], f = $("#rqFilter").value, n = R.filter((r) => r.status === "new").length;
  $("#reqBadge").textContent = n ? `(${n})` : "";
  $("#rqList").innerHTML = R.filter((r) => !f || r.status === f).map((r) => `<div class="req">
    <div class="row" style="justify-content:space-between"><div><b>${esc(r.name)}</b> <a class="mut" href="mailto:${esc(r.email)}?subject=${encodeURIComponent("Your custom request — North Jersey Resells")}">${esc(r.email)}</a></div><span class="mut" style="font-size:12px">${when(r.created_at)}</span></div>
    <p>${esc(r.body)}</p>
    <div class="row"><div class="seg">${["new", "sourcing", "quoted", "done", "declined"].map((s) => `<button class="${r.status === s ? "on" : ""}" onclick="run(()=>post('/api/admin/requests/${r.id}',{status:'${s}'}))">${s}</button>`).join("")}</div>
    <a class="btn ghost sm" href="mailto:${esc(r.email)}?subject=${encodeURIComponent("Your custom request — North Jersey Resells")}">Reply</a>
    <button class="btn danger sm" onclick="confirm('Delete request?')&&run(()=>del('/api/admin/requests/${r.id}'))">Delete</button></div></div>`).join("")
    || `<div class="empty">No custom requests${f ? " with this status" : " yet"}. They come from the “Request an item” form on the store.</div>`;
}
// stats: new requests on overview
const _ov2 = crmOverview; crmOverview = function () { _ov2(); $("#ovStats").insertAdjacentHTML("beforeend", `<div><b>${(D.requests || []).filter((r) => r.status === "new").length}</b><span class="mut up">New requests</span></div>`); };
