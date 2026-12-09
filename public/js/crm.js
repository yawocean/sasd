// CRM: order board (drag between stages), order detail with notes + payment, customers, tasks.
const STAGES = [["pending", "New"], ["confirmed", "Confirmed"], ["processing", "Packing"], ["shipped", "Shipped"], ["completed", "Completed"], ["cancelled", "Cancelled"]];
const OPEN = ["pending", "confirmed", "processing"];
const ageDays = (s) => (Date.now() - new Date(s.replace(" ", "T") + "Z")) / 864e5;
const ago = (s) => { const d = ageDays(s); return d < 1 / 24 ? Math.max(1, Math.round(d * 1440)) + "m" : d < 1 ? Math.round(d * 24) + "h" : Math.round(d) + "d"; };
const today = () => new Date().toISOString().slice(0, 10);

const _renderAll = renderAll;
renderAll = function () { _renderAll(); renderBoard(); renderCustomers(); renderTasks(); crmOverview(); if (window._openOrder) openOrder(window._openOrder, true); };

function crmOverview() {
  const unfilled = D.orders.filter((o) => OPEN.includes(o.status));
  const unpaid = D.orders.filter((o) => o.status !== "cancelled" && o.payment_status !== "paid");
  const openTasks = (D.tasks || []).filter((t) => !t.done);
  $("#ovStats").insertAdjacentHTML("beforeend", `<div><b>${unfilled.length}</b><span class="mut up">Unfilled orders</span></div><div><b>${unpaid.length}</b><span class="mut up">Awaiting payment</span></div><div><b>${openTasks.length}</b><span class="mut up">Open tasks</span></div>`);
}

// ---------- board ----------
["bSearch", "bDone", "bCan"].forEach((id) => ($("#" + id)[id === "bSearch" ? "oninput" : "onchange"] = renderBoard));
function renderBoard() {
  const q = $("#bSearch").value.toLowerCase().trim();
  const stages = STAGES.filter(([k]) => (k !== "completed" || $("#bDone").checked) && (k !== "cancelled" || $("#bCan").checked));
  const list = D.orders.filter((o) => !q || (o.confirmation_code + o.customer_name + o.customer_email + o.items.map((i) => i.product_name).join(" ")).toLowerCase().includes(q));
  const unf = D.orders.filter((o) => OPEN.includes(o.status));
  $("#bStats").innerHTML = [["Unfilled", unf.length], ["Unfilled value", money(unf.reduce((a, o) => a + o.total, 0))], ["Older than 3 days", unf.filter((o) => ageDays(o.created_at) > 3).length],
    ["Unpaid", D.orders.filter((o) => o.status !== "cancelled" && o.payment_status !== "paid").length], ["Shipped (7d)", D.orders.filter((o) => o.status === "shipped" && ageDays(o.created_at) < 7).length]]
    .map(([k, v]) => `<div><b>${v}</b><span class="mut up">${k}</span></div>`).join("");
  $("#board").style.setProperty("--cols", stages.length);
  $("#board").innerHTML = stages.map(([k, label]) => { const os = list.filter((o) => o.status === k); return `<div class="bcol" data-s="${k}"><h4>${label}<span>${os.length}</span></h4><div class="cards">${os.map(ocard).join("") || `<p class="mut" style="font-size:12px;padding:6px">Drop orders here</p>`}</div></div>`; }).join("");
  $$(".ocard").forEach((c) => {
    c.ondragstart = (e) => { e.dataTransfer.setData("text/plain", c.dataset.id); c.classList.add("drag"); };
    c.ondragend = () => c.classList.remove("drag");
    c.onclick = () => openOrder(c.dataset.id);
  });
  $$(".bcol").forEach((col) => {
    col.ondragover = (e) => { e.preventDefault(); col.classList.add("over"); };
    col.ondragleave = () => col.classList.remove("over");
    col.ondrop = (e) => { e.preventDefault(); col.classList.remove("over"); moveOrder(e.dataTransfer.getData("text/plain"), col.dataset.s); };
  });
}
function ocard(o) {
  const late = OPEN.includes(o.status) && ageDays(o.created_at) > 3, units = o.items.reduce((a, i) => a + i.quantity, 0);
  return `<div class="ocard" draggable="true" data-id="${o.id}">
    <div class="top"><b>${o.confirmation_code}</b><span>${money(o.total)}</span></div>
    <div>${esc(o.customer_name)}</div>
    <div class="mut" style="font-size:12px;margin-top:2px">${esc(o.items.map((i) => i.product_name).join(", ").slice(0, 70))}</div>
    <div class="sub"><span><span class="dot ${o.payment_status === "paid" ? "paid" : ""}"></span>${o.payment_status}${o.payment_method === "cash" ? " · CASH" : ""} · ${o.fulfillment}</span><span class="${late ? "late" : ""}">${units} item${units > 1 ? "s" : ""} · ${ago(o.created_at)}</span></div>
    ${o.notes_log.length ? `<div class="mut" style="font-size:11px;margin-top:6px">✎ ${o.notes_log.length} note${o.notes_log.length > 1 ? "s" : ""}</div>` : ""}</div>`;
}
async function moveOrder(id, s) {
  const o = D.orders.find((x) => x.id === id); if (!o || o.status === s) return;
  if (o.status === "cancelled") return toast("Cancelled orders can't be reopened");
  if (s === "cancelled" && !confirm(`Cancel ${o.confirmation_code}? Its items go back into stock.`)) return;
  await run(() => post(`/api/admin/orders/${id}/status`, { status: s }), `${o.confirmation_code} → ${s}`);
}

