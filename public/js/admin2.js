// Admin v2: sizes, sale %, sold-out / low-stock behaviour, discount codes, popups, custom requests.
const SIZESETS = { shoes: ["8", "8.5", "9", "9.5", "10", "10.5", "11"], apparel: ["S", "M", "L"], none: [] };
const sized = (p) => p.size_type && p.size_type !== "none";
const sale = (p) => Math.round(p.price * (1 - (p.discount || 0) / 100) * 100) / 100;

const _ra2 = renderAll;
renderAll = function () { _ra2(); renderDeals(); renderSales(); renderCodes(); renderPopups(); renderRequests(); };

// ---------- products table (override) ----------
renderProducts = function () {
  const q = $("#pSearch").value.toLowerCase();
  const rows = D.products.filter((p) => !q || (p.name + p.category + p.description).toLowerCase().includes(q));
  const tot = (p, z) => Object.entries(p.sizes || {}).reduce((a, [k, n]) => a + ((k === z || k.endsWith("||" + z)) ? n : 0), 0);
  $("#pRows").innerHTML = rows.map((p) => {
    const low = p.quantity > 0 && p.low_stock > 0 && p.quantity <= p.low_stock;
    const stock = sized(p) || (p.colors || []).length
      ? `<div>${sized(p) ? SIZESETS[p.size_type].map((z) => { const n = tot(p, z); return `<span class="sz ${n ? "" : "z"}" title="${n} in stock">${z}${n ? "·" + n : ""}</span>`; }).join("") : `<span class="sz">${p.quantity} total</span>`}</div>${(p.colors || []).length ? `<div class="mut" style="font-size:11px;margin-top:4px">${p.colors.length} colors</div>` : ""}<button class="btn ghost sm" style="margin-top:6px" onclick="editProduct('${p.id}')">Edit stock</button>`
      : `<div class="qty"><button onclick="stock('${p.id}',-1)">−</button><input type="number" min="0" value="${p.quantity}" onchange="stockSet('${p.id}',this.value)"><button onclick="stock('${p.id}',1)">+</button></div>`;
    return `<tr>
    <td><img class="th" src="${esc(p.images[0] || "")}" alt=""></td>
    <td><b>${esc(p.name)}</b><div class="mut" style="font-size:12px">${esc(p.category || "")} ${sized(p) ? "· " + (p.size_type === "shoes" ? "US 8–11" : "Small / Medium / Large") : ""}</div></td>
    <td>${p.discount > 0 ? `${money(sale(p))} <s class="mut">${money(p.price)}</s>` : money(p.price)}</td>
    <td>${stock}</td>
    <td><div class="row">${p.quantity < 1 ? `<span class="badge">Sold out${p.keep_when_sold_out ? " · listed" : " · hidden"}</span>` : ""}${low ? '<span class="badge">Low stock</span>' : ""}${p.discount > 0 ? `<span class="badge w">−${p.discount}%</span>` : ""}${(p.bulk || []).length ? `<span class="badge">Bulk ${p.bulk.map((t) => t.qty + "+").join("/")}</span>` : ""}${!p.active ? '<span class="badge">Hidden</span>' : ""}${p.featured ? '<span class="badge w">Featured</span>' : ""}${p.new_arrival ? '<span class="badge">New</span>' : ""}</div></td>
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
      <div class="g2"><div><label>Your cost per piece ($) <span class="mut" style="text-transform:none;letter-spacing:0">— private, for profit</span></label><input name="cost" type="number" step="0.01" min="0" value="${p.cost ?? ""}" placeholder="e.g. 22.50"></div><div id="marginNote" class="mut" style="font-size:13px;align-self:end;padding-bottom:12px"></div></div>
      <label>Sizes</label>
      <div class="seg" id="stype">${[["none", "One size"], ["shoes", "Shoes · US 8–11"], ["apparel", "Clothing · Small / Medium / Large"]].map(([k, l]) => `<button type="button" data-k="${k}" class="${(p.size_type || "none") === k ? "on" : ""}">${l}</button>`).join("")}</div>
      <div id="stockBox"></div>
      <div class="g2"><div><label>When sold out</label><select name="keep_when_sold_out"><option value="1" ${p.keep_when_sold_out ? "selected" : ""}>Keep listed (shows “Sold out”)</option><option value="0" ${p.keep_when_sold_out ? "" : "selected"}>Hide from store</option></select></div>
        <div><label>Low-stock label at</label><select name="low_stock">${[0, 1, 2, 3, 5].map((n) => `<option value="${n}" ${+p.low_stock === n ? "selected" : ""}>${n ? `${n} or fewer left` : "Never show"}</option>`).join("")}</select></div></div>
      <label>Colors / styles <span class="mut" style="text-transform:none;letter-spacing:0">— optional. Shoppers hover a swatch to preview it</span></label>
      <div id="colBox"></div><button type="button" class="btn ghost sm" id="addCol" style="margin-top:10px">+ Add color</button>
      <label>Bulk pricing <span class="mut" style="text-transform:none;letter-spacing:0">— type a total (10 for $450) or a % off; leave both empty to skip a tier</span></label>
      <div class="row" style="gap:8px;margin-bottom:6px"><span class="mut" style="font-size:12px">Quick fill:</span><button type="button" class="btn ghost sm" data-bp="alo">Alo 10/20/50</button><button type="button" class="btn ghost sm" data-bp="ess">Essentials 10/20/50</button><button type="button" class="btn ghost sm" data-bp="clear">Clear</button></div>
      <div id="bulkBox"></div><button type="button" class="btn ghost sm" id="addBulk" style="margin-top:8px">+ Add tier</button>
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
  const colors = (p.colors || []).map((c) => { const st = {}; Object.entries(p.sizes || {}).forEach(([k, n]) => { const [cn, z] = k.split("||"); if (cn === c.name && z !== undefined) st[z] = n; }); return { ...c, _st: st }; });
  const zl = (z) => (stype === "shoes" ? `M ${z} / W ${+z + 1.5}` : { S: "Small", M: "Medium", L: "Large" }[z] || z);
  const cell = (label, val, attrs) => `<div class="vcell ${+val ? "" : "out"}"><span>${label}</span><input type="number" min="0" value="${+val || 0}" ${attrs}><button type="button" class="oos" title="Mark sold out">${+val ? "Sold out" : "Out"}</button></div>`;
  const drawStock = () => {
    const named = colors.filter((c) => c.name.trim());
    if (named.length) {
      const zs = SIZESETS[stype].length ? SIZESETS[stype] : [""];
      $("#stockBox").innerHTML = `<p class="mut" style="font-size:12px;margin-top:10px">Stock per color${stype !== "none" ? " and size" : ""}. Tap “Sold out” to zero one out.</p>
        ${named.map((c) => `<div class="vrow"><div class="vname"><i class="swp" style="${c.swatch ? `background:url('${esc(c.swatch)}') center/cover` : `background:${c.hex}`}"></i>${esc(c.name)}</div>
          <div class="sizegrid">${zs.map((z) => cell(z ? zl(z) : "Qty", c._st[z], `data-c="${colors.indexOf(c)}" data-z="${z}"`)).join("")}</div></div>`).join("")}`;
    } else if (stype === "none") {
      $("#stockBox").innerHTML = `<label>Quantity</label><div class="qty"><button type="button" onclick="const i=$('#pqty');i.value=Math.max(0,+i.value-1)">−</button><input id="pqty" name="quantity" type="number" min="0" value="${p.quantity}"><button type="button" onclick="const i=$('#pqty');i.value=+i.value+1">+</button></div>`;
    } else {
      $("#stockBox").innerHTML = `<p class="mut" style="font-size:12px;margin-top:10px">Stock per size${stype === "shoes" ? " (men's US — women's shown automatically, +1.5)" : ""}. Tap “Sold out” to zero a size out.</p>
        <div class="sizegrid">${SIZESETS[stype].map((z) => cell(zl(z), sz[z], `data-z="${z}"`)).join("")}</div>`;
    }
    const setV = (inp) => { const v = Math.max(0, +inp.value || 0); if (inp.dataset.c !== undefined) colors[inp.dataset.c]._st[inp.dataset.z] = v; else sz[inp.dataset.z] = v;
      const cl = inp.closest(".vcell"); cl.classList.toggle("out", !v); cl.querySelector(".oos").textContent = v ? "Sold out" : "Out"; };
    $$("#stockBox .vcell input").forEach((i) => (i.oninput = () => setV(i)));
    $$("#stockBox .vcell .oos").forEach((b) => (b.onclick = () => { const i = b.parentNode.querySelector("input"); i.value = 0; setV(i); }));
  };
  $$("#stype button").forEach((b) => (b.onclick = () => { stype = b.dataset.k; $$("#stype button").forEach((x) => x.classList.toggle("on", x === b)); drawStock(); }));
  drawStock(); renderImgs();
  const sw = (c) => c.swatch ? `background:url('${esc(c.swatch)}') center/cover` : `background:${c.hex || "#888"}`;
  const drawCols = () => {
    $("#colBox").innerHTML = colors.map((c, i) => `<div class="colrow">
      <span class="swp" style="${sw(c)}"></span>
      <input data-i="${i}" data-k="name" value="${esc(c.name)}" placeholder="Name, e.g. Bred / Triple Black" maxlength="40">
      <button type="button" class="pick" data-pk="${i}" title="Pick color" style="background:${c.hex || "#888888"}"></button>
      <label class="btn ghost sm" title="Upload a pattern photo (shrunk to a small swatch)">Pattern<input type="file" accept="image/*" hidden data-sw="${i}"></label>
      <label class="btn ghost sm cimg" title="Photo shown when this color is hovered/picked">${c.image ? `<img src="${esc(c.image)}">` : "Photo"}<input type="file" accept="image/*" hidden data-im="${i}"></label>
      <button type="button" class="btn danger sm" data-rm="${i}">×</button></div>`).join("") || `<p class="mut" style="font-size:12px">No colors — listing is one style.</p>`;
    $$("#colBox [data-k]").forEach((el) => (el.oninput = () => { colors[el.dataset.i][el.dataset.k] = el.value; if (el.dataset.k === "hex") { colors[el.dataset.i].swatch = ""; el.closest(".colrow").querySelector(".swp").style.cssText = sw(colors[el.dataset.i]); } }));
    $$("#colBox [data-pk]").forEach((b) => (b.onclick = (e) => { e.stopPropagation(); openPicker(b, colors[b.dataset.pk].hex, (hx) => { const c = colors[b.dataset.pk]; c.hex = hx; c.swatch = ""; b.style.background = hx; b.closest(".colrow").querySelector(".swp").style.cssText = sw(c); }); }));
    $$("#colBox [data-rm]").forEach((b) => (b.onclick = () => { colors.splice(+b.dataset.rm, 1); drawCols(); drawStock(); }));
    $$("#colBox [data-k=name]").forEach((el) => (el.onchange = drawStock));
    $$("#colBox [data-sw]").forEach((el) => (el.onchange = async () => { try { toast("Uploading…"); colors[el.dataset.sw].swatch = await swatchUpload(el.files[0]); drawCols(); } catch (e) { toast(e.message); } }));
    $$("#colBox [data-im]").forEach((el) => (el.onchange = async () => { try { toast("Uploading…"); const u = await upload(el.files[0], "products"); colors[el.dataset.im].image = u; if (!imgs.includes(u)) { imgs.push(u); renderImgs(); } drawCols(); } catch (e) { toast(e.message); } }));
  };
  $("#addCol").onclick = () => { colors.push({ name: "", hex: "#888888", swatch: "", image: "", _st: {} }); drawCols(); drawStock(); $$("#colBox [data-k=name]").pop()?.focus(); };
  drawCols();
  const bulk = (p.bulk_own && p.bulk.length ? p.bulk : [{ qty: 10 }, { qty: 20 }, { qty: 50 }]).map((t) => ({ qty: t.qty, total: t.total || "", percent: t.percent || "" }));
  const PRESETS = { alo: [[10, 450], [20, 800], [50, 1750]], ess: [[10, 360], [20, 660], [50, 1400]] };
  const drawBulk = () => {
    const pr = sale({ price: +$("#pf").price.value || 0, discount: +$("#pf").discount.value || 0 }), cost = +$("#pf").cost.value || 0;
    $("#bulkBox").innerHTML = bulk.map((t, i) => {
      const each = +t.total > 0 && +t.qty > 0 ? Math.round(+t.total / +t.qty * 100) / 100 : +t.percent > 0 ? Math.round(pr * (100 - t.percent)) / 100 : 0;
      const prof = each && cost ? each - cost : null;
      return `<div class="tier"><span class="mut">Buy</span><input type="number" min="2" value="${t.qty}" data-i="${i}" data-k="qty"><span class="mut">for $</span><input type="number" min="0" step="0.01" placeholder="total" value="${t.total}" data-i="${i}" data-k="total"><span class="mut">or %</span><input type="number" min="0" max="90" placeholder="off" value="${t.percent}" data-i="${i}" data-k="percent"><button type="button" class="btn danger sm" data-rm="${i}">×</button><span class="mut bprev">${each ? money(each) + " each" + (prof != null ? ` · <b style="color:${prof >= 0 ? "#fff" : "#e5484d"}">${prof >= 0 ? "+" : "−"}${money(Math.abs(prof))}/pc</b>` : "") : ""}</span></div>`;
    }).join("");
    $$("#bulkBox input").forEach((el) => (el.onchange = () => { bulk[el.dataset.i][el.dataset.k] = el.value; if (el.dataset.k === "total" && +el.value > 0) bulk[el.dataset.i].percent = ""; if (el.dataset.k === "percent" && +el.value > 0) bulk[el.dataset.i].total = ""; drawBulk(); }));
    $$("#bulkBox [data-rm]").forEach((b) => (b.onclick = () => { bulk.splice(+b.dataset.rm, 1); drawBulk(); }));
    const mn = $("#marginNote"); if (mn) mn.textContent = cost && pr ? `Margin at full price: ${money(pr - cost)} per piece (${Math.round((pr - cost) / pr * 100)}%)` : "";
  };
  $$("[data-bp]").forEach((b) => (b.onclick = () => { bulk.length = 0; if (b.dataset.bp !== "clear") PRESETS[b.dataset.bp].forEach(([q, t]) => bulk.push({ qty: q, total: t, percent: "" })); else [10, 20, 50].forEach((q) => bulk.push({ qty: q, total: "", percent: "" })); drawBulk(); }));
  $("#addBulk").onclick = () => { const l = bulk[bulk.length - 1]; bulk.push({ qty: l ? +l.qty * 2 : 10, total: "", percent: "" }); drawBulk(); };
  $("#pf").cost.addEventListener("input", drawBulk);
  $("#pf").price.addEventListener("input", drawBulk); $("#pf").discount.addEventListener("input", drawBulk);
  drawBulk();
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
      featured: !!f.get("featured"), new_arrival: !!f.get("new_arrival"), active: !!f.get("active"), collections: f.getAll("col"), images: imgs, colors: colors.filter((c) => c.name.trim()).map(({ _st, ...c }) => c),
      bulk: bulk.filter((t) => +t.qty >= 2 && (+t.total > 0 || +t.percent > 0)).map((t) => ({ qty: +t.qty, total: +t.total > 0 ? +t.total : 0, percent: +t.total > 0 ? 0 : +t.percent })),
      cost: f.get("cost"),
      vstock: Object.fromEntries(colors.filter((c) => c.name.trim()).flatMap((c) => (SIZESETS[stype].length ? SIZESETS[stype] : [""]).map((z) => [c.name.trim() + "||" + z, c._st[z] || 0]))) }), "Listing saved");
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

// pattern photo -> 120px square center-crop swatch
async function swatchUpload(file) {
  const blob = await new Promise((res, rej) => { const img = new Image(); img.onerror = rej; img.onload = () => { const n = 120, m = Math.min(img.width, img.height), c = document.createElement("canvas"); c.width = c.height = n; c.getContext("2d").drawImage(img, (img.width - m) / 2, (img.height - m) / 2, m, m, 0, 0, n, n); c.toBlob(res, "image/jpeg", 0.85); URL.revokeObjectURL(img.src); }; img.src = URL.createObjectURL(file); });
  return (await api("/api/admin/upload?folder=swatches", { method: "POST", body: blob, headers: { "content-type": "image/jpeg" } })).url;
}

// custom color picker (no browser default UI)
const PALETTE = ["#000000","#1c1c1c","#3a3a3a","#6b6b6b","#a3a3a3","#d9d9d9","#f4f1ea","#ffffff",
  "#7a1f1f","#b3202a","#e0482b","#f08a24","#f2c230","#e8d9a8","#c8a97e","#8a5a3b",
  "#4a3728","#2f4a2a","#3f6b3a","#7c9a5c","#9fd3c7","#3b6ea8","#1f3a6b","#14213d",
  "#5b3a8a","#b48ac7","#e7a6b8","#d94f8a","#6b7d8c","#b8c4cc","#c0c0c0","#d4af37"];
function closePicker() { const d = document.getElementById("cpk"); if (d) d.parentNode.removeChild(d); }
function openPicker(anchor, cur, onPick) {
  closePicker();
  const d = document.createElement("div"); d.id = "cpk"; d.className = "cpk";
  d.innerHTML = `<div class="cpgrid">${PALETTE.map((h) => `<button type="button" data-h="${h}" style="background:${h}" class="${h === (cur || "").toLowerCase() ? "on" : ""}" title="${h}"></button>`).join("")}</div>
    <div class="cphex"><span class="cpprev" style="background:${cur}"></span><input maxlength="7" value="${cur || "#"}" spellcheck="false"><button type="button" class="btn sm">Use</button></div>`;
  document.body.append(d);
  const r = anchor.getBoundingClientRect(), w = 248;
  d.style.top = Math.max(10, Math.min(innerHeight - d.offsetHeight - 10, r.bottom + 6)) + "px"; d.style.left = Math.max(10, Math.min(innerWidth - w - 10, r.left)) + "px";
  const set = (h) => { onPick(h); closePicker(); };
  d.querySelectorAll("[data-h]").forEach((b) => (b.onclick = () => set(b.dataset.h)));
  const inp = d.querySelector("input"), pv = d.querySelector(".cpprev"), ok = (v) => /^#[0-9a-f]{6}$/i.test(v);
  const norm = () => { let v = inp.value.trim(); return v[0] === "#" ? v : "#" + v; };
  inp.oninput = () => { if (ok(norm())) pv.style.background = norm(); };
  const use = () => (ok(norm()) ? set(norm().toLowerCase()) : toast("Use a hex like #1f3a6b"));
  d.querySelector(".btn").onclick = use; inp.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); use(); } if (e.key === "Escape") closePicker(); };
  setTimeout(() => document.addEventListener("click", function off(e) { if (!d.contains(e.target)) { closePicker(); document.removeEventListener("click", off); } }), 0);
}

