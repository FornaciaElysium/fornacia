# Web

The Fornacia website and signed-in app: Vite, React 19, TypeScript, Tailwind v4, react-router, TanStack Query. Wallet sign-in uses wagmi and RainbowKit with Sign-In with Ethereum, mounted only under `/app` so the public pages never load wallet code.

## Commands

```sh
npm install
npm run dev        # dev server; set VITE_API_URL=/api to go through the local proxy
npm run build      # typecheck, build, then prerender the public pages (needs Edge or Chrome installed)
npm run lint
```

`npm run build` runs [`scripts/prerender.mjs`](scripts/prerender.mjs) after Vite: it opens every public route in a headless browser, saves the HTML to `dist/_p/`, and writes `sitemap.xml` and the share image `og.png`. Set `PRERENDER_BROWSER=chrome` to use Chrome instead of Edge.

## Settings (build time)

| Variable | Use |
|---|---|
| `VITE_API_URL` | API base URL (default `https://api.fornacia.com`) |
| `VITE_WALLETCONNECT_PROJECT_ID` | Reown/WalletConnect project id, public by design (see `.env.production`) |
| `VITE_LEDGER_PUBLIC` | `1` shows the public usage counters; off until launch |

## Layout

- `src/pages/` public pages; `src/pages/app/` the signed-in forge (jobs, outputs, account and API keys)
- `src/components/Swarm.tsx` the cursor animation that builds the page's wording
- `src/lib/seo.ts` titles and descriptions per route (also read by the prerender step and the sitemap)
- `nginx.conf`, `nginx-headers.conf` serving rules and security headers (strict CSP) for the Docker image
- Contract source shown at `/contracts` is read from `../contracts/src` at build time
