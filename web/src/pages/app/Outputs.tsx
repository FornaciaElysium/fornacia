import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api, safeUrl, usd, type Job } from "../../lib/api";
import { useModels } from "../../lib/data";
import { AppShell, useSession } from "../../components/AppShell";
import { Button, Chip } from "../../components/ui";
import { JobResult } from "./Forge";
import { ShareToGallery } from "./Share";

const tone = (s: string) => (s === "done" ? "live" : s === "failed" ? "error" : "soon") as "live" | "error" | "soon";

function Thumb({ job }: { job: Job }) {
  const f = job.files[0];
  const url = safeUrl(f?.url);
  if (job.status !== "done" || !f || !url) return <div className="flex aspect-square items-center justify-center bg-basalt font-mono text-[11px] uppercase tracking-[0.12em] text-marble-3">{job.status}</div>;
  const ct = f.contentType ?? "";
  if (ct.startsWith("image/") || /\.(png|jpe?g|webp)$/i.test(f.name)) return <img src={url} alt="" loading="lazy" className="aspect-square w-full bg-basalt object-cover" />;
  if (ct.startsWith("video/") || /\.mp4$/i.test(f.name)) return <video src={url} muted playsInline preload="metadata" className="aspect-square w-full bg-basalt object-cover" />;
  return <div className="flex aspect-square items-center justify-center bg-basalt font-mono text-[12px] text-marble-2">{f.name}</div>;
}

/** One output, full size. Escape or a click outside closes it; focus goes back where it was. */
function Viewer({ job, title, close }: { job: Job; title: string; close: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
      if (e.key !== "Tab" || !box.current) return;
      // keep Tab inside the dialog
      const items = box.current.querySelectorAll<HTMLElement>("a[href], button, video[controls], audio[controls]");
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      back?.focus?.();
    };
  }, [close]);
  return (
    <div role="dialog" aria-modal="true" aria-label={`Output: ${title}`} className="fixed inset-0 z-[80] flex items-center justify-center bg-obsidian/85 p-4 backdrop-blur-sm" onClick={close}>
      <div ref={box} className="card max-h-[90dvh] w-full max-w-[720px] overflow-y-auto p-5" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-center justify-between gap-4">
          <span className="text-[15px] text-marble">{title}</span>
          <button type="button" onClick={close} className="font-mono text-[12px] uppercase tracking-[0.12em] text-marble-3 hover:text-marble" autoFocus>
            Close
          </button>
        </div>
        <JobResult job={job} />
        <div className="mt-4">
          <ShareToGallery job={job} />
        </div>
        <p className="mt-4 font-mono text-[11.5px] break-all text-marble-3">Job {job.id}</p>
        <Link
          to={job.model === "character-train" ? "/app/characters" : `/app?${new URLSearchParams({ model: job.model })}`}
          className="mt-3 inline-block text-[14px] text-marble-2 underline decoration-seam-2 underline-offset-4 hover:text-marble"
        >
          {job.model === "character-train" ? "Your characters" : "Forge another"}
        </Link>
      </div>
    </div>
  );
}

function List() {
  const token = useSession();
  const jobs = useQuery({ queryKey: ["jobs", token], queryFn: () => api.jobs(60), refetchInterval: 15_000 });
  const models = useModels();
  const [openId, setOpenId] = useState<string | null>(null);
  const open = jobs.data?.find((j) => j.id === openId) ?? null; // follows the list as it refreshes
  const close = useCallback(() => setOpenId(null), []);
  const title = (id: string) => models.data?.find((m) => m.id === id)?.title ?? id;

  return (
    <div className="wrap-wide flex flex-col gap-8 py-10 lg:py-12">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-2">
          
          <h1 className="display text-[40px] text-marble">Your outputs</h1>
        </div>
        <span className="text-[13.5px] text-marble-3">Files are kept for 30 days. Download what you want to keep.</span>
      </div>
      {jobs.isError && !jobs.data && (
        <p role="alert" className="text-[14px] text-cinnabar">
          Could not load your outputs: {(jobs.error as Error).message}
        </p>
      )}
      {jobs.data?.length === 0 && (
        <div className="card flex flex-col items-center gap-4 px-6 py-16 text-center">
          <span className="font-display text-[28px] italic text-marble-2">Nothing struck yet.</span>
          <Button to="/app" arrow>
            Forge your first output
          </Button>
        </div>
      )}
      <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
        {(jobs.data ?? []).map((j) => (
          <li key={j.id}>
            <button type="button" onClick={() => setOpenId(j.id)} className="group flex w-full flex-col overflow-hidden rounded-[4px] border border-seam bg-slate text-left transition-colors hover:border-seam-2">
              <Thumb job={j} />
              <span className="flex flex-col gap-1.5 p-3">
                <span className="flex items-center justify-between gap-2">
                  <span className="truncate text-[13.5px] text-marble">{title(j.model)}</span>
                  <Chip tone={tone(j.status)} className="h-6 px-1.5 text-[10px]">
                    {j.status}
                  </Chip>
                </span>
                <span className="font-mono text-[11px] text-marble-3">
                  {usd(Number(j.costMicro) / 1e6, 3)} · {new Date(j.createdAt).toLocaleString("en-US")}
                </span>
              </span>
            </button>
          </li>
        ))}
        {jobs.isLoading && Array.from({ length: 5 }, (_, i) => <li key={i} className="aspect-[4/5] animate-pulse rounded-[4px] bg-slate" />)}
      </ul>
      {open && <Viewer job={open} title={title(open.model)} close={close} />}
    </div>
  );
}

export default function Outputs() {
  return (
    <AppShell>
      <List />
    </AppShell>
  );
}
