import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { formatUnits, getAddress, isHex, parseUnits, type Address, type Hex } from "viem";
import { ApiError, api, type Account } from "../../lib/api";
import { BRAND } from "../../lib/brand";
import { CONTRACTS, FORN } from "../../lib/config";
import { chainClient, creditsAbi, earnAbi, ensureAllowance, erc20Abi, stakingAbi, txError, useElysiumTx } from "../../lib/onchain";
import { Button, Chip, Label } from "../../components/ui";

const field =
  "w-full rounded-[4px] border border-seam bg-basalt px-3.5 py-2.5 font-mono text-[15px] text-marble placeholder:text-marble-3 focus:border-marble-3 focus:outline-none";

type Asset = { id: "hype" | "usdc" | "forn"; label: string; decimals: number; min: string; token: Address | null; note?: string };
const ASSETS: Asset[] = [
  { id: "forn", label: `$${BRAND.ticker}`, decimals: 18, min: "1", token: FORN.address, note: "+25% credit" },
  { id: "usdc", label: "USDC", decimals: 6, min: "1", token: CONTRACTS.usdc },
  { id: "hype", label: "HYPE", decimals: 18, min: "0.01", token: null },
];

const fmt = (v: bigint | undefined, decimals: number, digits = 4) =>
  v == null ? "—" : Number(formatUnits(v, decimals)).toLocaleString("en-US", { maximumFractionDigits: digits });

function Status({ err, ok }: { err: string; ok: string }) {
  if (err) return <p role="alert" className="text-[13.5px] leading-relaxed text-cinnabar">{err}</p>;
  if (ok) return <p role="status" className="text-[13.5px] leading-relaxed text-verdigris">{ok}</p>;
  return null;
}

/** Same wallet as the signed-in account? Staking and claims belong to the sending wallet. */
function useSameWallet(m: Account | undefined, address: Address | undefined) {
  return !!m && !!address && getAddress(m.wallet) === getAddress(address);
}

// ------------------------------------------------------------------ deposit