// ---------- automatic deals ----------
const scopeName = (d) => d.scope === "product" ? "Only: " + (D.products.find((p) => p.id === d.scope_id)?.name || "deleted listing") : d.scope === "collection" ? "Collection: " + (D.collections.find((c) => c.id === d.scope_id)?.name || "deleted collection") : "Whole store";
function renderDeals() {
  const td = new Date().toISOString().slice(0, 10);
  $("#dlGrid").innerHTML = (D.deals || []).map((d) => `<div class="pucard dealcard">
    <div class="row" style="justify-content:space-between"><span class="mut" style="font-size:12px">${esc(d.name || "Deal")}</span>${dealLive(d, td) ? '<span class="badge w">Live</span>' : d.active && d.starts > td ? '<span class="badge">Scheduled</span>' : '<span class="badge">Off</span>'}</div>
    <div class="big">${esc(dealLabel(d))}</div>
    <div class="mut" style="font-size:12px">${esc(scopeName(d))}${d.starts || d.ends ? ` · ${d.starts || "now"} → ${d.ends || "no end"}` : ""}</div>
    <div class="row" style="margin-top:12px"><button class="btn ghost sm" onclick="editDeal('${d.id}')">Edit</button>
    <button class="btn ghost sm" onclick="toggleDeal('${d.id}')">${d.active ? "Turn off" : "Turn on"}</button>
    <button class="btn danger sm" onclick="confirm('Delete this deal?')&&run(()=>del('/api/admin/promos/${d.id}'),'Deal deleted')">Delete</button></div></div>`).join("") || `<p class="mut" style="font-size:13px">No deals yet — click “New deal”.</p>`;
}
window.toggleDeal = (id) => { const d = D.deals.find((x) => x.id === id); run(() => post("/api/admin/promos", { ...d, active: !d.active }), d.active ? "Deal off" : "Deal live"); };
window.editDeal = function (id) {
  const d = (D.deals || []).find((x) => x.id === id) || { name: "", type: "bxgy", min_qty: 1, get_qty: 1, percent: 100, amount: 0, min_subtotal: 0, scope: "all", scope_id: "", starts: "", ends: "", active: 1 };
  let type = d.type, scope = d.scope || "all";
  const TYPES = [["bxgy", "Buy X, get Y", "BOGO, buy 2 get 1 half off…"], ["qty", "Buy more, save %", "Buy 2+, get 10% off…"], ["spend", "Spend & save", "Spend $200, get $20 off…"]];
  openDrawer(`<div class="head"><h2>${id ? "Edit deal" : "New deal"}</h2><button class="btn ghost sm" onclick="closeDrawer()">Close</button></div>
    <form id="dlf">
      <label>Deal type</label><div class="dtype">${TYPES.map(([k, l, h]) => `<button type="button" data-t="${k}" class="${type === k ? "on" : ""}"><b>${l}</b><span>${h}</span></button>`).join("")}</div>
      <div id="dlFields"></div>
      <label>Applies to</label><select name="scope"><option value="all">Whole store</option><option value="collection">One collection</option><option value="product">One listing</option></select>
      <div id="dlScope"></div>
      <div class="g2"><div><label>Starts (optional)</label><input type="date" name="starts" value="${d.starts || ""}"></div><div><label>Ends (optional)</label><input type="date" name="ends" value="${d.ends || ""}"></div></div>
      <label>Name (optional)</label><input name="name" value="${esc(d.name || "")}" maxlength="80" placeholder="e.g. Black Friday BOGO">
      <div class="checks" style="margin-top:12px"><label><input type="checkbox" name="active" ${d.active ? "checked" : ""}>Live</label></div>
      <div class="dprev" id="dlPrev"></div>
      <button class="btn" style="width:100%;margin-top:22px">Save deal</button>
    </form>`);
  const f = $("#dlf"); f.scope.value = scope;
  const num = (n, l, v, extra = "") => `<div><label>${l}</label><input name="${n}" type="number" min="0" step="any" value="${v ?? ""}" ${extra}></div>`;
  const drawFields = () => {
    $("#dlFields").innerHTML = type === "bxgy"
      ? `<div class="g3">${num("min_qty", "Buy (qty)", d.min_qty || 1)}${num("get_qty", "Get (qty)", d.get_qty || 1)}${num("percent", "% off those (100 = free)", d.percent || 100, 'max="100"')}</div>`
      : type === "qty" ? `<div class="g2">${num("min_qty", "Buy at least (qty)", d.min_qty || 2)}${num("percent", "% off", d.percent || 10, 'max="100"')}</div>`
      : `<div class="g3">${num("min_subtotal", "Spend at least ($)", d.min_subtotal || 100)}${num("amount", "$ off", d.amount || "")}${num("percent", "or % off", d.amount > 0 ? "" : d.percent || "", 'max="100"')}</div><p class="mut" style="font-size:12px">Fill $ off or % off.</p>`;
    $$("#dlFields input").forEach((i) => (i.oninput = prev)); prev();
  };
  const drawScope = () => {
    scope = f.scope.value;
    $("#dlScope").innerHTML = scope === "collection" ? `<select name="scope_id" style="margin-top:8px">${D.collections.map((c) => `<option value="${c.id}" ${c.id === d.scope_id ? "selected" : ""}>${esc(c.name)}</option>`).join("")}</select>`
      : scope === "product" ? `<select name="scope_id" style="margin-top:8px">${D.products.map((p) => `<option value="${p.id}" ${p.id === d.scope_id ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select>` : "";
    prev();
  };
  const vals = () => { const o = Object.fromEntries(new FormData(f)); return { ...d, ...o, type, active: !!f.active.checked, scope_id: o.scope_id || null }; };
  function prev() { const v = vals(); $("#dlPrev").innerHTML = `<span class="mut" style="font-size:11px;letter-spacing:.14em;text-transform:uppercase">Shoppers see</span><div style="margin-top:6px">${esc(dealLabel({ ...v, min_qty: +v.min_qty, get_qty: +v.get_qty, percent: +v.percent, amount: +v.amount, min_subtotal: +v.min_subtotal }))} · ${esc(scopeName(v))}</div>`; }
  $$(".dtype button").forEach((b) => (b.onclick = () => { type = b.dataset.t; $$(".dtype button").forEach((x) => x.classList.toggle("on", x === b)); drawFields(); }));
  f.scope.onchange = drawScope; f.oninput = prev;
  drawFields(); drawScope();
  f.onsubmit = async (e) => { e.preventDefault(); await run(() => post("/api/admin/promos", vals()), "Deal saved"); closeDrawer(); };
};
