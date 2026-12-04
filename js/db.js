// Shared Supabase client + helpers (used by store and admin).
(function () {
  const c = window.NJR_CONFIG || {};
  window.CONFIGURED = !!(c.SUPABASE_URL && c.SUPABASE_ANON_KEY);
  window.sb = CONFIGURED ? supabase.createClient(c.SUPABASE_URL, c.SUPABASE_ANON_KEY) : null;
  window.$ = (s, r = document) => r.querySelector(s);
  window.$$ = (s, r = document) => [...r.querySelectorAll(s)];
  window.esc = (s) => String(s ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
  window.money = (n) => "$" + Number(n || 0).toFixed(2).replace(/\.00$/, "");
  window.toast = (m) => { let t = $("#toast"); if (!t) { t = document.createElement("div"); t.id = "toast"; t.className = "toast"; document.body.append(t); } t.textContent = m; t.classList.add("on"); clearTimeout(t._t); t._t = setTimeout(() => t.classList.remove("on"), 2600); };
  // Resize client-side, then upload to Supabase Storage. Returns public URL.
  window.uploadImage = async (file, folder) => {
    const blob = await new Promise((res) => {
      const img = new Image();
      img.onload = () => { const m = 1800, s = Math.min(1, m / Math.max(img.width, img.height)), cv = document.createElement("canvas"); cv.width = img.width * s; cv.height = img.height * s; cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height); cv.toBlob(res, "image/jpeg", 0.85); URL.revokeObjectURL(img.src); };
      img.src = URL.createObjectURL(file);
    });
    const path = `${folder}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`;
    const { error } = await sb.storage.from("media").upload(path, blob, { contentType: "image/jpeg" });
    if (error) throw error;
    return sb.storage.from("media").getPublicUrl(path).data.publicUrl;
  };
})();