export function DepositCard({ m }: { m: Account | undefined }) {
  const qc = useQueryClient();
  const { address, send } = useElysiumTx();
  const [assetId, setAssetId] = useState<Asset["id"]>("forn");
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [ok, setOk] = useState("");
  const a = ASSETS.find((x) => x.id === assetId)!;
  const bal = useQuery({
    queryKey: ["bal", a.id, address],
    enabled: !!address,
    queryFn: () =>
      a.token
        ? chainClient.readContract({ address: a.token, abi: erc20Abi, functionName: "balanceOf", args: [address!] })
        : chainClient.getBalance({ address: address! }),
  });

  const deposit = async () => {
    setErr("");
    setOk("");
    try {
      if (!m?.deposit.contract || !isHex(m.deposit.account)) throw new Error("deposits are not open yet");
      const credits = getAddress(m.deposit.contract);
      let value: bigint;
      try {
        value = parseUnits(amount.trim(), a.decimals);
      } catch {
        throw new Error("enter an amount");
      }
      if (value < parseUnits(a.min, a.decimals)) throw new Error(`the minimum is ${a.min} ${a.label}`);
      if (bal.data != null && value > bal.data) throw new Error(`your wallet holds ${fmt(bal.data, a.decimals)} ${a.label} on Elysium`);
      const tag = m.deposit.account as Hex;
      if (a.token) {
        setBusy("Approving…");
        await ensureAllowance(send, address!, a.token, credits, value);
        setBusy("Depositing…");
        await send({ address: credits, abi: creditsAbi, functionName: "depositToken", args: [a.token, value, tag] });
      } else {
        setBusy("Depositing…");
        await send({ address: credits, abi: creditsAbi, functionName: "depositNative", args: [tag], value });
      }
      setAmount("");
      setOk("Deposit sent. Credit appears here in about a minute, after the block confirms.");
      void bal.refetch();
      for (const ms of [20_000, 45_000, 90_000]) setTimeout(() => qc.invalidateQueries({ queryKey: ["me"] }), ms);
    } catch (e) {
      setErr(txError(e));
    } finally {
      setBusy("");
    }
  };

  if (!m?.deposit.contract) {
    return (
      <section className="card flex flex-col gap-5 p-6 sm:p-7">
        <Label>Deposit</Label>
        <Chip tone="soon" className="self-start">Opening</Chip>
        <p className="text-[14.5px] leading-relaxed text-marble-2">Deposits are being switched on. Until then you can pay per request in USDC with x402 from the API.</p>
      </section>
    );
  }
  return (
    <section className="card flex flex-col gap-4 p-6 sm:p-7">
      <Label>Deposit</Label>
      <p className="text-[14px] leading-relaxed text-marble-2">Top up credit from your wallet on Elysium. ${BRAND.ticker} gives 25% more credit and is burned as you use it.</p>
      <div role="radiogroup" aria-label="Asset" className="grid grid-cols-3 gap-1 rounded-[4px] border border-seam p-1">
        {ASSETS.map((x) => (
          <button
            key={x.id}
            type="button"
            role="radio"
            aria-checked={x.id === assetId}
            onClick={() => {
              setAssetId(x.id);
              setErr("");
              setOk("");
            }}
            className={`rounded-[2px] px-2 py-2 text-[13.5px] transition-colors ${x.id === assetId ? "bg-white/[0.07] text-marble" : "text-marble-3 hover:text-marble"}`}
          >
            {x.label}
          </button>
        ))}
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="dep-amt" className="flex justify-between text-[12.5px] text-marble-3">
          <span>Amount{a.note ? ` · ${a.note}` : ""}</span>
          <button type="button" className="hover:text-marble" onClick={() => bal.data != null && setAmount(formatUnits(a.token ? bal.data : (bal.data * 98n) / 100n, a.decimals))}>
            Wallet: {address ? fmt(bal.data, a.decimals) : "—"}
          </button>
        </label>
        <input id="dep-amt" className={field} inputMode="decimal" placeholder={`min ${a.min}`} value={amount} onChange={(e) => setAmount(e.target.value)} />
      </div>
      <Button onClick={() => void deposit()} disabled={!!busy} className="self-start">
        {busy || (address ? `Deposit ${a.label}` : "Connect wallet")}
      </Button>
      <Status err={err} ok={ok} />
    </section>
  );
}

// ------------------------------------------------------------------ staking

