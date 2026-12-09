# Fornacia

Pay-per-output AI compute on [Elysium](https://fornacia.com). Run open models for images, video, 3D and voice, pay per output in USDC (or with credit), and let AI agents pay per request with [x402](https://www.x402.org/). A wallet signature is the only account.

Live site: **https://fornacia.com** · X: [@fornacia](https://x.com/fornacia) · API: **https://api.fornacia.com** · Agent instructions: [`/skill.md`](https://api.fornacia.com/skill.md) · OpenAPI: [`/v1/openapi.json`](https://api.fornacia.com/v1/openapi.json)

## Repository

| Folder | What it is |
|---|---|
| [`gateway/`](gateway) | TypeScript API (Hono) and background workers: Sign-In with Ethereum, credit ledger, x402 payments, job queue on RunPod serverless GPUs, MCP server, public stats, hourly onchain receipts. |
| [`web/`](web) | The website and the signed-in app (Vite, React, Tailwind, wagmi + RainbowKit). Public pages are prerendered at build time. |
| [`contracts/`](contracts) | Solidity contracts for Elysium (Foundry): credits, usage receipts, price oracle, staking, fee splitter, holder distribution, buyback and burn. **Not deployed and not audited yet.** |
| [`workers/`](workers) | Python handlers for the GPU workers, one Docker image per model. |
| [`deploy/`](deploy) | Docker Compose for the gateway, database and website behind Traefik. |

## Quick start

```sh
# API with an in-memory database and a mock GPU provider
cd gateway && npm install && npm test && npm run dev

# website (talks to the live API by default; VITE_API_URL=/api uses the dev proxy)
cd web && npm install && npm run dev

# contracts
git submodule update --init --recursive
cd contracts && forge build && forge test
```

Configuration for the gateway is described in [`gateway/.env.example`](gateway/.env.example). Never commit a real `.env`.

## Security

- Every price is quoted before a job runs; failed jobs are refunded automatically.
- No custody: the gateway never holds user keys. Sign-in is a free signature (EIP-4361).
- User-supplied URLs are checked against private and internal networks in the gateway and again in the workers.
- The contracts are unaudited early software. Read [`contracts/README.md`](contracts/README.md) for roles and limits.

Found a vulnerability? Please report it privately to [@fornacia on X](https://x.com/fornacia) rather than opening a public issue.

## $FORN

$FORN is a utility token for paying for compute on Fornacia. It is not an investment, and nothing in this repository is financial advice or a promise of value. See the [terms](https://fornacia.com/terms).

## License

[MIT](LICENSE)
