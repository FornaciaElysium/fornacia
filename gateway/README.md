# Gateway

HTTP API + background workers between users, the Elysium contracts and the GPU provider.

## Run

```sh
npm install
npm test          # in-memory Postgres (PGlite), mock GPU provider and pods
npm run dev       # mock GPU provider, no chain keys needed
```

Copy `.env.example` to `.env` for real settings. Every token feature stays idle until its contract
address is set, so the gateway runs the same before and after launch.

## API (v1)

| Route | Auth | |
|---|---|---|
| `GET /v1/health`, `/v1/models`, `/v1/pricing` | – | status, catalogue (with each model's input JSON Schema), prices |
| `GET /v1/stats` | – | public usage: outputs, revenue, rental hours, burns, receipt roots, Earn, each with its tx |
| `POST /v1/quote` | – | `{ model, input }` → price of one output, nothing charged |
| `GET /v1/openapi.json`, `GET /skill.md` | – | OpenAPI 3.1 description; instructions for coding agents |
| `POST /mcp` | key | MCP server (Streamable HTTP, JSON-RPC, stateless): account, models, estimate, generate, jobs, receipts, GPU rental |
| `GET /v1/tiers` | – | tier lines in USD and tokens, perks, price |
| `GET /v1/yield` | – | Stake credit: latest daily budget, stakers, USD per million staked tokens per day |
| `GET /v1/earn/:wallet` | – | HYPE allocated to a wallet, claimed so far, and the Merkle proof to claim the rest |
| `GET /v1/capacity` | – | rentable GPUs: our price, whether it can start now, hours left in its budget |
| `POST /v1/auth/nonce` → `POST /v1/auth/verify` | – | Sign-In with Ethereum (EIP-4361); smart wallets via ERC-1271/6492 |
| `GET /v1/me` | session / key | balance (incl. stake credit), staked tokens, tier, deposit account |
| `POST/GET/DELETE /v1/keys` | session | API keys (`gpk_…`) with optional daily spend cap |
| `POST /v1/generate` | session / key | `{ model, input, useFree? }` |
| `GET /v1/jobs`, `/v1/jobs/:id` | session / key | job status, output and signed file links |
| `POST /v1/pods` | session / key | rent a GPU: `{ gpu, sshPublicKey, image?, diskGb? }` |
| `GET /v1/pods`, `/v1/pods/:id`, `DELETE /v1/pods/:id` | session / key | SSH command, Jupyter URL, minutes of credit left; stop |
| `GET /v1/files/:job/:name?exp&sig` | signed link | result files (30 days) |
| `PUT /v1/upload/:job/:name` | per-job token | workers upload large results |
| `GET /v1/receipts/job/:id` | session / key | Merkle proof of one of your jobs against the sealed hourly root |

Public routes are limited per client IP (`IP_RATE_PER_MIN`); signed-in calls per tier.

## Money flow

1. User pays HYPE / USDC / token to `ComputeCredits` (`account` = their deposit tag). The indexer
   waits `CONFIRMATIONS`, prices the deposit with the oracle (min of spot and TWAP), books credits once.
2. Credits are spent in this order: stake credit, token-bought credits, then the rest. Jobs are charged
   up front and refunded in full on failure; pods are billed every minute by the second and stopped
   automatically before the owner's credit runs out.
3. Token units behind used credits are burned hourly (`burnUsed`). Finished jobs are sealed hourly
   into `UsageReceipts`.

## Token utility

- **Tiers** (Holder / Pro / Elite) are set in USD and converted to tokens from the 7-day average price,
  daily. A wallet's holding = its balance + its stake, lowest over 24 h. Perks: free daily outputs,
  API rate and concurrency, priority, early access to new models, and which GPU classes can be rented.
- **Stake credit**: stakers share a daily budget of GPU credits (`YIELD_REVENUE_BPS` of the previous
  day's paid revenue, within `YIELD_MIN/MAX_DAILY_USD`), by stake. Unused yield piles up to
  `YIELD_CAP_DAYS` days of grants. Spent before other credits; never counted as revenue.
- **Earn**: Montra creator fees go through `FeeSplitter`; daily, new HYPE in `HolderEarn` is shared by
  24 h-lowest holding (stake included, pools and protocol contracts excluded, below the
  `EARN_MIN_TIER` line nothing), published as a cumulative Merkle root.
- **Buyback & burn**: HYPE sent to `BuybackBurner` is spent in `BUYBACK_CHUNK_HYPE` pieces on the
  token's pool and burned, only at prices the oracle's TWAP allows.

## Operations

- `FILE_SECRET` must be set in production (the server refuses the development default).
- Daily database dumps go to the `elysium-gpu-backups` volume (14 days). Copy them off the server too.
- GPU rental is off until `PODS_ENABLED=true`; class budgets (`POD_BUDGETS_USD`) cap provider spend
  since `POD_BUDGET_SINCE`: move that date when the provider balance is topped up.
