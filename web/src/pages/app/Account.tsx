import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, session, usd } from "../../lib/api";
import { BRAND } from "../../lib/brand";
import { AppShell, useMe, useSession } from "../../components/AppShell";
import { Button, Chip, CopyButton, Label } from "../../components/ui";

const field = "w-full rounded-[4px] border border-seam bg-basalt px-3.5 py-2.5 text-[15px] text-marble placeholder:text-marble-3 focus:border-marble-3 focus:outline-none";

function Keys() {
  const qc = useQueryClient();
  const token = useSession();
  const keys = useQuery({ queryKey: ["keys", token], queryFn: api.keys });
  const [label, setLabel] = useState("");
  const [cap, setCap] = useState("");
  const [fresh, setFresh] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const create = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api.createKey(label.trim() || "key", cap ? Number(cap) : undefined);
      setFresh(r.key);
      setLabel("");
      setCap("");
      qc.invalidateQueries({ queryKey: ["keys"] });
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const revoke = async (id: number) => {
    if (!confirm("Revoke this key? Anything using it stops working at once.")) return;
    setErr(null);
    await api.revokeKey(id).catch((e: Error) => setErr(e.message));
    qc.invalidateQueries({ queryKey: ["keys"] });
  };

  return (
    <section className="card flex flex-col gap-6 p-6 sm:p-7 lg:col-span-2">
      <div className="flex flex-col gap-2">
        <Label>API keys</Label>
        <p className="text-[14.5px] text-marble-2">For scripts, servers and MCP clients. Give each key a daily dollar cap so nothing can spend more than you allow.</p>
      </div>
      <form
        className="grid gap-3 sm:grid-cols-[1fr_180px_auto]"
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <label className="sr-only" htmlFor="k-label">Label</label>
        <input id="k-label" className={field} placeholder="Label, e.g. render-bot" maxLength={60} value={label} onChange={(e) => setLabel(e.target.value)} />
        <label className="sr-only" htmlFor="k-cap">Daily cap in USD</label>
        <input id="k-cap" className={`${field} font-mono`} placeholder="Daily cap $ (optional)" inputMode="decimal" type="number" min={0} step="0.01" value={cap} onChange={(e) => setCap(e.target.value)} />
        <Button type="submit" disabled={busy}>
          {busy ? "Creating…" : "Create key"}
        </Button>
      </form>
      {fresh && (
        <div className="flex flex-col gap-2 rounded-[4px] border border-aqua/50 bg-aqua/[0.06] p-4">
          <span className="label text-aqua">Copy it now: it is shown only once</span>
          <div className="flex items-center gap-2">
            <code className="flex-1 break-all font-mono text-[13px] text-marble">{fresh}</code>
            <CopyButton text={fresh} />
          </div>
        </div>
      )}
      {err && <p role="alert" className="text-[14px] text-cinnabar">{err}</p>}
      <ul className="divide-y divide-seam border-y border-seam">
        {(keys.data ?? []).map((k) => (
          <li key={k.id} className="flex flex-wrap items-center justify-between gap-3 py-3.5">
            <span className="flex flex-col gap-1">
              <span className="text-[14.5px] text-marble">{k.label}</span>
              <span className="font-mono text-[12px] text-marble-3">
                {k.prefix}… · {k.dailyCapUsd ? `cap ${usd(k.dailyCapUsd, 2)}/day` : "no cap"}
              </span>
            </span>
            {k.revoked ? (
              <Chip tone="error">Revoked</Chip>
            ) : (
              <button type="button" onClick={() => revoke(k.id)} className="font-mono text-[12px] uppercase tracking-[0.12em] text-marble-3 transition-colors hover:text-cinnabar">
                Revoke
              </button>
            )}
          </li>
        ))}
        {keys.data?.length === 0 && <li className="py-4 text-[14px] text-marble-3">No keys yet.</li>}
      </ul>
    </section>
  );
}

