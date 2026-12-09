import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAccount, useSwitchChain } from "wagmi";
import { getWalletClient } from "wagmi/actions";
import { useConnectModal } from "@rainbow-me/rainbowkit";
import { BaseError, formatEther, getAddress, hashTypedData, isAddress, isHex, zeroAddress, type Address, type Hex } from "viem";
import { Button, Chip, CopyButton, Label } from "../../components/ui";
import { ELYSIUM } from "../../lib/config";
import { elysium, wagmiConfig } from "../../lib/wallet";
import {
  callMatches,
  deploymentFromHyperEvm,
  elysiumClient,
  factoryAbi,
  makeCall,
  newDeployment,
  packSignatures,
  predictOnElysium,
  proposalLink,
  readProposal,
  readSafe,
  safeAbi,
  toSafeTx,
  typedData,
  validSigners,
  type Call,
  type Deployment,
  type Proposal,
} from "../../lib/safe";

const field =
  "w-full rounded-[4px] border border-seam bg-basalt px-3.5 py-2.5 font-mono text-[13.5px] text-marble placeholder:text-marble-3 focus:border-marble-3 focus:outline-none";
const SAFE_KEY = "fx.safe";
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
/** First line of the error, plus the revert reason, which viem puts on a later line. */
const errText = (e: unknown) => {
  const head = ((e as { shortMessage?: string }).shortMessage ?? (e as Error).message ?? String(e)).split("\n")[0]!;
  const hit = e instanceof BaseError ? (e.walk((x) => typeof (x as { reason?: unknown }).reason === "string") as { reason?: string } | null) : null;
  const reason = hit?.reason;
  return reason && !head.includes(reason) ? `${head} ${reason}` : head;
};
/** Gas estimated on Elysium itself, so a wallet still pointed at another chain cannot get it wrong. */
const withMargin = (g: bigint) => (g * 13n) / 10n;

