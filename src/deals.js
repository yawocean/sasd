// Automatic deals (shared logic: the Worker runs the same code from src/deals.js).
// lines: [{pid, price, qty, collections:[]}]. The single best deal for the cart wins.
function dealLive(d, today) { return !!d.active && (!d.starts || d.starts <= today) && (!d.ends || d.ends >= today); }
function dealFits(d, l) { return d.scope === "product" ? l.pid === d.scope_id : d.scope === "collection" ? (l.collections || []).includes(d.scope_id) : true; }
function dealLabel(d) {
  const pct = (p) => (+p >= 100 ? "free" : `${+p}% off`);
  if (d.type === "bxgy") return `Buy ${d.min_qty}, get ${d.get_qty} ${pct(d.percent)}`;
  if (d.type === "qty") return `Buy ${d.min_qty}+, get ${+d.percent}% off`;
  if (d.type === "spend") return `Spend $${+d.min_subtotal}, get ${+d.amount > 0 ? "$" + +d.amount + " off" : +d.percent + "% off"}`;
  return d.name;
}
function dealAmount(d, lines) {
  const units = [];
  lines.filter((l) => dealFits(d, l)).forEach((l) => { for (let i = 0; i < l.qty; i++) units.push(l.price); });
  if (!units.length) return 0;
  const sub = units.reduce((a, b) => a + b, 0);
  if (d.type === "bxgy") {
    const buy = Math.max(1, +d.min_qty || 1), get = Math.max(1, +d.get_qty || 1);
    const free = Math.floor(units.length / (buy + get)) * get;
    units.sort((a, b) => a - b); // the cheapest units get the deal
    return units.slice(0, free).reduce((a, b) => a + b, 0) * Math.min(100, +d.percent || 100) / 100;
  }
  if (d.type === "qty") return units.length >= Math.max(1, +d.min_qty || 1) ? sub * Math.min(100, +d.percent || 0) / 100 : 0;
  if (d.type === "spend") return sub >= (+d.min_subtotal || 0) ? Math.min(sub, +d.amount > 0 ? +d.amount : sub * Math.min(100, +d.percent || 0) / 100) : 0;
  return 0;
}
function bestDeal(deals, lines, today) {
  let best = null;
  for (const d of deals || []) {
    if (!dealLive(d, today)) continue;
    const a = Math.round(dealAmount(d, lines) * 100) / 100;
    if (a > 0 && (!best || a > best.amount)) best = { id: d.id, name: d.name || dealLabel(d), amount: a };
  }
  return best;
}
export { bestDeal, dealLabel, dealLive, dealFits };
