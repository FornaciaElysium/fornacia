/**
 * Public counters (outputs, dollars, wallets) stay off the site until the numbers say something.
 * Build with VITE_LEDGER_PUBLIC=1 to show them. The /v1/stats endpoint itself is unchanged.
 */
export const LEDGER_PUBLIC = import.meta.env.VITE_LEDGER_PUBLIC === "1";

export const API_URL = (import.meta.env.VITE_API_URL as string | undefined) ?? "https://api.fornacia.com";

export const ELYSIUM = {
  id: 99901,
  name: "Elysium",
  rpc: "https://rpc.elysium.kinetiq.xyz",
} as const;

export const HYPEREVM = { id: 999, name: "HyperEVM", rpc: "https://rpc.hyperliquid.xyz/evm" } as const;