function Card({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="card flex flex-col gap-5 p-6 sm:p-7">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-display text-[22px] text-marble">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Err({ children }: { children: ReactNode }) {
  return children ? (
    <p role="alert" className="text-[13.5px] leading-relaxed text-cinnabar">
      {children}
    </p>
  ) : null;
}

/** Connect, then make sure the wallet is on Elysium before it signs or sends anything. */
function useElysiumWallet() {
  const { address, chainId } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const { openConnectModal } = useConnectModal();
  const ready = async () => {
    if (!address) {
      openConnectModal?.();
      throw new Error("connect a wallet first");
    }
    if (chainId !== ELYSIUM.id) await switchChainAsync({ chainId: ELYSIUM.id });
    // A fresh client for Elysium: the one from before the switch is still bound to the old chain.
    const wallet = await getWalletClient(wagmiConfig, { chainId: ELYSIUM.id, account: address });
    if ((await wallet.getChainId()) !== ELYSIUM.id) throw new Error(`switch your wallet to Elysium (chain ${ELYSIUM.id}) and try again`);
    return { address, wallet };
  };
  return { address, ready };
}

// ------------------------------------------------------------------ deploy

function Deploy({ target, onDone, initialTx = "" }: { target: Address; onDone: () => void; initialTx?: string }) {
  const { ready } = useElysiumWallet();
  const [mode, setMode] = useState<"copy" | "new">("copy");
  const [txHash, setTxHash] = useState(initialTx);
  const [owners, setOwners] = useState("");
  const [threshold, setThreshold] = useState("2");
  const [salt, setSalt] = useState("0");
  const [plan, setPlan] = useState<{ d: Deployment; at: Address } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const check = async () => {
    setErr("");
    setPlan(null);
    setBusy(true);
    try {
      let d: Deployment;
      if (mode === "copy") {
        if (!isHex(txHash.trim()) || txHash.trim().length !== 66) throw new Error("paste the 0x… hash of the Safe's creation transaction on HyperEVM");
        d = await deploymentFromHyperEvm(txHash.trim() as Hex);
      } else {
        const list = owners.split(/[\s,]+/).filter(Boolean);
        if (list.length === 0 || !list.every((a) => isAddress(a))) throw new Error("owners: one address per line");
        const uniq = [...new Set(list.map((a) => getAddress(a)))];
        const t = Number(threshold);
        if (!Number.isInteger(t) || t < 1 || t > uniq.length) throw new Error(`threshold must be between 1 and ${uniq.length}`);
        if (!/^\d+$/.test(salt.trim())) throw new Error("salt must be a whole number");
        d = newDeployment(uniq, t, BigInt(salt.trim()));
      }
      setPlan({ d, at: await predictOnElysium(d) });
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const deploy = async () => {
    if (!plan) return;
    setErr("");
    setBusy(true);
    try {
      const { address, wallet } = await ready();
      const call = {
        address: plan.d.factory,
        abi: factoryAbi,
        functionName: "createProxyWithNonce",
        args: [plan.d.singleton, plan.d.initializer, plan.d.saltNonce],
        account: address,
      } as const;
      await elysiumClient.simulateContract(call);
      const gas = withMargin(await elysiumClient.estimateContractGas(call));
      const hash = await wallet.writeContract({ ...call, chain: elysium, gas });
      const rc = await elysiumClient.waitForTransactionReceipt({ hash });
      if (rc.status !== "success") throw new Error(`deployment reverted (${hash})`);
      onDone();
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const same = plan && plan.at === target;
  return (
    <Card title="Deploy this Safe on Elysium" aside={<Chip tone="soon">Not on Elysium yet</Chip>}>
      <p className="text-[14.5px] leading-relaxed text-marble-2">
        Copying the HyperEVM creation gives the <b className="text-marble">same address on both chains</b>. Anyone can send the deployment; it only costs gas, and the owners and threshold come from the creation itself.
      </p>
      <div className="flex gap-2">
        {(["copy", "new"] as const).map((m) => (
          <button key={m} type="button" onClick={() => (setMode(m), setPlan(null), setErr(""))} className={`rounded-[2px] px-3 py-2 text-[14px] ${mode === m ? "bg-slate-2 text-marble" : "text-marble-3 hover:text-marble"}`}>
            {m === "copy" ? "Copy from HyperEVM" : "New Safe"}
          </button>
        ))}
      </div>
      {mode === "copy" ? (
        <label className="flex flex-col gap-2">
          <Label>Creation transaction on HyperEVM</Label>
          <input className={field} value={txHash} onChange={(e) => setTxHash(e.target.value)} placeholder="0x… (Safe app → Settings, or the explorer)" />
        </label>
      ) : (
        <div className="grid gap-4 sm:grid-cols-[1fr_auto_auto]">
          <label className="flex flex-col gap-2">
            <Label>Owners, one per line</Label>
            <textarea className={`${field} min-h-28`} value={owners} onChange={(e) => setOwners(e.target.value)} />
          </label>
          <label className="flex flex-col gap-2">
            <Label>Threshold</Label>
            <input className={`${field} w-24`} value={threshold} onChange={(e) => setThreshold(e.target.value)} />
          </label>
          <label className="flex flex-col gap-2">
            <Label>Salt</Label>
            <input className={`${field} w-28`} value={salt} onChange={(e) => setSalt(e.target.value)} />
          </label>
        </div>
      )}
      <Button kind="secondary" className="self-start" onClick={check} disabled={busy}>
        {busy && !plan ? "Checking…" : "Check"}
      </Button>
      {plan && (
        <div className="flex flex-col gap-3 rounded-[4px] border border-seam p-4 text-[14px]">
          <Row k="Address on Elysium" v={plan.at} />
          <Row k="Threshold" v={`${plan.d.threshold} of ${plan.d.owners.length}`} />
          {plan.d.owners.map((o, i) => (
            <Row key={o} k={`Owner ${i + 1}`} v={o} />
          ))}
          {!same && (
            <Err>
              This would create {short(plan.at)}, not the Safe you entered ({short(target)}). {mode === "copy" ? "Check the transaction hash." : "Use the HyperEVM copy to get the same address."}
            </Err>
          )}
          <Button className="self-start" onClick={deploy} disabled={busy || !same}>
            {busy ? "Deploying…" : "Deploy on Elysium"}
          </Button>
        </div>
      )}
      <Err>{err}</Err>
    </Card>
  );
}

function Row({ k, v, mono = true }: { k: string; v: ReactNode; mono?: boolean }) {
  return (
    <div className="flex flex-col gap-1 sm:flex-row sm:gap-4">
      <span className="w-44 shrink-0 text-marble-3">{k}</span>
      <span className={`break-all text-marble ${mono ? "font-mono text-[13px]" : ""}`}>{v}</span>
    </div>
  );
}

// ------------------------------------------------------------------ build

function Builder({ safe, nonce, onCreate }: { safe: Address; nonce: bigint; onCreate: (p: Proposal) => void }) {
  const [calls, setCalls] = useState<Call[]>([]);
  const [to, setTo] = useState("");
  const [value, setValue] = useState("0");
  const [mode, setMode] = useState<"fn" | "raw">("fn");
  const [fn, setFn] = useState("");
  const [args, setArgs] = useState("");
  const [raw, setRaw] = useState("");
  const [accept, setAccept] = useState("");
  const [err, setErr] = useState("");

  const add = () => {
    setErr("");
    try {
      const c = makeCall(to, value, mode === "raw" ? { raw } : { fn, args: args.split("\n").filter((a) => a.trim() !== "") });
      setCalls((cs) => [...cs, c]);
      setTo("");
      setValue("0");
      setFn("");
      setArgs("");
      setRaw("");
    } catch (e) {
      setErr(errText(e));
    }
  };
  const addAccept = () => {
    setErr("");
    try {
      const list = accept.split(/[\s,]+/).filter(Boolean);
      if (list.length === 0) throw new Error("paste the contract addresses, one per line");
      setCalls((cs) => [...cs, ...list.map((a) => makeCall(a, "0", { fn: "acceptOwnership()", args: [] }))]);
      setAccept("");
    } catch (e) {
      setErr(errText(e));
    }
  };

  return (
    <Card title="New transaction" aside={<Chip>Nonce {nonce.toString()}</Chip>}>
      <details className="rounded-[4px] border border-seam p-4">
        <summary className="cursor-pointer text-[14.5px] text-marble">Shortcut: accept ownership of the Fornacia contracts</summary>
        <div className="mt-4 flex flex-col gap-3">
          <textarea className={`${field} min-h-28`} value={accept} onChange={(e) => setAccept(e.target.value)} placeholder="Oracle, credits, receipts, earn and buyback addresses, one per line" />
          <Button kind="secondary" className="self-start" onClick={addAccept}>
            Add acceptOwnership calls
          </Button>
        </div>
      </details>

      <div className="grid gap-4 sm:grid-cols-[1fr_10rem]">
        <label className="flex flex-col gap-2">
          <Label>To</Label>
          <input className={field} value={to} onChange={(e) => setTo(e.target.value)} placeholder="0x…" />
        </label>
        <label className="flex flex-col gap-2">
          <Label>Value (HYPE)</Label>
          <input className={field} value={value} onChange={(e) => setValue(e.target.value)} />
        </label>
      </div>
      <div className="flex gap-2">
        {(["fn", "raw"] as const).map((m) => (
          <button key={m} type="button" onClick={() => setMode(m)} className={`rounded-[2px] px-3 py-2 text-[14px] ${mode === m ? "bg-slate-2 text-marble" : "text-marble-3 hover:text-marble"}`}>
            {m === "fn" ? "Function" : "Raw calldata"}
          </button>
        ))}
      </div>
      {mode === "fn" ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="flex flex-col gap-2">
            <Label>Function</Label>
            <input className={field} value={fn} onChange={(e) => setFn(e.target.value)} placeholder="setDailyBurnCap(uint256 cap)" />
          </label>
          <label className="flex flex-col gap-2">
            <Label>Arguments, one per line</Label>
            <textarea className={`${field} min-h-11`} value={args} onChange={(e) => setArgs(e.target.value)} placeholder="1000000000000000000000" />
          </label>
        </div>
      ) : (
        <label className="flex flex-col gap-2">
          <Label>Calldata</Label>
          <textarea className={`${field} min-h-20`} value={raw} onChange={(e) => setRaw(e.target.value)} placeholder="0x (empty for a plain HYPE transfer)" />
        </label>
      )}
      <Button kind="secondary" className="self-start" onClick={add}>
        Add call
      </Button>
      <Err>{err}</Err>

      {calls.length > 0 && (
        <div className="flex flex-col gap-3">
          <Label>Calls in this transaction</Label>
          {calls.map((c, i) => (
            <div key={i} className="flex items-start justify-between gap-3 rounded-[4px] border border-seam p-4">
              <CallView c={c} i={i} />
              <button type="button" onClick={() => setCalls((cs) => cs.filter((_, k) => k !== i))} className="text-[13px] text-marble-3 hover:text-cinnabar">
                Remove
              </button>
            </div>
          ))}
          <Button className="self-start" onClick={() => onCreate({ v: 1, chainId: ELYSIUM.id, safe, nonce: nonce.toString(), calls, sigs: {} })}>
            Create proposal
          </Button>
        </div>
      )}
    </Card>
  );
}

function CallView({ c, i }: { c: Call; i: number }) {
  const ok = callMatches(c);
  return (
    <div className="flex min-w-0 flex-col gap-1.5 text-[14px]">
      <span className="text-marble-3">Call {i + 1}</span>
      <Row k="To" v={c.to} />
      {c.value !== "0" && <Row k="Value" v={`${formatEther(BigInt(c.value))} HYPE`} />}
      {c.fn ? (
        <Row
          k="Function"
          v={
            <>
              {c.fn}
              {(c.args ?? []).length > 0 && ` (${(c.args ?? []).join(", ")})`}{" "}
              {ok ? <span className="text-verdigris">✓ matches calldata</span> : <span className="text-cinnabar">✗ does not match the calldata: do not sign</span>}
            </>
          }
        />
      ) : (
        <Row k="Calldata" v={c.data === "0x" ? "none (plain transfer)" : c.data} />
      )}
    </div>
  );
}

// ------------------------------------------------------------------ sign and execute

function ProposalView({ p, owners, threshold, current, onChange, onDone }: { p: Proposal; owners: Address[]; threshold: number; current: bigint; onChange: (p: Proposal) => void; onDone: () => void }) {
  const { address, ready } = useElysiumWallet();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState<Hex | null>(null);
  const safeTxHash = useMemo(() => hashTypedData(typedData(p)), [p]);
  const sigs = useQuery({ queryKey: ["safe-sigs", safeTxHash, Object.keys(p.sigs).join(), owners.join()], queryFn: () => validSigners(p, owners) });
  const valid = sigs.data ?? new Map<Address, Hex>();
  const stale = BigInt(p.nonce) < current;
  const isOwner = !!address && owners.includes(getAddress(address));

  const sign = async () => {
    setErr("");
    setBusy(true);
    try {
      const { address: me, wallet } = await ready();
      let sig = await wallet.signTypedData({ account: me, ...typedData(p) });
      const v = parseInt(sig.slice(-2), 16);
      if (v < 27) sig = (sig.slice(0, -2) + (v + 27).toString(16)) as Hex; // some wallets return v as 0/1
      onChange({ ...p, sigs: { ...p.sigs, [getAddress(me)]: sig } });
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const execute = async () => {
    setErr("");
    setBusy(true);
    try {
      const { address: me, wallet } = await ready();
      const tx = toSafeTx(p);
      const args = [tx.to, tx.value, tx.data, tx.operation, 0n, 0n, 0n, zeroAddress, zeroAddress, packSignatures(valid, threshold)] as const;
      const call = { address: p.safe, abi: safeAbi, functionName: "execTransaction", args, account: me } as const;
      await elysiumClient.simulateContract(call);
      const gas = withMargin(await elysiumClient.estimateContractGas(call));
      const hash = await wallet.writeContract({ ...call, chain: elysium, gas });
      const rc = await elysiumClient.waitForTransactionReceipt({ hash });
      if (rc.status !== "success") throw new Error(`execution reverted (${hash})`);
      setDone(hash);
      onDone();
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title={`Proposal · nonce ${p.nonce}`} aside={<Chip tone={valid.size >= threshold ? "live" : "soon"}>{`${valid.size} of ${threshold} signed`}</Chip>}>
      {stale && !done && <Err>The Safe is already past nonce {p.nonce}: this proposal was executed or replaced and can no longer run.</Err>}
      <div className="flex flex-col gap-3">
        {p.calls.map((c, i) => (
          <div key={i} className="rounded-[4px] border border-seam p-4">
            <CallView c={c} i={i} />
          </div>
        ))}
      </div>
      <div className="flex flex-col gap-2 text-[14px]">
        <Row k="Safe" v={p.safe} />
        <Row k="Safe tx hash" v={safeTxHash} />
        <p className="text-[13px] text-marble-3">Hardware wallets show this hash: it must match before you approve. {p.calls.length > 1 && "Batches run through Safe's MultiSendCallOnly."}</p>
      </div>
      <div className="flex flex-col gap-2">
        <Label>Signatures</Label>
        {owners.map((o) => (
          <div key={o} className="flex items-center gap-3 font-mono text-[13px]">
            <span className={valid.has(o) ? "text-verdigris" : "text-marble-3"}>{valid.has(o) ? "✓" : "·"}</span>
            <span className="break-all text-marble">{o}</span>
            {address && getAddress(address) === o && <span className="text-marble-3">(you)</span>}
          </div>
        ))}
      </div>
      {done ? (
        <p className="text-[14.5px] text-verdigris">Executed on Elysium: <span className="break-all font-mono text-[13px]">{done}</span></p>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          {isOwner && !valid.has(getAddress(address!)) && !stale && (
            <Button onClick={sign} disabled={busy}>
              {busy ? "Waiting for wallet…" : "Sign"}
            </Button>
          )}
          {!address && <Button onClick={() => ready().catch(() => {})}>Connect wallet</Button>}
          {address && !isOwner && <span className="text-[14px] text-marble-3">This wallet is not an owner of the Safe.</span>}
          <CopyButton text={proposalLink(p)} label="Copy link for the next signer" />
          {valid.size >= threshold && !stale && (
            <Button kind="secondary" onClick={execute} disabled={busy}>
              {busy ? "Executing…" : "Execute"}
            </Button>
          )}
        </div>
      )}
      <Err>{err}</Err>
    </Card>
  );
}

// ------------------------------------------------------------------ page

export default function SafePage() {
  // ?safe=0x…&copy=0x… opens straight on a Safe and its HyperEVM creation (a link we can hand to owners)
  const [query] = useState(() => new URLSearchParams(window.location.search));
  const [proposal, setProposal] = useState<Proposal | null>(() => readProposal(window.location.hash));
  const [addr, setAddr] = useState(() => proposal?.safe ?? query.get("safe") ?? localStorage.getItem(SAFE_KEY) ?? "");
  const safe = isAddress(addr.trim()) ? getAddress(addr.trim()) : null;
  const info = useQuery({ queryKey: ["safe", safe], queryFn: () => readSafe(elysiumClient, safe!), enabled: !!safe });

  useEffect(() => {
    if (safe) localStorage.setItem(SAFE_KEY, safe);
  }, [safe]);
  // Keep the link in the address bar in step with the signatures collected so far.
  const update = (p: Proposal | null) => {
    setProposal(p);
    window.history.replaceState(null, "", p ? proposalLink(p) : "/app/safe");
  };
  const i = info.data;

  return (
    <div className="pt-16">
      <div className="wrap-wide flex flex-col gap-6 py-10 sm:py-14">
        <div className="flex flex-col gap-3">
          <Label>Treasury</Label>
          <h1 className="font-display text-[clamp(30px,4vw,44px)] leading-tight text-marble">Safe on Elysium</h1>
          <p className="max-w-[70ch] text-[15.5px] leading-relaxed text-marble-2">
            Runs the official Safe contracts on Elysium, where the Safe app is not available. Each owner signs in their own wallet; the link carries the transaction and the signatures, and nothing is stored on our servers.
          </p>
        </div>

        <Card title="Safe">
          <label className="flex flex-col gap-2">
            <Label>Safe address</Label>
            <input className={field} value={addr} onChange={(e) => setAddr(e.target.value)} placeholder="0x… (the same address as on HyperEVM)" disabled={!!proposal} />
          </label>
          {info.isLoading && <p className="text-[14px] text-marble-3">Reading Elysium…</p>}
          <Err>{info.error ? errText(info.error) : ""}</Err>
          {i?.deployed && (
            <div className="flex flex-col gap-2 text-[14px]">
              <Row k="Version" v={i.version} />
              <Row k="Threshold" v={`${i.threshold} of ${i.owners.length}`} />
              <Row k="Balance" v={`${formatEther(i.balance)} HYPE`} />
              {i.owners.map((o, k) => (
                <Row key={o} k={`Owner ${k + 1}`} v={o} />
              ))}
              {i.threshold < 2 && <Err>A threshold of 1 lets any single key move everything. Raise it to 2 or more.</Err>}
            </div>
          )}
        </Card>

        {safe && i && !i.deployed && <Deploy target={safe} onDone={() => info.refetch()} initialTx={query.get("copy") ?? ""} />}
        {i?.deployed && proposal && (
          <ProposalView p={proposal} owners={i.owners} threshold={i.threshold} current={i.nonce} onChange={update} onDone={() => info.refetch()} />
        )}
        {i?.deployed && proposal && (
          <Button kind="quiet" className="self-start" onClick={() => update(null)}>
            Close this proposal and start another
          </Button>
        )}
        {i?.deployed && !proposal && safe && <Builder safe={safe} nonce={i.nonce} onCreate={update} />}
      </div>
    </div>
  );
}
