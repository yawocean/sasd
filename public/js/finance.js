// Finance: revenue, profit, inventory value and potential profit. Cost per piece is set per product (private).
const _ra3 = renderAll;
renderAll = function () { _ra3(); renderFinance(); };
$("#fRange").onchange = renderFinance;

const fmt = (n) => (n < 0 ? "−" : "") + "$" + Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const rangeStart = (k) => { const d = new Date(); if (k === "today") d.setHours(0, 0, 0, 0); else if (k === "7") d.setDate(d.getDate() - 7); else if (k === "30") d.setDate(d.getDate() - 30); else return 0; return d.getTime(); };
const baseUnit = (p) => (p.sale_price != null ? p.sale_price : p.price);
// lowest per-piece price any bulk tier gives
const floorUnit = (p) => (p.bulk || []).reduce((m, t) => Math.min(m, Math.min(baseUnit(p), t.total > 0 ? t.total / t.qty : baseUnit(p) * (100 - t.percent) / 100)), baseUnit(p));

function renderFinance() {
  const from = rangeStart($("#fRange").value), prod = Object.fromEntries(D.products.map((p) => [p.id, p]));
  const inRange = (o) => new Date(o.created_at.replace(" ", "T") + "Z").getTime() >= from;
  const live = D.orders.filter((o) => o.status !== "cancelled" && inRange(o));
  const paid = live.filter((o) => o.payment_status === "paid"), pending = live.filter((o) => o.payment_status === "unpaid");
  let revenue = 0, fees = 0, goods = 0, cogs = 0, units = 0, unknownCost = 0; const per = {};
  for (const o of paid) {
    revenue += o.total; fees += o.shipping_cost || 0;
    goods += o.subtotal - (o.promo_discount || 0) - (o.discount || 0);
    for (const it of o.items) {
      const c = it.cost != null ? it.cost : prod[it.product_id]?.cost, q = it.quantity; units += q;
      if (c == null) unknownCost += q; else cogs += c * q;
      const r = (per[it.product_id] ||= { units: 0, rev: 0, cost: 0, miss: 0 }); r.units += q; r.rev += it.item_subtotal; if (c == null) r.miss += q; else r.cost += c * q;
    }
  }
  const profit = goods - cogs, margin = goods > 0 ? profit / goods * 100 : 0;
  const card = (v, l, sub) => `<div><b>${v}</b><span class="mut up">${l}</span>${sub ? `<em class="fsub">${sub}</em>` : ""}</div>`;
  $("#fSales").innerHTML = card(fmt(revenue), "Revenue (paid)", `${paid.length} paid order${paid.length === 1 ? "" : "s"}`)
    + card(fmt(profit), "Profit", unknownCost ? `excl. ${unknownCost} pc with no cost set` : "after cost of goods")
    + card(margin.toFixed(1) + "%", "Margin", "profit ÷ product sales")
    + card(fmt(cogs), "Cost of goods", `${units} pieces sold`)
    + card(fmt(pending.reduce((a, o) => a + o.total, 0)), "Awaiting payment", `${pending.length} unpaid order${pending.length === 1 ? "" : "s"}`)
    + card(fmt(fees), "Delivery / shipping fees", "included in revenue")
    + card(paid.length ? fmt(revenue / paid.length) : "$0.00", "Avg order", "paid orders")
    + card(String(live.length), "Orders (not cancelled)", `${D.orders.filter((o) => o.status === "cancelled" && inRange(o)).length} cancelled`);

  // inventory (right now, not date-filtered)
  let stockUnits = 0, costVal = 0, retail = 0, potential = 0, floorPot = 0, missing = 0;
  for (const p of D.products) {
    const q = p.quantity || 0, u = baseUnit(p); stockUnits += q; retail += q * u;
    if (p.cost == null) { if (q) missing++; continue; }
    costVal += q * p.cost; potential += q * (u - p.cost); floorPot += q * (floorUnit(p) - p.cost);
  }
  const allTime = D.orders.filter((o) => o.status !== "cancelled" && o.payment_status === "paid");
  let realized = 0;
  for (const o of allTime) { let c = 0; for (const it of o.items) { const k = it.cost != null ? it.cost : prod[it.product_id]?.cost; if (k != null) c += k * it.quantity; } realized += o.subtotal - (o.promo_discount || 0) - (o.discount || 0) - c; }
  $("#fInv").innerHTML = card(String(stockUnits), "Units in stock", `${D.products.filter((p) => p.quantity > 0).length} listings`)
    + card(fmt(costVal), "Stock cost", "what you paid")
    + card(fmt(retail), "Stock value (retail)", "if all sold at listed price")
    + card(fmt(potential), "Total potential profit", "all stock at listed price")
    + card(fmt(floorPot), "Potential at bulk price", "if all sold at your lowest bulk tier")
    + card(fmt(realized + potential), "Projected total profit", `${fmt(realized)} made + ${fmt(potential)} potential`);
  $("#fWarn").innerHTML = missing ? `<div class="stockhint" style="margin:18px 0">⚠ ${missing} listing${missing > 1 ? "s have" : " has"} no cost set, so profit and potential profit leave ${missing > 1 ? "them" : "it"} out. Type the cost per piece in the table below.</div>` : "";

  $("#fRows").innerHTML = D.products.map((p) => {
    const u = baseUnit(p), r = per[p.id] || { units: 0, rev: 0, cost: 0, miss: 0 }, hasC = p.cost != null;
    const prof = r.rev - r.cost;
    return `<tr><td><b>${esc(p.name)}</b><div class="mut" style="font-size:12px">${p.quantity} in stock${(p.bulk || []).length ? " · bulk " + p.bulk.map((t) => t.qty + "+").join("/") : ""}</div></td>
      <td>${money(u)}</td>
      <td><input class="costin" type="number" step="0.01" min="0" value="${hasC ? p.cost : ""}" placeholder="set" onchange="setCost('${p.id}',this.value)"></td>
      <td>${hasC ? `${fmt(u - p.cost)} <span class="mut">(${u ? Math.round((u - p.cost) / u * 100) : 0}%)</span>` : '<span class="mut">—</span>'}</td>
      <td>${r.units}</td><td>${fmt(r.rev)}</td><td>${r.units && !r.miss ? fmt(prof) : r.units ? '<span class="mut">needs cost</span>' : '<span class="mut">—</span>'}</td>
      <td>${hasC ? fmt(p.quantity * (u - p.cost)) : '<span class="mut">needs cost</span>'}</td></tr>`;
  }).join("") || `<tr><td colspan="8" class="mut" style="padding:30px;text-align:center">No listings yet.</td></tr>`;
}
window.setCost = (id, v) => run(() => patch("/api/admin/products/" + id, { cost: v }), "Cost saved");
