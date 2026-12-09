# North Jersey Resells: setup

Everything runs on Cloudflare: the site and API on a **Worker**, the data in **D1** (`njr-store`, already created with tables) and the photos in **R2** (`njr-media`).

## One-time steps
1. Install Node 18+ and log in to Cloudflare: `npx wrangler login`
2. Turn on **R2** in the Cloudflare dashboard (R2 → Get started). Then run: `npx wrangler r2 bucket create njr-media`
3. Set the admin password. It is stored hashed, never in the code:
   ```
   node scripts/hash-password.mjs "pick-a-long-password"
   npx wrangler secret put ADMIN_PASSWORD_HASH     # paste the line printed above
   ```
4. Order emails (optional but recommended). You need a domain on Cloudflare:
   - Dashboard → your domain → Email → Email Routing → enable, and add + verify your Gmail as a destination.
   - In `wrangler.toml`, set `ADMIN_EMAIL` (your verified Gmail) and `MAIL_FROM` (e.g. `orders@yourdomain.com`).
   - Without this, orders still save and show in the admin; no email is sent.
5. Deploy: `npx wrangler deploy`

The site is then at `https://northjersey-resells.<your-subdomain>.workers.dev`, and the admin at `/admin.html`.

## Run locally
```
npx wrangler d1 execute njr-store --local --file=schema.sql
echo 'ADMIN_PASSWORD_HASH="<hash from step 3>"' > .dev.vars
npx wrangler dev
```
Open http://localhost:8787 (store) and http://localhost:8787/admin.html (admin).

## Notes
- Orders are **unpaid order requests**. A payment provider (e.g. Stripe Checkout) can be added later in `placeOrder` in `src/worker.js`.
- Placing an order checks stock and takes it off in a single database transaction, so two buyers can't get the same last item. Cancelling an order in the admin puts its stock back, once.
- Logins are limited to 5 tries per 15 minutes per IP address. The session is a secure, script-proof cookie that lasts 7 days.
