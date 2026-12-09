import { useState, type ReactNode } from "react";
import { Link, NavLink } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAccount, useDisconnect } from "wagmi";
import { useAccountModal, useConnectModal } from "@rainbow-me/rainbowkit";
import { Check, ChevronDown, LogOut, Smartphone, Wallet } from "lucide-react";
import { api, ApiError, usd } from "../lib/api";
import { BRAND } from "../lib/brand";
import { useSession } from "../lib/session";
import { hasWalletConnect, lastAuthError, signOut } from "../lib/wallet";
import { Seal } from "./Seal";
import { Button, Chip, CopyButton, Label, short } from "./ui";

export { useSession };

/** Phone wallets with a built-in browser: open this page inside them. */
const APP_URL = `https://${BRAND.domain}/app`;
const OPEN_IN = [
  { name: "MetaMask", href: `https://metamask.app.link/dapp/${BRAND.domain}/app` },
  { name: "Trust", href: `https://link.trustwallet.com/open_url?coin_id=60&url=${encodeURIComponent(APP_URL)}` },
  { name: "OKX", href: `https://www.okx.com/download?deeplink=${encodeURIComponent(`okx://wallet/dapp/url?dappUrl=${encodeURIComponent(APP_URL)}`)}` },
];

/** Queries that hold one account's data: dropped on sign-out so the next wallet never sees them. */
const PRIVATE = new Set(["me", "jobs", "job", "keys", "pods", "gallery-mine", "gallery-review", "characters"]);

export function useMe() {
  const token = useSession();
  return useQuery({
    queryKey: ["me", token],
    queryFn: api.me,
    enabled: Boolean(token),
    retry: (n, e) => !(e instanceof ApiError && e.status === 401) && n < 1,
    refetchInterval: 30_000,
  });
}

function Step({ n, title, note, state }: { n: string; title: string; note: ReactNode; state: "done" | "now" | "next" }) {
  return (
    <li className={`flex items-start gap-4 text-left transition-opacity ${state === "next" ? "opacity-55" : ""}`}>
      <span
        className={`mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-full border font-mono text-[11px] ${
          state === "done" ? "border-verdigris/60 bg-verdigris/10 text-verdigris" : state === "now" ? "border-aqua text-aqua" : "border-seam-2 text-marble-3"
        }`}
      >
        {state === "done" ? <Check className="size-3.5" strokeWidth={2.25} /> : n}
      </span>
      <span className="flex flex-col gap-0.5">
        <span className="text-[15px] text-marble">{title}</span>
        <span className="text-[13.5px] leading-relaxed text-marble-3">{note}</span>
      </span>
    </li>
  );
}

function Gate() {
  const { address, isConnected, isConnecting, isReconnecting, connector } = useAccount();
  const { openConnectModal, connectModalOpen } = useConnectModal();
  const { disconnect } = useDisconnect();
  const [phone] = useState(() => window.matchMedia("(pointer: coarse)").matches); // /app is never prerendered
  // the modal shows its own retry; once it closes (a re-render), keep the gateway's reason on the page
  const err = connectModalOpen ? null : lastAuthError;
  const injectedReady = typeof window !== "undefined" && Boolean((window as unknown as { ethereum?: unknown }).ethereum);

  const waiting = isConnecting || isReconnecting || connectModalOpen;
  const showOpenIn = !injectedReady && !hasWalletConnect;
  const stuck = showOpenIn && phone && !isConnected; // a phone browser with nothing to connect to

  return (
    <div className="wrap flex min-h-[78dvh] items-center justify-center py-16 sm:py-20">
      <div className="card relative flex w-full max-w-[520px] flex-col items-center gap-8 overflow-hidden px-6 py-11 text-center sm:px-11">
        <div aria-hidden className="absolute -top-24 left-1/2 h-52 w-[420px] -translate-x-1/2 rounded-full bg-[radial-gradient(closest-side,rgb(108_203_227/0.16),transparent)]" />
        <Seal size={104} glow={false} />
        <div className="flex flex-col gap-3">
          <h1 className="display text-[38px] text-marble sm:text-[40px]">
            Enter the <em>forge</em>
          </h1>
          <p className="text-[15.5px] leading-relaxed text-marble-2">Your wallet is your account. Signing in costs nothing, sends no transaction and moves no funds.</p>
        </div>

        <ol className="flex w-full flex-col gap-4 rounded-[2px] border border-seam bg-basalt px-5 py-5">
          <Step
            n="I"
            title={isConnected ? `Connected${connector?.name ? ` · ${connector.name}` : ""}` : "Connect a wallet"}
            note={isConnected ? <span className="font-mono text-[12.5px] text-marble-2">{short(address ?? "", 6)}</span> : "Any EVM wallet. Elysium is added for you."}
            state={isConnected ? "done" : "now"}
          />
          <Step n="II" title="Sign the message" note={`Proves you own the wallet. Session lasts 7 days on ${BRAND.domain}.`} state={isConnected ? "now" : "next"} />
        </ol>

        {stuck ? (
          <div className="flex w-full flex-col gap-3 text-left">
            <p className="flex items-start gap-2.5 text-[14.5px] leading-relaxed text-marble-2">
              <Smartphone className="mt-0.5 size-4 shrink-0 text-aqua" strokeWidth={1.75} aria-hidden />
              This browser has no wallet. Open the forge inside your wallet app, then connect there.
            </p>
            {OPEN_IN.map((w, i) => (
              <Button key={w.name} href={w.href} kind={i === 0 ? "primary" : "secondary"} className="h-12 w-full text-[15px]">
                Open in {w.name}
              </Button>
            ))}
            <span className="flex items-center justify-center gap-1 pt-1 text-[13px] text-marble-3">
              Another wallet? Paste this link in its browser <CopyButton text={APP_URL} label="Copy link" />
            </span>
          </div>
        ) : (
        <div className="flex w-full flex-col gap-3">
          <Button onClick={() => openConnectModal?.()} disabled={!openConnectModal || waiting} className="h-12 w-full text-[15px]">
            {waiting ? (
              <span aria-hidden className="size-3.5 animate-spin rounded-full border-[1.5px] border-current border-t-transparent" />
            ) : (
              <Wallet className="size-4.5" strokeWidth={1.75} aria-hidden />
            )}
            {waiting ? "Check your wallet…" : isConnected ? "Sign in" : "Connect wallet"}
          </Button>
          {isConnected && !waiting && (
            <button type="button" onClick={() => disconnect()} className="self-center text-[13.5px] text-marble-3 underline-offset-4 transition-colors hover:text-marble hover:underline">
              Use a different wallet
            </button>
          )}
          {err && !waiting && (
            <p role="alert" className="text-[13.5px] leading-relaxed text-cinnabar">
              {err}
            </p>
          )}
          {!isConnected && (
            <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-marble-3">
              {hasWalletConnect ? "MetaMask · Rabby · OKX · Trust · QR for any phone wallet" : "Rabby · MetaMask · OKX · any wallet in this browser"}
            </span>
          )}
        </div>
        )}

        {showOpenIn && !isConnected && !stuck && (
          <div className="flex w-full flex-col gap-3 rounded-[2px] border border-seam bg-basalt px-4 py-4 text-left">
            <p className="flex items-start gap-2.5 text-[14px] leading-relaxed text-marble-2">
              <Smartphone className="mt-0.5 size-4 shrink-0 text-aqua" strokeWidth={1.75} aria-hidden />
              On a phone? Open the forge inside your wallet app:
            </p>
            <div className="grid grid-cols-3 gap-2">
              {OPEN_IN.map((w) => (
                <a key={w.name} href={w.href} className="inline-flex h-10 items-center justify-center rounded-[2px] border border-seam-2 text-[13.5px] text-marble transition-colors hover:border-aqua hover:text-aqua">
                  {w.name}
                </a>
              ))}
            </div>
          </div>
        )}

        <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-marble-3">
          SIWE · EIP-4361 · no gas ·{" "}
          <Link to="/terms" className="hover:text-marble">
            Terms
          </Link>
        </span>
      </div>
    </div>
  );
}

/** The signed-in wallet, as a button that opens the wallet's account sheet (copy, explorer, disconnect). */
function WalletChip({ wallet }: { wallet: string }) {
  const { address } = useAccount();
  const { openAccountModal } = useAccountModal();
  const other = Boolean(address && address.toLowerCase() !== wallet.toLowerCase());
  return (
    <span className="flex items-center gap-2">
      {other && (
        <button
          type="button"
          onClick={signOut}
          title={`Your wallet is now on ${short(address ?? "")}. Sign in again to use it.`}
          className="inline-flex h-8 items-center rounded-[2px] border border-ochre/50 px-2.5 font-mono text-[11px] uppercase tracking-[0.1em] text-ochre transition-colors hover:bg-ochre/10"
        >
          Switch to {short(address ?? "", 3)}
        </button>
      )}
      <button
        type="button"
        onClick={() => openAccountModal?.()}
        disabled={!openAccountModal}
        aria-label={`Signed in as ${wallet}`}
        className="inline-flex h-8 items-center gap-2 rounded-[2px] border border-seam-2 bg-slate px-2.5 font-mono text-[12.5px] text-marble transition-colors enabled:hover:border-aqua/60 disabled:cursor-default"
      >
        <span className="size-1.5 rounded-full bg-verdigris" aria-hidden />
        {short(wallet)}
        {openAccountModal && <ChevronDown className="size-3.5 text-marble-3" strokeWidth={1.75} aria-hidden />}
      </button>
    </span>
  );
}

const TABS = [
  { to: "/app", label: "Forge", end: true },
  { to: "/app/outputs", label: "Outputs" },
  { to: "/app/characters", label: "Characters" },
  { to: "/app/gpus", label: "GPUs" },
  { to: "/app/account", label: "Account & keys" },
];

export function AppShell({ children }: { children: ReactNode }) {
  const token = useSession();
  const me = useMe();
  const { disconnect } = useDisconnect();
  const qc = useQueryClient();
  // A 401 from the gateway (expired session) already cleared the token in lib/api.

  if (!token) return <div className="pt-16"><Gate /></div>;

  const out = () => {
    signOut();
    disconnect();
    qc.removeQueries({ predicate: (q) => PRIVATE.has(String(q.queryKey[0])) });
  };

  return (
    <div className="pt-16">
      <div className="border-b border-seam bg-basalt">
        <div className="wrap-wide flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
          <nav aria-label="Forge" className="-mx-1 flex gap-1 overflow-x-auto">
            {TABS.map((t) => (
              <NavLink key={t.to} to={t.to} end={t.end} className={({ isActive }) => `whitespace-nowrap rounded-[2px] px-3 py-2 text-[14px] transition-colors ${isActive ? "bg-slate-2 text-marble" : "text-marble-3 hover:text-marble"}`}>
                {t.label}
              </NavLink>
            ))}
          </nav>
          <div className="flex items-center gap-2.5">
            {me.data && (
              <>
                <span className="hidden items-center gap-2 sm:flex">
                  <Label>Balance</Label>
                  <span className="font-mono text-[14px] text-marble">{usd(me.data.balanceUsd, 2)}</span>
                </span>
                <Chip className="hidden sm:inline-flex">{me.data.tier.title}</Chip>
                <WalletChip wallet={me.data.wallet} />
              </>
            )}
            <button type="button" onClick={out} className="inline-flex h-8 items-center gap-1.5 rounded-[2px] px-2 text-[13px] text-marble-3 transition-colors hover:bg-white/5 hover:text-marble" aria-label="Sign out">
              <LogOut className="size-4" strokeWidth={1.5} /> <span className="hidden sm:inline">Sign out</span>
            </button>
          </div>
        </div>
      </div>
      {children}
    </div>
  );
}

export const APP_NAME = `${BRAND.name} Forge`;
