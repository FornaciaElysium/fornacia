import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Loader2 } from "lucide-react";
import { api, ApiError, safeUrl, usd, type Job, type Model, type SchemaProp } from "../../lib/api";
import { KIND_LABEL, MODEL_META, useModels } from "../../lib/data";
import { useSession } from "../../lib/session";
import { AppShell, useMe } from "../../components/AppShell";
import { Button, Chip, Label } from "../../components/ui";
import { ShareToGallery } from "./Share";

type Values = Record<string, string>;

const FINAL = new Set(["done", "failed"]);
/** A job the gateway will never show us (signed out, not ours, gone): stop polling it. */
const lost = (e: unknown) => e instanceof ApiError && (e.status === 401 || e.status === 403 || e.status === 404);

/** `value`, once it has stopped changing for `ms`. */
function useDebounced<T>(value: T, ms: number) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

const field = "w-full rounded-[4px] border border-seam bg-basalt px-3.5 py-2.5 text-[15px] text-marble placeholder:text-marble-3 transition-colors focus:border-marble-3 focus:outline-none";

function defaults(m: Model): Values {
  const v: Values = {};
  for (const [k, p] of Object.entries(m.inputSchema.properties)) if (p.default !== undefined) v[k] = String(p.default);
  return v;
}

function toInput(m: Model, v: Values) {
  const out: Record<string, unknown> = {};
  for (const [k, p] of Object.entries(m.inputSchema.properties)) {
    const raw = v[k];
    if (raw === undefined || raw === "") continue;
    out[k] = p.type === "integer" || p.type === "number" ? Number(raw) : raw;
  }
  return out;
}

const PLACEHOLDER: Record<string, string> = {
  prompt: "A bronze legionary helmet on black velvet, studio light",
  text: "Ave. The forge is lit, and every output is struck like coin.",
  imageUrl: "https://… a picture of one object on a plain background",
  voiceUrl: "https://… optional voice sample (wav or mp3, 5 to 20 s)",
};

/** Fields with their own control (the character picker), left out of the generic form. */
const OWN_FIELDS = new Set(["character", "strength"]);

/** Pick one of your trained characters for a model that takes one, and how strongly to apply it. */
function CharacterPicker({ value, strength, set, setStrength }: { value: string; strength: string; set: (v: string) => void; setStrength: (v: string) => void }) {
  const token = useSession();
  const q = useQuery({ queryKey: ["characters", token], queryFn: api.characters, enabled: Boolean(token), staleTime: 30_000 });
  const ready = (q.data?.characters ?? []).filter((c) => c.status === "ready");
  const picked = ready.find((c) => c.id === value);
  // a character from a link that is not (or no longer) one of yours and trained: never send it unseen
  useEffect(() => {
    if (q.isSuccess && value && !picked) set("");
  }, [q.isSuccess, value, picked, set]);
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor="f-character" className="flex items-center justify-between">
        <span className="label text-marble-2">character</span>
        <Link to="/app/characters" className="font-mono text-[11px] text-aqua hover:underline">
          {ready.length ? "manage" : "train one"}
        </Link>
      </label>
      <select id="f-character" value={picked ? value : ""} onChange={(e) => set(e.target.value)} className={`${field} font-mono text-[13.5px]`} disabled={!ready.length}>
        <option value="">{ready.length ? "None" : "No trained characters yet"}</option>
        {ready.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name} ({c.kind === "style" ? "style" : "subject"})
          </option>
        ))}
      </select>
      {picked && (
        <>
          <p className="text-[13px] leading-relaxed text-marble-3">
            Its word is <span className="font-mono text-marble-2">{picked.trigger}</span>. Use it in the prompt to place it, or it is added for you.
          </p>
          <label htmlFor="f-strength" className="flex items-center justify-between">
            <span className="label text-marble-2">strength</span>
            <span className="font-mono text-[11px] text-marble-3">{Number(strength || 1).toFixed(1)}</span>
          </label>
          <input id="f-strength" type="range" min={0.2} max={1.5} step={0.1} value={strength || "1"} onChange={(e) => setStrength(e.target.value)} className="accent-[var(--color-aqua)]" />
        </>
      )}
    </div>
  );
}

