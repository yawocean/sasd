// Contact form: validates, rate-limits per email, stores, and emails the admin.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type" };
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const j = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, "content-type": "application/json" } });
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    const { name, email, message } = await req.json();
    const n = String(name || "").trim(), e = String(email || "").trim().toLowerCase(), m = String(message || "").trim();
    if (!n || n.length > 120 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) || m.length < 2 || m.length > 4000) return j({ error: "Please fill every field correctly." }, 400);
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { count } = await db.from("contact_messages").select("id", { count: "exact", head: true }).eq("email", e).gte("created_at", new Date(Date.now() - 10 * 60e3).toISOString());
    if ((count || 0) >= 3) return j({ error: "Too many messages. Try again later." }, 429);
    await db.from("contact_messages").insert({ name: n, email: e, message: m });
    await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${Deno.env.get("RESEND_API_KEY")}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: Deno.env.get("MAIL_FROM") || "Site <onboarding@resend.dev>", to: Deno.env.get("ADMIN_EMAIL"), reply_to: e, subject: `Message from ${n}`, html: `<p><b>${esc(n)}</b> (${esc(e)})</p><p>${esc(m).replace(/\n/g, "<br>")}</p>` }),
    });
    return j({ ok: true });
  } catch (err) { return j({ error: String(err) }, 500); }
});
