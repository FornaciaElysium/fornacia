import { BRAND } from "./brand";

export const SITE = `https://${BRAND.domain}`;
const T = BRAND.ticker;

type Meta = { title: string; description: string; noindex?: boolean };

/** Title and description per public route. The prerender step and the sitemap read this list too. */
export const ROUTE_META: Record<string, Meta> = {
  "/": {
    title: `${BRAND.name} · Pay-per-output AI compute on Elysium`,
    description:
      "Open models for image, video, 3D and voice, paid per output and quoted before they run. AI agents pay per request in USDC with x402. No subscription, no card: your wallet is the account.",
  },
  "/models": {
    title: `Models · ${BRAND.name}`,
    description: "Open-weight models for image, video, 3D and voice. One price per output, quoted before it runs and refunded if it fails.",
  },
  "/gpus": {
    title: `GPU rental · ${BRAND.name}`,
    description: `Rent a whole GPU, 24 to 180 GB, billed per minute from ${BRAND.name} credit.`,
  },
  "/gallery": {
    title: `Gallery & weekly contest · ${BRAND.name}`,
    description: `Images and clips forged on ${BRAND.name}. Every week the entries with the most $${BRAND.ticker} holder votes win forge credit.`,
  },
  "/developers": {
    title: `Developers · ${BRAND.name}`,
    description: "REST API, OpenAPI spec, MCP tools and x402. Agents pay per request in USDC on HyperEVM or Elysium, with no account and no API key.",
  },
  "/pricing": {
    title: `Pricing · ${BRAND.name}`,
    description: "Pay for the output, nothing else. No plan, no seat, no minimum: list prices in dollars, quoted before the job runs and refunded if it fails.",
  },
  "/token": {
    title: `$${T} · ${BRAND.name}`,
    description: `$${T} is the utility token of ${BRAND.name}: 25% more compute credit when you pay with it, ranks with free daily output, and a burn on every use. Live on Montra, Elysium.`,
  },
  "/ledger": {
    title: `Public ledger · ${BRAND.name}`,
    description: `The wallets and contracts that take payments on ${BRAND.name}, listed for anyone to check on an explorer.`,
  },
  "/roadmap": {
    title: `Roadmap · ${BRAND.name}`,
    description: `What is live on ${BRAND.name} today and what comes next, one milestone at a time.`,
  },
  "/docs": {
    title: `Docs · ${BRAND.name}`,
    description: `How to use ${BRAND.name}: wallet sign-in, API keys, credits, every model and its inputs, the REST API, x402, MCP, GPU rental, the $${T} token and the contracts.`,
  },
  "/contracts": {
    title: `Contract source · ${BRAND.name}`,
    description: `The full Solidity source of every ${BRAND.name} contract, with file hashes. Deployed on Elysium, not yet audited.`,
  },
  "/terms": { title: `Terms of use · ${BRAND.name}`, description: `The rules for using ${BRAND.name}: credits, refunds, acceptable use and the $${T} token.` },
  "/privacy": { title: `Privacy · ${BRAND.name}`, description: `What ${BRAND.name} stores when you use the forge, what is public onchain, and what is never collected.` },
};

const APP: Meta = { title: `Forge · ${BRAND.name}`, description: ROUTE_META["/"].description, noindex: true };
const MISSING: Meta = { title: `Not found · ${BRAND.name}`, description: ROUTE_META["/"].description, noindex: true };

/** The signed-in app: /app and below only (not /apple), matched without case like the router does. */
export const isAppPath = (path: string) => /^\/app(\/|$)/i.test(path);

export const metaFor = (path: string): Meta => ROUTE_META[path] ?? (isAppPath(path) ? APP : MISSING);

function tag(sel: string, make: () => HTMLElement) {
  let el = document.head.querySelector<HTMLElement>(sel);
  if (!el) {
    el = make();
    document.head.appendChild(el);
  }
  return el;
}
const meta = (attr: "name" | "property", key: string, content: string) =>
  tag(`meta[${attr}="${key}"]`, () => {
    const m = document.createElement("meta");
    m.setAttribute(attr, key);
    return m;
  }).setAttribute("content", content);

/** Keep the head in step with the route, so shared links and the prerendered pages say the right thing. */
export function applyMeta(path: string) {
  const m = metaFor(path);
  const url = SITE + (path === "/" ? "/" : path);
  document.title = m.title;
  meta("name", "description", m.description);
  meta("property", "og:title", m.title);
  meta("property", "og:description", m.description);
  meta("property", "og:url", url);
  meta("name", "twitter:title", m.title);
  meta("name", "twitter:description", m.description);
  const robots = document.head.querySelector('meta[name="robots"]');
  if (m.noindex) meta("name", "robots", "noindex");
  else robots?.remove();
  const canon = document.head.querySelector('link[rel="canonical"]');
  if (m.noindex) canon?.remove();
  else
    tag('link[rel="canonical"]', () => {
      const l = document.createElement("link");
      l.rel = "canonical";
      return l;
    }).setAttribute("href", url);
}