function Field({ name, p, value, set, required }: { name: string; p: SchemaProp; value: string; set: (v: string) => void; required: boolean }) {
  const id = `f-${name}`;
  const label = (
    <label htmlFor={id} className="flex items-center justify-between">
      <span className="label text-marble-2">
        {name}
        {required && <span className="text-aqua"> *</span>}
      </span>
      {p.maxLength && <span className="font-mono text-[11px] text-marble-3">{value.length}/{p.maxLength}</span>}
      {p.minimum !== undefined && p.maximum !== undefined && name !== "seed" && <span className="font-mono text-[11px] text-marble-3">{p.minimum}–{p.maximum}</span>}
    </label>
  );
  if (p.enum)
    return (
      <div className="flex flex-col gap-2">
        {label}
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={name}>
          {p.enum.map((o) => (
            <button key={o} type="button" role="radio" aria-checked={value === o} onClick={() => set(o)} className={`h-9 rounded-[2px] border px-3 font-mono text-[13px] transition-colors ${value === o ? "border-aqua/70 bg-aqua/10 text-marble" : "border-seam text-marble-2 hover:border-seam-2"}`}>
              {o}
            </button>
          ))}
        </div>
      </div>
    );
  if (name === "prompt" || name === "text")
    return (
      <div className="flex flex-col gap-2">
        {label}
        <textarea id={id} rows={name === "text" ? 6 : 4} maxLength={p.maxLength} value={value} onChange={(e) => set(e.target.value)} placeholder={PLACEHOLDER[name]} className={`${field} resize-y leading-relaxed`} />
      </div>
    );
  if (p.type === "integer")
    return (
      <div className="flex flex-col gap-2">
        {label}
        <input id={id} type="number" inputMode="numeric" min={p.minimum} max={p.maximum} step={name === "width" || name === "height" ? 64 : 1} value={value} onChange={(e) => set(e.target.value)} placeholder={name === "seed" ? "random" : ""} className={`${field} font-mono`} />
      </div>
    );
  return (
    <div className="flex flex-col gap-2">
      {label}
      <input id={id} type="url" value={value} onChange={(e) => set(e.target.value)} placeholder={PLACEHOLDER[name] ?? ""} className={`${field} font-mono text-[13.5px]`} />
    </div>
  );
}

export function JobResult({ job }: { job: Job }) {
  if (job.status === "failed")
    return (
      <div className="flex flex-col gap-2 rounded-[4px] border border-cinnabar/40 bg-cinnabar/5 p-5">
        <span className="label text-cinnabar">Failed · refunded</span>
        <p className="text-[14.5px] text-marble-2">{job.error ?? "The job failed."} Its cost has been returned to your balance.</p>
      </div>
    );
  if (job.status !== "done")
    return (
      <div className="flex aspect-square w-full flex-col items-center justify-center gap-4 rounded-[4px] border border-seam bg-basalt">
        <Loader2 className="size-6 animate-spin text-aqua" strokeWidth={1.5} />
        <span className="label">{job.status === "queued" ? "Queued for a GPU" : "Forging"}</span>
      </div>
    );
  return (
    <div className="flex flex-col gap-3">
      {job.files.map((f) => {
        const url = safeUrl(f.url);
        if (!url) return null;
        const ct = f.contentType ?? "";
        const media = ct.startsWith("image/") || /\.(png|jpe?g|webp)$/i.test(f.name) ? (
          <img src={url} alt={`Output ${f.name}`} className="w-full rounded-[4px] border border-seam bg-basalt" />
        ) : ct.startsWith("video/") || /\.mp4$/i.test(f.name) ? (
          <video src={url} controls loop autoPlay muted playsInline className="w-full rounded-[4px] border border-seam bg-basalt" />
        ) : ct.startsWith("audio/") || /\.(wav|mp3)$/i.test(f.name) ? (
          <audio src={url} controls className="w-full" />
        ) : null;
        return (
          <div key={f.name} className="flex flex-col gap-2">
            {media}
            <a href={url} download={f.name} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 self-start font-mono text-[12.5px] text-marble-2 transition-colors hover:text-marble">
              <Download className="size-3.5" strokeWidth={1.75} aria-hidden /> {f.name}
              {f.bytes ? <span className="text-marble-3">· {(f.bytes / 1024).toFixed(0)} KB</span> : null}
            </a>
          </div>
        );
      })}
    </div>
  );
}

