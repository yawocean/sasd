// Usage: node scripts/hash-password.mjs "your-password"
// Paste the output into: npx wrangler secret put ADMIN_PASSWORD_HASH
import { webcrypto as c } from "node:crypto";
const pw = process.argv[2];
if (!pw || pw.length < 10) { console.error("Give a password of at least 10 characters."); process.exit(1); }
const salt = c.getRandomValues(new Uint8Array(16)), it = 100000;
const key = await c.subtle.importKey("raw", new TextEncoder().encode(pw), "PBKDF2", false, ["deriveBits"]);
const bits = await c.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: it }, key, 256);
const b = (x) => Buffer.from(x).toString("base64");
console.log(`pbkdf2$${it}$${b(salt)}$${b(bits)}`);
