import { z } from "zod";

const hex = z.string().regex(/^0x[0-9a-fA-F]+$/);
const addr = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const optAddr = addr.optional();

const schema = z.object({
  PORT: z.coerce.number().default(8787),
  PUBLIC_ORIGIN: z.string().default("http://localhost:8787"),
  SIWE_DOMAIN: z.string().default("localhost:8787"),
  DATABASE_URL: z.string().default("memory://"), // memory:// or file path => PGlite, postgres:// => Postgres

  // chain
  RPC_URL: z.string().default("https://rpc.elysium.kinetiq.xyz"),
  CHAIN_ID: z.coerce.number().default(99901),
  CONFIRMATIONS: z.coerce.number().default(3),
  CREDITS_ADDRESS: optAddr,
  RECEIPTS_ADDRESS: optAddr,
  ORACLE_ADDRESS: optAddr,
  TOKEN_ADDRESS: optAddr,
  USDC_ADDRESS: optAddr,
  STAKING_ADDRESS: optAddr, // TokenStaking
  HOLDER_EARN_ADDRESS: optAddr, // HolderEarn (Merkle claims of HYPE)
  FEE_SPLITTER_ADDRESS: optAddr, // FeeSplitter (Montra creator fees -> HolderEarn + treasury)
  BUYBACK_ADDRESS: optAddr, // BuybackBurner
  OPERATOR_KEY: hex.optional(), // credits/receipts operator, earn distributor, keeper
  REPORTER_KEY: hex.optional(), // oracle reporter

  // x402 (agents pay per request in USDC with an EIP-2612 permit; off until all three are set)
  X402_RELAYER_KEY: hex.optional(), // pays gas only; never holds user funds
  X402_PAY_TO: optAddr, // treasury that receives the USDC
  X402_USDC_NAME: z.string().default("USDC"), // EIP-712 domain of USDC on Elysium (matches its DOMAIN_SEPARATOR)
  X402_USDC_VERSION: z.string().default("1"),
  X402_MIN_RELAYER_HYPE: z.coerce.number().default(0.05), // below this, payments pause instead of failing onchain
  // x402 on HyperEVM (chain 999): Circle's USDC there has EIP-3009, so the standard "exact" scheme works
  X402_HYPEREVM: z.enum(["on", "off"]).default("on"),
  X402_HYPEREVM_RPC_URL: z.string().default("https://rpc.hyperliquid.xyz/evm"),
  X402_HYPEREVM_USDC: addr.default("0xb88339CB7199b77E23DB6E890353E22632Ba630f"),
  X402_HYPEREVM_USDC_NAME: z.string().default("USDC"), // matches its DOMAIN_SEPARATOR (checked 2026-12-09)
  X402_HYPEREVM_USDC_VERSION: z.string().default("2"),

  // pricing (basis points)
  CREDIT_BONUS_BPS: z.coerce.number().default(0), // extra credits on every deposit
  TOKEN_PAY_BONUS_BPS: z.coerce.number().default(2500), // extra credits when paying in the project token
  TWAP_WINDOW_SEC: z.coerce.number().default(1800),

  // holder tiers: set in USD; the token amounts are recomputed daily from the market price
  TOKEN_START_BLOCK: z.coerce.bigint().optional(), // block the token was created in (index balances from here)
  TIER_HOLDER_USD: z.coerce.number().default(25),
  TIER_PRO_USD: z.coerce.number().default(250),
  TIER_ELITE_USD: z.coerce.number().default(1000),
  TIER_PRICE_DAYS: z.coerce.number().default(7), // average price window
  TIER_GRACE_DAYS: z.coerce.number().default(7), // after thresholds rise, old (lower) ones still count
  TIER_HOLD_HOURS: z.coerce.number().default(24), // tier uses the lowest balance over this window
  GLOBAL_DAILY_FREE_MICRO: z.coerce.number().default(5_000_000), // $5 / day across all holders

  // Stake credit: stakers share a daily budget of GPU credits, funded from paid revenue
  YIELD_REVENUE_BPS: z.coerce.number().min(0).max(5000).default(1000), // share of yesterday's paid revenue
  YIELD_MIN_DAILY_USD: z.coerce.number().min(0).default(0), // floor we fund ourselves (0 = none)
  YIELD_MAX_DAILY_USD: z.coerce.number().min(0).default(200),
  YIELD_CAP_DAYS: z.coerce.number().min(1).default(7), // unused yield piles up to this many days of grants

  // Earn: daily HYPE distribution to holders (wallet + staked) through HolderEarn
  EARN_MIN_TIER: z.enum(["holder", "pro", "elite"]).default("holder"), // smallest holding that earns
  EARN_EXCLUDE: z.string().default(""), // extra comma-separated addresses that never earn (pools, bridges)
  MONTRA_POOL_MANAGER: addr.default("0xe2e105d3f7209a9da11f83ccf3e7398a753823f1"), // holds every pool's tokens

  // buyback keeper
  BUYBACK_CHUNK_HYPE: z.coerce.number().positive().default(1), // HYPE per buy, at most the contract's per-call limit

  // GPU rental (pods)
  PODS_ENABLED: z.enum(["true", "false"]).default("false"),
  POD_BUDGETS_USD: z.string().default('{"consumer":35,"pro":25,"datacenter":25,"top":15}'), // provider spend per class
  POD_BUDGET_SINCE: z.string().default("2026-12-01T00:00:00Z"), // budgets count spend from here; move it on top-up
  POD_MAX_DISK_GB: z.coerce.number().default(200),
  POD_MIN_START_MIN: z.coerce.number().default(10), // credit needed to start: this many minutes
  POD_STOP_AT_MIN: z.coerce.number().default(2), // auto-stop when fewer minutes of credit remain

  // gallery and weekly contest
  ADMIN_WALLETS: z.string().default(""), // comma-separated wallets that may moderate the gallery
  GALLERY_DAILY_PUBLISH: z.coerce.number().int().min(1).default(10), // entries per wallet per day
  GALLERY_HIDE_REPORTS: z.coerce.number().int().min(1).default(3), // reports that hide an entry until reviewed
  CONTEST_PRIZES_USD: z.string().default("20,10,5"), // bonus credit for places 1, 2, 3... ("" = no prizes)
  CONTEST_MIN_VOTES: z.coerce.number().int().min(1).default(3), // holder votes an entry needs to place
  CONTEST_SETTLE_DELAY_HOURS: z.coerce.number().min(0).max(168).default(12), // review time after a week closes

  // abuse limits on public (unauthenticated) routes, per client IP
  IP_RATE_PER_MIN: z.coerce.number().default(120),

  // GPU provider
  PROVIDER: z.enum(["runpod", "mock"]).default("mock"),
  RUNPOD_API_KEY: z.string().optional(),
  RUNPOD_ENDPOINTS: z.string().default("{}"), // JSON: { "<modelId>": "<endpointId>" }
  PROVIDER_LOW_BALANCE_USD: z.coerce.number().default(25), // below this, free outputs pause

  // sessions
  SESSION_TTL_SEC: z.coerce.number().default(7 * 24 * 3600),
  CORS_ORIGINS: z.string().default(""), // comma-separated browser origins allowed to call the API

  // job outputs
  FILES_DIR: z.string().default("./data/files"),
  FILE_SECRET: z.string().min(32).default("dev-only-file-secret-change-me-0123456789"), // HMAC key for links and upload tokens
  FILE_LINK_TTL_SEC: z.coerce.number().default(24 * 3600),
  FILE_RETENTION_DAYS: z.coerce.number().default(30),
  MAX_UPLOAD_MB: z.coerce.number().default(200),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  // `KEY=` with nothing after it means "not set", not an empty string (or block 0).
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v.trim() !== ""));
  return schema.parse(cleaned);
}
