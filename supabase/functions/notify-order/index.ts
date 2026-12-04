// Emails the admin about a new order. Safe to call publicly: it only sends once per order (notified flag).
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type" };
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const j = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "content-type": "application/json" } });
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const { code } = await req.json();
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    // claim the notification atomically so it only goes out once
    const { data: o } = await db.from("orders").update({ notified: true }).eq("confirmation_code", String(code).toUpperCase()).eq("notified", false).select().maybeSingle();
    if (!o) return j({ ok: true, skipped: true });
    const { data: items } = await db.from("order_items").select("*").eq("order_id", o.id);
    const rows = (items || []).map((i) => `<tr><td>${i.image_url ? `<img src="${esc(i.image_url)}" width="64">` : ""}</td><td>${esc(i.product_name)}${i.image_url ? `<br><a href="${esc(i.image_url)}">image</a>` : ""}</td><td>$${i.unit_price}</td><td>×${i.quantity}</td><td>$${i.item_subtotal}</td></tr>`).join("");
    const html = `<h2>New order ${esc(o.confirmation_code)}</h2><p><b>Unpaid order request</b> — ${new Date(o.created_at).toLocaleString("en-US", { timeZone: "America/New_York" })}</p>
<p>${esc(o.customer_name)} · ${esc(o.customer_email)}<br>Fulfillment: ${esc(o.fulfillment)}<br>${esc(o.shipping_information)}<br>${esc(o.notes)}</p>
<table cellpadding="6" border="1" style="border-collapse:collapse">${rows}</table>
<p>Subtotal $${o.subtotal}<br>Shipping $${o.shipping_cost}<br><b>Total $${o.total}</b></p>`;
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${Deno.env.get("RESEND_API_KEY")}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: Deno.env.get("MAIL_FROM") || "Orders <onboarding@resend.dev>", to: Deno.env.get("ADMIN_EMAIL"), reply_to: o.customer_email, subject: `New order ${o.confirmation_code} — $${o.total}`, html }),
    });
    if (!r.ok) { await db.from("orders").update({ notified: false }).eq("id", o.id); throw new Error(await r.text()); }
    return j({ ok: true });
  } catch (e) { return j({ error: String(e) }, 500); }
});