// ---------- order detail ----------
window.openOrder = (id, refresh) => {
  const o = D.orders.find((x) => x.id === id); if (!o) return;
  if (refresh && !$("#drawer").classList.contains("on")) return (window._openOrder = null);
  window._openOrder = id;
  const cust = D.orders.filter((x) => x.customer_email === o.customer_email);
  openDrawer(`<div class="head"><div><div class="up mut">${when(o.created_at)} · ${ago(o.created_at)} ago</div><h2 style="margin-top:6px">${o.confirmation_code}</h2></div><span><button class="btn danger sm" onclick="delOrder('${o.id}','${o.confirmation_code}')" style="margin-right:8px">Delete</button><button class="btn ghost sm" onclick="window._openOrder=null;closeDrawer()">Close</button></span></div>
    <label>Stage</label><div class="seg" style="flex-wrap:wrap">${STAGES.map(([k, l]) => `<button class="${o.status === k ? "on" : ""}" onclick="moveOrder('${o.id}','${k}')">${l}</button>`).join("")}</div>
    <label>Payment</label><div class="seg">${["unpaid", "paid", "refunded"].map((p) => `<button class="${o.payment_status === p ? "on" : ""}" onclick="run(()=>post('/api/admin/orders/${o.id}/payment',{payment_status:'${p}'}),'Marked ${p}')">${p}</button>`).join("")}</div>
    <div class="stockhint ${o.stock_taken ? "on" : ""}">${o.stock_taken ? "✓ Stock taken out of inventory" : "Stock not taken yet — it comes out when this order is <b>Paid</b> and at least <b>Confirmed</b>"}</div>
    <div class="g2" style="margin-top:24px">
      <div><div class="up mut">Customer</div><p style="margin-top:6px"><a href="#" onclick="openCustomer('${esc(o.customer_email)}');return false" style="border-bottom:1px solid #555">${esc(o.customer_name)}</a><br><a class="mut" href="mailto:${esc(o.customer_email)}?subject=Your order ${o.confirmation_code}">${esc(o.customer_email)}</a><br><span class="mut">${cust.length} order${cust.length > 1 ? "s" : ""} total</span>${o.zelle_name ? `<br><span class="zn">Zelle: ${esc(o.zelle_name)}</span>` : ""}</p></div>
      <div><div class="up mut">${o.fulfillment}</div><p style="margin-top:6px;white-space:pre-wrap">${esc(o.shipping_information || "Pickup — arrange time")}</p>${o.notes ? `<p class="mut" style="margin-top:6px">“${esc(o.notes)}”</p>` : ""}</div></div>
    <table style="margin-top:20px">${o.items.map((i) => `<tr><td><img class="th" src="${esc(i.image_url || "")}"></td><td>${esc(i.product_name)}${i.color ? " · " + esc(i.color) : ""}${i.size ? " · Size " + esc(i.size) : ""}</td><td class="mut">${money(i.unit_price)} × ${i.quantity}</td><td>${money(i.item_subtotal)}</td></tr>`).join("")}
      ${o.promo_discount ? `<tr><td></td><td class="mut">Deal ${esc(o.promo || "")}</td><td></td><td>−${money(o.promo_discount)}</td></tr>` : ""}${o.discount ? `<tr><td></td><td class="mut">Discount ${esc(o.discount_code || "")}</td><td></td><td>−${money(o.discount)}</td></tr>` : ""}<tr><td></td><td class="mut">Shipping</td><td></td><td>${money(o.shipping_cost)}</td></tr><tr><td></td><td><b>Total</b></td><td></td><td><b>${money(o.total)}</b></td></tr></table>
    <div class="row" style="margin-top:16px"><a class="btn ghost sm" href="mailto:${esc(o.customer_email)}?subject=${encodeURIComponent("Your order " + o.confirmation_code)}">Email customer</a><button class="btn ghost sm" onclick="quickTask('${o.confirmation_code}')">+ Task for this order</button><button class="btn ghost sm" onclick="navigator.clipboard?.writeText(${JSON.stringify(o.shipping_information || "").replace(/"/g, "&quot;")});toast('Address copied')">Copy address</button></div>
    <div class="up mut" style="margin-top:30px">Internal notes</div>
    <div class="notes">${o.notes_log.map((n) => `<div class="n">${esc(n.body)}<small>${when(n.created_at)} · <a href="#" onclick="run(()=>del('/api/admin/notes/${n.id}'));return false">delete</a></small></div>`).join("") || `<p class="mut" style="font-size:13px;margin:10px 0">No notes yet. Tracking numbers, payment refs, meetup spots…</p>`}</div>
    <form id="noteF" class="row" style="flex-wrap:nowrap"><input name="b" placeholder="Add a note…" autocomplete="off"><button class="btn sm">Add</button></form>`);
  $("#noteF").onsubmit = (e) => { e.preventDefault(); const b = e.target.b.value.trim(); if (b) run(() => post(`/api/admin/orders/${o.id}/notes`, { body: b })); };
};
window.moveOrder = moveOrder;
const _close = closeDrawer; window.closeDrawer = () => { window._openOrder = null; _close(); };

