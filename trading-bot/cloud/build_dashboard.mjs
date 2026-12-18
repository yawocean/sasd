// Wraps dashboard.html into dashboard.js so the Worker can serve it.
// Run after editing dashboard.html:  node cloud/build_dashboard.mjs
import { readFileSync, writeFileSync } from "node:fs";

const dir = new URL(".", import.meta.url);
const html = readFileSync(new URL("dashboard.html", dir), "utf8");
writeFileSync(new URL("dashboard.js", dir),
  "// GENERATED from dashboard.html by build_dashboard.mjs. Edit the .html, then rebuild.\n" +
  `export const DASHBOARD_HTML = ${JSON.stringify(html)};\n`);
console.log(`dashboard.js written (${html.length} chars)`);