function Workbench() {
  const models = useModels();
  const me = useMe();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const list = models.data ?? [];
  const model = list.find((m) => m.id === params.get("model")) ?? list[0];
  const [values, setValues] = useState<Values>({});
  const [useFree, setUseFree] = useState(true);
  const [jobId, setJobId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    if (model) {
      const v = defaults(model);
      const ch = params.get("character");
      if (ch && model.inputSchema.properties.character) v.character = ch;
      setValues(v);
    }
    setErr(null);
  }, [model?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const input = useMemo(() => (model ? toInput(model, values) : {}), [model, values]);
  const required = model?.inputSchema.required ?? [];
  const ready = Boolean(model && required.every((k) => values[k]?.trim()));
  // quote once typing pauses, not on every keystroke; model, input and readiness move together
  const asked = useDebounced(useMemo(() => ({ id: model?.id, input, ready }), [model?.id, input, ready]), 350);

  const quote = useQuery({
    queryKey: ["quote", asked.id, asked.input],
    queryFn: () => api.quote(asked.id!, asked.input),
    enabled: asked.ready && Boolean(asked.id),
    retry: false,
    staleTime: 60_000,
  });

  const job = useQuery({
    queryKey: ["job", jobId],
    queryFn: () => api.job(jobId!),
    enabled: Boolean(jobId),
    refetchInterval: (q) => (FINAL.has(q.state.data?.status ?? "") || lost(q.state.error) ? false : 2000),
    retry: (n, e) => !lost(e) && n < 2,
  });
  const jobFinal = FINAL.has(job.data?.status ?? "");
  useEffect(() => {
    if (jobFinal) {
      qc.invalidateQueries({ queryKey: ["me"] });
      qc.invalidateQueries({ queryKey: ["jobs"] });
    }
  }, [jobFinal, jobId, qc]);
  const running = Boolean(job.data && !jobFinal && !lost(job.error));

  const free = Number(me.data?.tier.perks.freeDailyUsd ?? 0) > 0 && model?.freeForHolders;

  const run = async () => {
    if (!model || !ready) return;
    setSending(true);
    setErr(null);
    try {
      const j = await api.generate(model.id, input, useFree);
      qc.setQueryData(["job", j.id], j); // show it at once instead of after the first poll
      setJobId(j.id);
    } catch (e) {
      const ae = e as ApiError;
      setErr(ae.status === 402 ? "Not enough credit. Top up under Account with $FORN (+25%), USDC or HYPE, or pay per request with x402 from the API." : ae.message);
    } finally {
      setSending(false);
    }
  };

  if (!model) return <div className="wrap py-20"><div className="card h-96 animate-pulse" /></div>;

  return (
    <div className="wrap-wide grid gap-8 py-10 lg:grid-cols-[260px_1fr_1fr] lg:py-12">
      <aside className="flex flex-col gap-3">
        <Label>Furnace</Label>
        <ul className="flex gap-2 overflow-x-auto lg:flex-col lg:overflow-visible">
          {list.map((m) => (
            <li key={m.id} className="shrink-0">
              <button
                type="button"
                onClick={() => setParams({ model: m.id })}
                aria-pressed={m.id === model.id}
                className={`flex w-full flex-col items-start gap-1 rounded-[4px] border px-4 py-3 text-left transition-colors ${m.id === model.id ? "border-aqua/60 bg-aqua/[0.06]" : "border-seam bg-slate hover:border-seam-2"}`}
              >
                <span className="text-[14.5px] text-marble">{m.title}</span>
                <span className="font-mono text-[11px] uppercase tracking-[0.1em] text-marble-3">
                  {KIND_LABEL[m.kind]} · {MODEL_META[m.id]?.price.split(" ")[0]}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </aside>

      <form
        className="card flex flex-col gap-6 p-6 sm:p-7"
        onSubmit={(e) => {
          e.preventDefault();
          void run();
        }}
      >
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Chip tone={model.available ? "live" : "soon"}>{model.available ? "Live" : "Warming"}</Chip>
            <Chip>{model.license}</Chip>
          </div>
          <h1 className="font-display text-[34px] leading-none text-marble">{model.title}</h1>
          <p className="text-[14.5px] text-marble-2">{MODEL_META[model.id]?.blurb}</p>
        </div>
        {Object.entries(model.inputSchema.properties)
          .filter(([k]) => !OWN_FIELDS.has(k))
          .map(([k, p]) => (
            <Field key={`${model.id}-${k}`} name={k} p={p} value={values[k] ?? ""} set={(v) => setValues((s) => ({ ...s, [k]: v }))} required={required.includes(k)} />
          ))}
        {model.inputSchema.properties.character && (
          <CharacterPicker
            value={values.character ?? ""}
            strength={values.strength ?? "1"}
            set={(v) => setValues((s) => ({ ...s, character: v }))}
            setStrength={(v) => setValues((s) => ({ ...s, strength: v }))}
          />
        )}
        {free && (
          <label className="flex cursor-pointer items-center gap-3 text-[14px] text-marble-2">
            <input type="checkbox" checked={useFree} onChange={(e) => setUseFree(e.target.checked)} className="size-4 accent-[var(--color-aqua)]" />
            Use my free daily allowance first ({usd(me.data?.tier.perks.freeDailyUsd, 2)} a day)
          </label>
        )}
        <div className="mt-auto flex flex-col gap-4 border-t border-seam pt-5">
          <div className="flex items-end justify-between gap-4">
            <div className="flex flex-col gap-1">
              <Label>Price</Label>
              <span className="font-display text-[40px] font-semibold leading-none text-marble" aria-live="polite">
                {quote.data ? usd(quote.data.priceUsd, 3) : quote.isError ? <span className="text-[16px] text-cinnabar">{(quote.error as Error).message}</span> : "—"}
              </span>
            </div>
            <span className="text-right font-mono text-[11.5px] text-marble-3">
              Balance {usd(me.data?.balanceUsd, 2)}
              <br />
              refunded if it fails
            </span>
          </div>
          <Button type="submit" disabled={!ready || sending || running} className="w-full">
            {sending ? "Sending…" : "Strike"}
          </Button>
          {err && <p role="alert" className="text-[14px] leading-relaxed text-cinnabar">{err}</p>}
        </div>
      </form>

      <section aria-label="Result" className="flex flex-col gap-4">
        <div className="flex items-center justify-between">
          <Label>Output</Label>
          {job.data && <span className="font-mono text-[11.5px] text-marble-3">{usd(Number(job.data.costMicro) / 1e6, 3)} · {job.data.paidWith}</span>}
        </div>
        {job.data ? (
          <>
            <JobResult job={job.data} />
            <ShareToGallery job={job.data} />
          </>
        ) : job.isError ? (
          <p role="alert" className="rounded-[4px] border border-cinnabar/40 bg-cinnabar/5 p-5 text-[14.5px] text-marble-2">
            Could not load this job: {(job.error as Error).message}. It is listed in <Link to="/app/outputs" className="underline decoration-seam-2 underline-offset-4 hover:text-marble">Outputs</Link> once it finishes.
          </p>
        ) : (
          <div className="flex aspect-square w-full flex-col items-center justify-center gap-3 rounded-[4px] border border-dashed border-seam-2 bg-basalt/60 p-8 text-center">
            <span className="font-display text-[26px] italic text-marble-3">The anvil is waiting.</span>
            <span className="text-[14px] text-marble-3">Your output appears here. Past ones live in <Link to="/app/outputs" className="underline decoration-seam-2 underline-offset-4 hover:text-marble">Outputs</Link>.</span>
          </div>
        )}
      </section>
    </div>
  );
}

export default function Forge() {
  return (
    <AppShell>
      <Workbench />
    </AppShell>
  );
}