// ---------- customers ----------
$("#cuSearch").oninput = renderCustomers;
function customers() {
  const m = {};
  [...D.orders].reverse().forEach((o) => { const c = (m[o.customer_email] ||= { email: o.customer_email, orders: [], spent: 0 }); c.name = o.customer_name; c.orders.unshift(o); if (o.status !== "cancelled") c.spent += o.total; });
  (D.customers || []).forEach((c) => m[c.email] && Object.assign(m[c.email], { notes: c.notes, tags: c.tags }));
  return Object.values(m).sort((a, b) => b.orders[0].created_at.localeCompare(a.orders[0].created_at));
}
function renderCustomers() {
  const q = $("#cuSearch").value.toLowerCase().trim();
  const list = customers().filter((c) => !q || (c.name + c.email + (c.tags || "")).toLowerCase().includes(q));
  $("#cuRows").innerHTML = list.map((c) => `<tr style="cursor:pointer" onclick="openCustomer('${esc(c.email)}')">
    <td><b>${esc(c.name)}</b><div class="mut" style="font-size:12px">${esc(c.email)}</div></td>
    <td>${(c.tags || "").split(",").filter((t) => t.trim()).map((t) => `<span class="pill">${esc(t.trim())}</span>`).join(" ")}</td>
    <td>${c.orders.length}</td><td>${money(c.spent)}</td><td>${c.orders.filter((o) => OPEN.includes(o.status)).length || "—"}</td><td class="mut">${ago(c.orders[0].created_at)} ago</td></tr>`).join("")
    || `<tr><td colspan="6" class="mut" style="padding:40px;text-align:center">Customers appear here after their first order.</td></tr>`;
}
window.openCustomer = (email) => {
  const c = customers().find((x) => x.email === email); if (!c) return;
  window._openOrder = null;
  openDrawer(`<div class="head"><div><div class="up mut">Customer</div><h2 style="margin-top:6px">${esc(c.name)}</h2><a class="mut" href="mailto:${esc(c.email)}">${esc(c.email)}</a></div><button class="btn ghost sm" onclick="closeDrawer()">Close</button></div>
    <div class="stats" style="margin-bottom:10px"><div><b>${c.orders.length}</b><span class="mut up">Orders</span></div><div><b>${money(c.spent)}</b><span class="mut up">Lifetime</span></div><div><b>${money(c.spent / Math.max(1, c.orders.filter((o) => o.status !== "cancelled").length))}</b><span class="mut up">Avg order</span></div></div>
    <form id="cuF"><label>Tags (comma separated)</label><input name="tags" value="${esc(c.tags || "")}" placeholder="vip, local, size 10">
    <label>Notes</label><textarea name="notes" rows="4" placeholder="Sizes, preferences, how they pay…">${esc(c.notes || "")}</textarea>
    <button class="btn sm" style="margin-top:12px">Save</button></form>
    <div class="up mut" style="margin:28px 0 8px">Order history</div>
    <div class="feed">${c.orders.map((o) => `<div style="cursor:pointer" onclick="openOrder('${o.id}')"><span><b>${o.confirmation_code}</b> · ${esc(o.items.map((i) => i.product_name).join(", ").slice(0, 50))}</span><span class="mut">${money(o.total)} · ${o.status}</span></div>`).join("")}</div>`);
  $("#cuF").onsubmit = (e) => { e.preventDefault(); run(() => post("/api/admin/customers", { email: c.email, tags: e.target.tags.value, notes: e.target.notes.value }), "Customer saved"); };
};