export function StakeCard({ m }: { m: Account | undefined }) {
  const { address, send } = useElysiumTx();
  const same = useSameWallet(m, address);
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [ok, setOk] = useState("");
  const st = useQuery({
    queryKey: ["stake", address],
    enabled: !!address,
    refetchInterval: 30_000,
    queryFn: async () => {
      const s = { address: CONTRACTS.staking, abi: stakingAbi } as const;
      const [staked, unb, rewards, held] = await Promise.all([
        chainClient.readContract({ ...s, functionName: "staked", args: [address!] }),
        chainClient.readContract({ ...s, functionName: "unbonding", args: [address!] }),
        chainClient.readContract({ ...s, functionName: "pendingRewards", args: [address!] }),
        chainClient.readContract({ address: FORN.address, abi: erc20Abi, functionName: "balanceOf", args: [address!] }),
      ]);
      return { staked, unbonding: unb[0], readyAt: Number(unb[1]), rewards, held };
    },
  });
  const d = st.data;
  const now = Date.now() / 1000;

  const run = async (label: string, fn: () => Promise<unknown>, done: string) => {
    setErr("");
    setOk("");
    setBusy(label);
    try {
      await fn();
      setAmount("");
      setOk(done);
      void st.refetch();
    } catch (e) {
      setErr(txError(e));
    } finally {
      setBusy("");
    }
  };
  const parsed = () => {
    try {
      const v = parseUnits(amount.trim(), 18);
      if (v <= 0n) throw new Error();
      return v;
    } catch {
      throw new Error("enter an amount");
    }
  };

  return (
    <section className="card flex flex-col gap-4 p-6 sm:p-7">
      <Label>Stake ${BRAND.ticker}</Label>
      <p className="text-[14px] leading-relaxed text-marble-2">
        Staked ${BRAND.ticker} counts toward your rank and earns a share of daily compute credit. The token's own HYPE rewards keep flowing to stakers. Unstaking takes 7 days.
      </p>
      <dl className="grid grid-cols-3 gap-3 border-y border-seam py-3 text-[13px]">
        <div>
          <dt className="label">Staked</dt>
          <dd className="mt-1 font-mono text-marble">{fmt(d?.staked, 18, 0)}</dd>
        </div>
        <div>
          <dt className="label">Unstaking</dt>
          <dd className="mt-1 font-mono text-marble">{fmt(d?.unbonding, 18, 0)}</dd>
        </div>
        <div>
          <dt className="label">Rewards</dt>
          <dd className="mt-1 font-mono text-marble">{fmt(d?.rewards, 18, 6)} HYPE</dd>
        </div>
      </dl>
      {address && !same && m && <p className="text-[13px] text-ochre">The connected wallet is not the one you signed in with. Stakes count for the wallet that sends them.</p>}
      <div className="flex flex-col gap-1.5">
        <label htmlFor="stk-amt" className="flex justify-between text-[12.5px] text-marble-3">
          <span>Amount</span>
          <button type="button" className="hover:text-marble" onClick={() => d && setAmount(formatUnits(d.held, 18))}>
            Wallet: {address ? fmt(d?.held, 18, 0) : "—"}
          </button>
        </label>
        <input id="stk-amt" className={field} inputMode="decimal" placeholder="min 1" value={amount} onChange={(e) => setAmount(e.target.value)} />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={!!busy}
          onClick={() =>
            void run(
              "Staking…",
              async () => {
                const v = parsed();
                await ensureAllowance(send, address!, FORN.address, CONTRACTS.staking, v);
                await send({ address: CONTRACTS.staking, abi: stakingAbi, functionName: "stake", args: [v] });
              },
              "Staked.",
            )
          }
        >
          {busy === "Staking…" ? busy : address ? "Stake" : "Connect wallet"}
        </Button>
        <Button
          kind="secondary"
          disabled={!!busy || !d?.staked}
          onClick={() => void run("Unstaking…", () => send({ address: CONTRACTS.staking, abi: stakingAbi, functionName: "requestUnstake", args: [parsed()] }), "Unstake started: withdraw in 7 days.")}
        >
          {busy === "Unstaking…" ? busy : "Unstake"}
        </Button>
      </div>
      {!!d?.unbonding && (
        <div className="flex flex-wrap items-center gap-2 text-[13px] text-marble-3">
          {d.readyAt <= now ? (
            <Button kind="secondary" disabled={!!busy} onClick={() => void run("Withdrawing…", () => send({ address: CONTRACTS.staking, abi: stakingAbi, functionName: "withdraw", args: [address!] }), "Withdrawn to your wallet.")}>
              Withdraw {fmt(d.unbonding, 18, 0)}
            </Button>
          ) : (
            <span>Withdraw opens {new Date(d.readyAt * 1000).toLocaleString()}.</span>
          )}
          <button type="button" disabled={!!busy} className="underline underline-offset-4 hover:text-marble" onClick={() => void run("Restaking…", () => send({ address: CONTRACTS.staking, abi: stakingAbi, functionName: "restake" }), "Back in the stake.")}>
            Restake instead
          </button>
        </div>
      )}
      {!!d?.rewards && (
        <Button kind="secondary" className="self-start" disabled={!!busy} onClick={() => void run("Claiming…", () => send({ address: CONTRACTS.staking, abi: stakingAbi, functionName: "claimRewards", args: [address!] }), "Rewards sent to your wallet.")}>
          Claim {fmt(d.rewards, 18, 6)} HYPE
        </Button>
      )}
      <Status err={err} ok={ok} />
    </section>
  );
}

// ------------------------------------------------------------------ holder payouts

