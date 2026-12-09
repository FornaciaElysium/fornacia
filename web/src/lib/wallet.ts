import { createConfig, http } from "wagmi";
import { connectorsForWallets, createAuthenticationAdapter } from "@rainbow-me/rainbowkit";
import {
  coinbaseWallet,
  injectedWallet,
  metaMaskWallet,
  okxWallet,
  rabbyWallet,
  rainbowWallet,
  trustWallet,
  walletConnectWallet,
} from "@rainbow-me/rainbowkit/wallets";
import { defineChain } from "viem";
import { createSiweMessage } from "viem/siwe";
import { ELYSIUM } from "./config";
import { api, session } from "./api";

export const elysium = defineChain({
  id: ELYSIUM.id,
  name: ELYSIUM.name,
  nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
  rpcUrls: { default: { http: [ELYSIUM.rpc] } },
});

/**
 * WalletConnect (phone wallets and QR) needs a free project id from cloud.reown.com, set at build
 * time as VITE_WALLETCONNECT_PROJECT_ID. Without one, only wallets in this browser are offered.
 * Wallets that announce themselves (EIP-6963) are listed automatically in either case.
 */
export const WC_PROJECT_ID = (import.meta.env.VITE_WALLETCONNECT_PROJECT_ID as string | undefined) ?? "";
export const hasWalletConnect = WC_PROJECT_ID.length > 0;

coinbaseWallet.preference = "eoaOnly"; // the smart wallet does not know Elysium; the app and extension do

const connectors = connectorsForWallets(
  hasWalletConnect
    ? [
        { groupName: "Popular", wallets: [metaMaskWallet, rabbyWallet, okxWallet, trustWallet] },
        { groupName: "More", wallets: [coinbaseWallet, rainbowWallet, walletConnectWallet] },
      ]
    : [{ groupName: "In this browser", wallets: [injectedWallet, rabbyWallet] }],
  {
    appName: "Fornacia",
    appDescription: "Pay-per-output AI compute on Elysium",
    appUrl: "https://fornacia.com",
    appIcon: "https://fornacia.com/apple-touch-icon.png",
    projectId: WC_PROJECT_ID || "none",
  },
);

export const wagmiConfig = createConfig({
  chains: [elysium],
  connectors,
  transports: { [elysium.id]: http(ELYSIUM.rpc) },
});

/**
 * Sign in with Ethereum, run by the wallet modal itself: after connecting it asks the wallet to sign
 * a SIWE message for this site, the gateway checks it and returns a session token. Signing costs
 * nothing and moves no funds. The gateway's nonce answer also fixes the domain, statement and chain
 * the message must carry, so it is kept between `getNonce` and `createMessage`.
 */
let issued: Awaited<ReturnType<typeof api.nonce>> | null = null;
export let lastAuthError: string | null = null;

export const siweAdapter = createAuthenticationAdapter<string>({
  getNonce: async () => {
    issued = await api.nonce();
    return issued.nonce;
  },
  createMessage: ({ nonce, address, chainId }) =>
    createSiweMessage({
      domain: issued?.domain ?? window.location.host,
      address,
      statement: issued?.statement,
      uri: window.location.origin,
      version: "1",
      chainId: issued?.chainId ?? chainId,
      nonce,
      issuedAt: new Date(),
    }),
  verify: async ({ message, signature }) => {
    lastAuthError = null;
    try {
      const r = await api.verify(message, signature);
      session.set(r.token);
      return true;
    } catch (e) {
      lastAuthError = `Sign-in failed: ${(e as Error).message?.split("\n")[0] || "try again"}.`;
      return false;
    }
  },
  signOut: async () => signOut(),
});

/** Ends the session on the server as well, so a copied token stops working. `call` reads the
 *  token before its first await, so clearing it right after still sends it. */
export function signOut() {
  if (session.get()) api.logout().catch(() => {}); // already expired or offline: nothing to end
  session.set(null);
}