function Overview() {
  const me = useMe();
  const m = me.data;
  return (
    <div className="wrap-wide flex flex-col gap-8 py-10 lg:py-12">
      <div className="flex flex-col gap-2">
        
        <h1 className="display text-[40px] text-marble">Account</h1>
      </div>
      <div className="grid gap-6 lg:grid-cols-3">
        <section className="card flex flex-col gap-5 p-6 sm:p-7">
          <Label>Balance</Label>
          <span className="font-display text-[56px] font-semibold leading-none text-marble">{m ? usd(m.balanceUsd, 2) : "—"}</span>
          <dl className="grid grid-cols-2 gap-4 border-t border-seam pt-4 text-[13.5px]">
            <div>
              <dt className="label">From ${BRAND.ticker}</dt>
              <dd className="mt-1 font-mono text-marble-2">{m ? usd(m.tokenBackedUsd, 2) : "—"}</dd>
            </div>
            <div>
              <dt className="label">Stake credit</dt>
              <dd className="mt-1 font-mono text-marble-2">{m ? usd(m.gpuYieldUsd, 2) : "—"}</dd>
            </div>
          </dl>
        </section>
        <section className="card flex flex-col gap-5 p-6 sm:p-7">
          <Label>Rank</Label>
          <span className="font-display text-[44px] leading-none text-marble">{m?.tier.title ?? "—"}</span>
          {m && (
            <ul className="flex flex-col gap-1.5 text-[14px] text-marble-2">
              <li>{usd(m.tier.perks.freeDailyUsd, 2)} free output a day</li>
              <li>{m.tier.perks.requestsPerMinute} requests a minute, {m.tier.perks.concurrentJobs} at once</li>
              <li>{m.tier.perks.priority ? "Priority queue" : "Standard queue"}</li>
            </ul>
          )}
          {m?.tier.next && (
            <p className="border-t border-seam pt-4 text-[13.5px] text-marble-3">
              Hold {Number(m.tier.next.tokensMore).toLocaleString("en-US")} more ${BRAND.ticker} to reach the next rank.
            </p>
          )}
        </section>
        <section className="card flex flex-col gap-5 p-6 sm:p-7">
          <Label>Deposit</Label>
          {m?.deposit.contract ? (
            <>
              <p className="text-[14.5px] text-marble-2">Send HYPE, USDC or ${BRAND.ticker} to the credits contract on Elysium with your account id. Credit lands after confirmation.</p>
              <code className="break-all font-mono text-[12.5px] text-verdigris">{m.deposit.contract}</code>
            </>
          ) : (
            <>
              <Chip tone="soon" className="self-start">
                Opens at launch
              </Chip>
              <p className="text-[14.5px] leading-relaxed text-marble-2">Deposits open with the ${BRAND.ticker} launch on Montra. Until then you can pay per request in USDC with x402 from the API, on HyperEVM or Elysium.</p>
              <Button to="/developers#x402" kind="secondary" className="self-start">
                Pay with x402
              </Button>
            </>
          )}
        </section>
        <Keys />
        <section className="card flex flex-col gap-4 p-6 sm:p-7">
          <Label>Wallet</Label>
          <code className="break-all font-mono text-[13px] text-marble">{m?.wallet ?? "—"}</code>
          <p className="text-[13.5px] text-marble-3">Held ${BRAND.ticker}: {m ? Number(m.tier.heldTokens).toLocaleString("en-US") : "—"} · Staked: {m ? Number(m.stakedTokens).toLocaleString("en-US") : "—"}</p>
          <SignOutEverywhere />
        </section>
      </div>
    </div>
  );
}

/** Ends every session of this wallet, on every device, including this one. API keys stay. */
function SignOutEverywhere() {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const run = async () => {
    if (!window.confirm("Sign out of this wallet on every device? API keys keep working; revoke them above if needed.")) return;
    setBusy(true);
    setErr("");
    try {
      await api.logoutAll();
      session.set(null);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-2 border-t border-seam pt-4">
      <Button kind="secondary" className="self-start" onClick={run} disabled={busy}>
        {busy ? "Signing out…" : "Sign out everywhere"}
      </Button>
      <p className="text-[13px] text-marble-3">Lost a device or shared a session by mistake? This ends every sign-in of this wallet at once.</p>
      {err && <p role="alert" className="text-[13px] text-cinnabar">{err}</p>}
    </div>
  );
}

export default function Account() {
  return (
    <AppShell>
      <Overview />
    </AppShell>
  );
}
