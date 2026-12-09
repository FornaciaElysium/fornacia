/**
 * Public counters (outputs, dollars, wallets). On in production (.env.production); a build without
 * VITE_LEDGER_PUBLIC=1 shows the held placeholders instead. The /v1/stats endpoint is always on.
 */
export const LEDGER_PUBLIC = import.meta.env.VITE_LEDGER_PUBLIC === "1";

export const API_URL = (import.meta.env.VITE_API_URL as string | undefined) ?? "https://api.fornacia.com";

export const ELYSIUM = {
  id: 99901,
  name: "Elysium",
  rpc: "https://rpc.elysium.kinetiq.xyz",
} as const;

/** The launched token. Shown on the site as the single official address. */
export const FORN = {
  address: "0xd50e0fA0fBb08545a929f6F967Fb292a04860dbB",
  montra: "https://montramarkets.xyz/token/0xd50e0fa0fbb08545a929f6f967fb292a04860dbb",
  explorer: "https://elysium.kinetiq.xyz/token/0xd50e0fA0fBb08545a929f6F967Fb292a04860dbB",
} as const;

/** Protocol contracts on Elysium, owned by the treasury Safe. */
export const CONTRACTS = {
  credits: "0x6642f1E6Ee6A92F2db703309a8F4ee5D3F46D4e2",
  staking: "0xdACD96aF78AcbC10F3a061b9aD808F58cD3f4Af7",
  holderEarn: "0xbf7b0E10e153D259E85E6FDaBFe52A179a3aD7fc",
  usdc: "0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65",
} as const;

export const HYPEREVM = { id: 999, name: "HyperEVM", rpc: "https://rpc.hyperliquid.xyz/evm" } as const;