// ---------- tasks ----------
$("#tkForm").onsubmit = (e) => { e.preventDefault(); const f = Object.fromEntries(new FormData(e.target)); run(() => post("/api/admin/tasks", f), "Task added"); e.target.reset(); };
window.quickTask = (code) => { closeDrawer(); $$("aside [data-p]").find((b) => b.dataset.p === "tasks").click(); $("#tkForm").order_code.value = code; $("#tkForm").title.focus(); };
function renderTasks() {
  const T = D.tasks || [], td = today();
  const row = (t) => `<div class="task ${t.done ? "done" : ""}"><input type="checkbox" ${t.done ? "checked" : ""} onchange="saveTask('${t.id}',{done:this.checked})">
    <span class="tt">${esc(t.title)}</span>
    <span class="meta">${t.priority !== "normal" ? `<span class="pill ${t.priority}">${t.priority}</span>` : ""}
      ${t.order_code ? `<a href="#" onclick="const o=D.orders.find(x=>x.confirmation_code==='${esc(t.order_code)}');o?openOrder(o.id):toast('Order not found');return false" style="border-bottom:1px solid #555">${esc(t.order_code)}</a>` : ""}
      ${t.due ? `<span class="${!t.done && t.due < td ? "over" : ""}">${t.due === td ? "Today" : t.due}</span>` : ""}
      <a href="#" onclick="run(()=>del('/api/admin/tasks/${t.id}'));return false">✕</a></span></div>`;
  const open = T.filter((t) => !t.done), done = T.filter((t) => t.done);
  $("#tkList").innerHTML = (open.length ? open.map(row).join("") : `<p class="mut" style="padding:20px 0">Nothing open. Nice.</p>`)
    + (done.length ? `<div class="up mut" style="margin:34px 0 4px">Done (${done.length})</div>${done.slice(0, 30).map(row).join("")}` : "");
}
window.saveTask = (id, patchv) => { const t = D.tasks.find((x) => x.id === id); run(() => post("/api/admin/tasks", { ...t, ...patchv })); };