export function EarnCard({ m }: { m: Account | undefined }) {
  const { address, send } = useElysiumTx();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [ok, setOk] = useState("");
  const wallet = m?.wallet;
  const earn = useQuery({
    queryKey: ["earn", wallet],
    enabled: !!wallet,
    refetchInterval: 60_000,
    retry: false,
    queryFn: () => api.earn(wallet!).catch((e) => (e instanceof ApiError && e.status === 404 ? null : Promise.reject(e))),
  });
  const e = earn.data;
  const claimable = e ? BigInt(e.claimableWei) : 0n;

  const claim = async () => {
    if (!e || !wallet) return;
    setErr("");
    setOk("");
    setBusy(true);
    try {
      // anyone may send the claim; the HYPE always goes to the holder
      await send({ address: getAddress(e.contract), abi: earnAbi, functionName: "claim", args: [getAddress(wallet), BigInt(e.cumulativeWei), e.proof as Hex[]] });
      setOk("Claimed to your wallet.");
      void earn.refetch();
    } catch (x) {
      setErr(txError(x));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card flex flex-col gap-4 p-6 sm:p-7">
      <Label>Holder payouts</Label>
      <p className="text-[14px] leading-relaxed text-marble-2">
        Part of the creator fees from ${BRAND.ticker} trading is shared with holders in HYPE, by hourly snapshot. Ranks from Holder up take part.
      </p>
      <div className="flex items-baseline gap-2 border-y border-seam py-3">
        <span className="font-display text-[34px] leading-none text-marble">{e ? fmt(claimable, 18, 6) : "0"}</span>
        <span className="text-[13px] text-marble-3">HYPE to claim</span>
      </div>
      {e ? (
        <Button className="self-start" disabled={busy || claimable === 0n} onClick={() => void claim()}>
          {busy ? "Claiming…" : address ? "Claim" : "Connect wallet"}
        </Button>
      ) : (
        <p className="text-[13px] text-marble-3">Nothing to claim yet. Payouts appear here after the first snapshot that includes your wallet.</p>
      )}
      <Status err={err} ok={ok} />
    </section>
  );
}

// ------------------------------------------------------------------ GPU rental

const CLASS_TIER: Record<string, string> = { consumer: "Public", pro: "Public", datacenter: "Pro", top: "Elite" };

export function GpuCard() {
  const qc = useQueryClient();
  const cap = useQuery({ queryKey: ["capacity"], queryFn: api.capacity, refetchInterval: 60_000 });
  const pods = useQuery({ queryKey: ["pods"], queryFn: api.pods, refetchInterval: 15_000, retry: false });
  const [gpu, setGpu] = useState("");
  const [key, setKey] = useState("");
  const [disk, setDisk] = useState("40");
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const list = cap.data?.gpus ?? [];
  const chosen = list.find((g) => g.id === gpu) ?? list.find((g) => g.available);
  const open = (pods.data ?? []).filter((p) => p.status === "starting" || p.status === "running" || p.status === "stopping");
  const past = (pods.data ?? []).filter((p) => !open.includes(p)).slice(0, 5);

  const start = async () => {
    if (!chosen) return;
    setErr("");
    setBusy("start");
    try {
      await api.startPod(chosen.id, key.trim(), Number(disk) || 40);
      setKey("");
      void qc.invalidateQueries({ queryKey: ["pods"] });
      void qc.invalidateQueries({ queryKey: ["me"] });
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  const stop = async (id: string) => {
    if (!window.confirm("Stop this machine? Its disk is deleted with it.")) return;
    setErr("");
    setBusy(id);
    try {
      await api.stopPod(id);
      void qc.invalidateQueries({ queryKey: ["pods"] });
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  return (
    <section className="card flex flex-col gap-5 p-6 sm:p-7 lg:col-span-3">
      <div className="flex flex-col gap-2">
        <Label>Rent a GPU</Label>
        <p className="text-[14px] leading-relaxed text-marble-2">
          A whole machine with PyTorch, Jupyter and SSH, billed per minute from your credit. It stops by itself when the credit runs out; the disk goes with it.
        </p>
      </div>

      {open.length > 0 && (
        <ul className="flex flex-col gap-3">
          {open.map((p) => (
            <li key={p.id} className="flex flex-col gap-2 rounded-[4px] border border-aqua/40 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[15px] text-marble">
                  {p.title} · <span className="font-mono text-[13px] text-marble-2">${p.priceUsdHr}/h</span>
                </span>
                <Chip tone={p.status === "running" ? "live" : "soon"}>{p.status}</Chip>
              </div>
              {p.ssh && <code className="break-all font-mono text-[12.5px] text-marble">{p.ssh}</code>}
              {p.jupyter && (
                <span className="flex flex-wrap items-center gap-2 text-[13px] text-marble-2">
                  <a className="text-aqua hover:underline" href={p.jupyter.url} target="_blank" rel="noreferrer">
                    Open Jupyter
                  </a>
                  {p.jupyter.password && <span className="font-mono text-[12px] text-marble-3">password {p.jupyter.password}</span>}
                </span>
              )}
              <span className="font-mono text-[12px] text-marble-3">
                billed ${Number(p.billedUsd).toFixed(4)}
                {p.minutesLeft != null && ` · credit for about ${p.minutesLeft} min`}
              </span>
              <Button kind="secondary" className="self-start" disabled={busy === p.id || p.status === "stopping"} onClick={() => void stop(p.id)}>
                {busy === p.id ? "Stopping…" : "Stop machine"}
              </Button>
            </li>
          ))}
        </ul>
      )}

      <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-5">
        {list.map((g) => (
          <button
            key={g.id}
            type="button"
            disabled={!g.available}
            aria-pressed={chosen?.id === g.id}
            onClick={() => setGpu(g.id)}
            className={`flex flex-col items-start gap-1 rounded-[4px] border p-3 text-left transition-colors disabled:opacity-40 ${chosen?.id === g.id ? "border-aqua bg-aqua/5" : "border-seam hover:border-marble-3"}`}
          >
            <span className="text-[14px] text-marble">{g.title}</span>
            <span className="font-mono text-[12px] text-marble-2">
              {g.vramGb} GB · ${g.priceUsdHr}/h
            </span>
            <span className="text-[11.5px] text-marble-3">{g.available ? `${CLASS_TIER[g.class] ?? ""} rank and up` : "No free machine now"}</span>
          </button>
        ))}
      </div>

      <form
        className="grid gap-3 lg:grid-cols-[1fr_120px_auto]"
        onSubmit={(e) => {
          e.preventDefault();
          void start();
        }}
      >
        <label className="sr-only" htmlFor="pod-key">SSH public key</label>
        <input id="pod-key" className={field + " text-[13px]"} placeholder="Your SSH public key: ssh-ed25519 AAAA…" value={key} onChange={(e) => setKey(e.target.value)} />
        <label className="sr-only" htmlFor="pod-disk">Disk in GB</label>
        <input id="pod-disk" className={field} inputMode="numeric" placeholder="Disk GB" value={disk} onChange={(e) => setDisk(e.target.value)} />
        <Button type="submit" disabled={!!busy || !chosen?.available || !key.trim()}>
          {busy === "start" ? "Starting…" : chosen ? `Start ${chosen.title}` : "No GPU free"}
        </Button>
      </form>
      <p className="text-[12.5px] text-marble-3">You need credit for at least 10 minutes of the machine to start it. Disk 20 to 200 GB.</p>
      {err && <p role="alert" className="text-[13.5px] text-cinnabar">{err}</p>}

      {past.length > 0 && (
        <ul className="divide-y divide-seam border-t border-seam text-[13px]">
          {past.map((p) => (
            <li key={p.id} className="flex flex-wrap justify-between gap-2 py-2.5 text-marble-3">
              <span>
                {p.title} · {p.status}
                {p.endReason ? ` (${p.endReason})` : ""}
              </span>
              <span className="font-mono">${Number(p.billedUsd).toFixed(4)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
