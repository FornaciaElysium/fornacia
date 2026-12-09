import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Loader2 } from "lucide-react";
import { api, ApiError, usd, type Job, type Model, type SchemaProp } from "../../lib/api";
import { KIND_LABEL, MODEL_META, useModels } from "../../lib/data";
import { AppShell, useMe } from "../../components/AppShell";
import { Button, Chip, Label } from "../../components/ui";

type Values = Record<string, string>;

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
        const ct = f.contentType ?? "";
        const media = ct.startsWith("image/") || /\.(png|jpe?g|webp)$/i.test(f.name) ? (
          <img src={f.url} alt={`Output ${f.name}`} className="w-full rounded-[4px] border border-seam bg-basalt" />
        ) : ct.startsWith("video/") || /\.mp4$/i.test(f.name) ? (
          <video src={f.url} controls loop autoPlay muted playsInline className="w-full rounded-[4px] border border-seam bg-basalt" />
        ) : ct.startsWith("audio/") || /\.(wav|mp3)$/i.test(f.name) ? (
          <audio src={f.url} controls className="w-full" />
        ) : null;
        return (
          <div key={f.name} className="flex flex-col gap-2">
            {media}
            <a href={f.url} download={f.name} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 self-start font-mono text-[12.5px] text-marble-2 transition-colors hover:text-marble">
              <Download className="size-3.5" strokeWidth={1.75} /> {f.name}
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
    if (model) setValues(defaults(model));
    setErr(null);
  }, [model?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const input = useMemo(() => (model ? toInput(model, values) : {}), [model, values]);
  const required = model?.inputSchema.required ?? [];
  const ready = model && required.every((k) => values[k]?.trim());

  const quote = useQuery({
    queryKey: ["quote", model?.id, input],
    queryFn: () => api.quote(model!.id, input),
    enabled: Boolean(ready),
    retry: false,
    staleTime: 60_000,
  });

  const job = useQuery({
    queryKey: ["job", jobId],
    queryFn: () => api.job(jobId!),
    enabled: Boolean(jobId),
    refetchInterval: (q) => (q.state.data && (q.state.data.status === "done" || q.state.data.status === "failed") ? false : 2000),
  });
  useEffect(() => {
    if (job.data?.status === "done" || job.data?.status === "failed") {
      qc.invalidateQueries({ queryKey: ["me"] });
      qc.invalidateQueries({ queryKey: ["jobs"] });
    }
  }, [job.data?.status, qc]);

  const free = Number(me.data?.tier.perks.freeDailyUsd ?? 0) > 0 && model?.freeForHolders;

  const run = async () => {
    if (!model || !ready) return;
    setSending(true);
    setErr(null);
    try {
      const j = await api.generate(model.id, input, useFree);
      setJobId(j.id);
    } catch (e) {
      const ae = e as ApiError;
      setErr(ae.status === 402 ? "Not enough credit. Deposits open with the token launch; until then you can pay per request with x402 from the API." : ae.message);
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
        {Object.entries(model.inputSchema.properties).map(([k, p]) => (
          <Field key={`${model.id}-${k}`} name={k} p={p} value={values[k] ?? ""} set={(v) => setValues((s) => ({ ...s, [k]: v }))} required={required.includes(k)} />
        ))}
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
          <Button type="submit" disabled={!ready || sending || (job.data && job.data.status !== "done" && job.data.status !== "failed")} className="w-full">
            {sending ? "Sending…" : "Strike"}
          </Button>
          {err && <p className="text-[14px] leading-relaxed text-cinnabar">{err}</p>}
        </div>
      </form>

      <section aria-label="Result" className="flex flex-col gap-4">
        <div className="flex items-center justify-between">
          <Label>Output</Label>
          {job.data && <span className="font-mono text-[11.5px] text-marble-3">{usd(Number(job.data.costMicro) / 1e6, 3)} · {job.data.paidWith}</span>}
        </div>
        {job.data ? (
          <JobResult job={job.data} />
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
