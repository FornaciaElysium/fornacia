// After `vite build`: render every public route in a real browser and save its HTML, so crawlers and
// link previews get the words, the title and the description without running the app. Also writes
// sitemap.xml and the 1200x630 share image (og.png).
//
//   node scripts/prerender.mjs [distDir]
//
// Output: <dist>/_p/index.html for "/", <dist>/_p/<route>.html for the rest (nginx serves them).
// The bare <dist>/index.html stays the app shell for /app and unknown paths.
// Uses the installed Microsoft Edge or Chrome through playwright-core (no browser download).
import { createServer } from "node:http";
import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from "node:fs";
import { join, extname, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, "..", process.argv[2] ?? "dist");
const SITE = "https://fornacia.com";
const API = "https://api.fornacia.com";

// the public routes are the keys of ROUTE_META in src/lib/seo.ts
const seo = readFileSync(join(here, "../src/lib/seo.ts"), "utf8");
const block = seo.slice(seo.indexOf("ROUTE_META"), seo.indexOf("const APP"));
const routes = [...block.matchAll(/^ {2}"(\/[a-z0-9-]*)": \{/gm)].map((m) => m[1]);
if (!routes.includes("/") || routes.length < 5) throw new Error(`could not read routes from seo.ts: ${routes}`);

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".woff": "font/woff", ".json": "application/json", ".webp": "image/webp", ".jpg": "image/jpeg" };
const shell = readFileSync(join(dist, "index.html"));
const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
  const file = join(dist, path);
  if (path !== "/" && existsSync(file) && statSync(file).isFile()) {
    res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
    return res.end(readFileSync(file));
  }
  res.writeHead(200, { "content-type": "text/html" });
  res.end(shell);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch({ channel: process.env.PRERENDER_BROWSER ?? "msedge", headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
// the live API only allows its own origin; fetch it from here and hand it to the page
await ctx.route(`${API}/**`, async (route) => {
  const r = await route.fetch();
  await route.fulfill({ response: r, headers: { ...r.headers(), "access-control-allow-origin": "*" } });
});

mkdirSync(join(dist, "_p"), { recursive: true });
const problems = [];
for (const route of routes) {
  const page = await ctx.newPage();
  page.on("pageerror", (e) => problems.push(`${route}: ${e.message}`));
  await page.goto(base + route, { waitUntil: "networkidle" });
  // walk down once so lazy parts mount, then let data settle
  const h = await page.evaluate(() => document.body.scrollHeight);
  for (let y = 0; y < h; y += 700) await page.evaluate((v) => window.scrollTo(0, v), y);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(600);
  let html = await page.evaluate(() => {
    const d = document.documentElement.cloneNode(true);
    d.className = "no-js"; // main.tsx removes it; until then nothing waits on a reveal
    d.querySelectorAll("[data-swarm-overlay]").forEach((e) => e.remove());
    d.querySelectorAll("[data-swarm-done]").forEach((e) => e.removeAttribute("data-swarm-done"));
    d.querySelectorAll(".swarm-etch, .swarm-lock").forEach((e) => e.classList.remove("swarm-etch", "swarm-lock"));
    d.querySelectorAll("[data-in]").forEach((e) => e.removeAttribute("data-in"));
    return "<!doctype html>\n" + d.outerHTML;
  });
  // Vite's preload helper writes absolute URLs of this local server: make every one site-relative
  html = html.split(base).join("");
  if (html.includes("127.0.0.1")) problems.push(`${route}: a local address is left in the snapshot`);
  if (!html.includes("<h1")) problems.push(`${route}: no h1 in the snapshot`);
  writeFileSync(join(dist, "_p", route === "/" ? "index.html" : `${route.slice(1)}.html`), html);
  console.log(`prerendered ${route} (${(html.length / 1024).toFixed(0)} KB)`);
  await page.close();
}

// sitemap
const day = new Date().toISOString().slice(0, 10);
writeFileSync(
  join(dist, "sitemap.xml"),
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${routes
    .map((r) => `  <url><loc>${SITE}${r}</loc><lastmod>${day}</lastmod></url>`)
    .join("\n")}\n</urlset>\n`,
);
console.log(`sitemap.xml: ${routes.length} urls`);

// share image: the site's own seal and type, 1200x630
{
  const page = await ctx.newPage();
  await page.goto(base + "/token", { waitUntil: "networkidle" });
  const seal = await page.evaluate(() => {
    const s = [...document.querySelectorAll("svg")].find((e) => e.querySelector("textPath"));
    return s ? s.outerHTML : "";
  });
  await page.setViewportSize({ width: 1200, height: 630 });
  await page.evaluate((seal) => {
    document.documentElement.className = "";
    document.body.innerHTML = `
      <div id="og" style="position:fixed;inset:0;background:#051114;overflow:hidden;font-family:'IBM Plex Sans',sans-serif">
        <div style="position:absolute;inset:0;background-image:linear-gradient(rgb(108 203 227/.05) 1px,transparent 1px),linear-gradient(90deg,rgb(108 203 227/.05) 1px,transparent 1px);background-size:60px 60px"></div>
        <div style="position:absolute;right:-160px;top:-120px;width:760px;height:760px;border-radius:50%;background:radial-gradient(closest-side,rgb(35 127 153/.35),transparent)"></div>
        <div style="position:absolute;right:70px;top:95px;width:440px;height:440px">${seal.replace(/<svg /, '<svg style="width:100%;height:100%" ')}</div>
        <div style="position:absolute;left:72px;top:64px;display:flex;align-items:center;gap:14px">
          <svg viewBox="0 0 32 32" width="40" height="40"><path fill-rule="evenodd" fill="#6CCBE3" d="M9,3 H23 L26,6 V29 H6 V6 Z M11.5,29 V18.5 A4.5,4.5 0 0 1 20.5,18.5 V29 Z"/><rect x="10" y="8" width="12" height="1.6" fill="#051114"/><g fill="#6CCBE3"><rect x="2" y="10" width="3" height="1.8"/><rect x="2" y="14.5" width="3" height="1.8"/><rect x="2" y="19" width="3" height="1.8"/><rect x="27" y="10" width="3" height="1.8"/><rect x="27" y="14.5" width="3" height="1.8"/><rect x="27" y="19" width="3" height="1.8"/></g><path d="M16,20 L18.4,24.4 L16,28.6 L13.6,24.4Z" fill="#EB7A42"/></svg>
          <span style="font-family:Cinzel,serif;font-weight:600;font-size:26px;letter-spacing:.26em;color:#F1EFE7">FORNACIA</span>
        </div>
        <div style="position:absolute;left:72px;top:190px;width:640px;font-family:'Cormorant Garamond',serif;font-weight:500;font-size:92px;line-height:.98;color:#F1EFE7;letter-spacing:-.01em">
          Compute,<br/><em style="color:#6CCBE3;font-style:italic">forged</em> on Elysium.
        </div>
        <div style="position:absolute;left:72px;top:418px;width:600px;font-size:25px;line-height:1.45;color:#AFC0C2">
          Pay-per-output AI for images, video, 3D and voice. Agents pay with x402. Your wallet is the account.
        </div>
        <div style="position:absolute;left:72px;right:72px;bottom:52px;display:flex;justify-content:space-between;font-family:'IBM Plex Mono',monospace;font-size:19px;letter-spacing:.14em;text-transform:uppercase;color:#7F979A">
          <span>fornacia.com</span><span style="color:#C9A06A">$FORN · launches on Montra</span>
        </div>
      </div>`;
  }, seal);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(400);
  await page.locator("#og").screenshot({ path: join(dist, "og.png") });
  console.log(`og.png${seal ? "" : " (no seal found)"}`);
  await page.close();
}

await browser.close();
server.close();
if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
