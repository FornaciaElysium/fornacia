import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type Job } from "../../lib/api";
import { useModels } from "../../lib/data";
import { useSession } from "../../lib/session";

/** Publish a finished image or video to the public gallery, or take it out again. */
export function ShareToGallery({ job }: { job: Job }) {
  const token = useSession();
  const qc = useQueryClient();
  const models = useModels();
  const kind = models.data?.find((m) => m.id === job.model)?.kind;
  const shareable = job.status === "done" && (kind === "image" || kind === "video") && job.files.length > 0;
  const mine = useQuery({ queryKey: ["gallery-mine", token], queryFn: api.galleryMine, enabled: Boolean(token) && shareable, staleTime: 30_000 });
  const [showPrompt, setShowPrompt] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  if (!shareable) return null;
  const entry = mine.data?.find((e) => e.id === job.id);

  const run = async (fn: () => Promise<unknown>) => {
    setErr("");
    setBusy(true);
    try {
      await fn();
      await qc.invalidateQueries({ queryKey: ["gallery-mine"] });
      void qc.invalidateQueries({ queryKey: ["gallery"] });
      void qc.invalidateQueries({ queryKey: ["contest"] });
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-2 rounded-[4px] border border-seam p-4">
      {entry ? (
        entry.hidden ? (
          <p className="text-[13.5px] text-marble-2">This entry is hidden while a moderator reviews reports about it.</p>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-[13.5px] text-marble-2">
              In the{" "}
              <Link to="/gallery" className="text-aqua hover:underline">
                gallery
              </Link>{" "}
              · {entry.likes} {entry.likes === 1 ? "like" : "likes"} · {entry.votes} {entry.votes === 1 ? "vote" : "votes"}
            </span>
            <button
              type="button"
              disabled={busy}
              onClick={() => window.confirm("Take this out of the gallery? Its likes and votes go with it.") && void run(() => api.unpublish(job.id))}
              className="font-mono text-[12px] uppercase tracking-[0.12em] text-marble-3 transition-colors hover:text-cinnabar disabled:opacity-50"
            >
              {busy ? "Removing…" : "Remove"}
            </button>
          </div>
        )
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex items-center gap-2 text-[13.5px] text-marble-2">
              <input type="checkbox" checked={showPrompt} onChange={(e) => setShowPrompt(e.target.checked)} className="size-4 accent-aqua" />
              Show my prompt
            </label>
            <button
              type="button"
              disabled={busy || mine.isLoading}
              onClick={() => void run(() => api.publish(job.id, showPrompt))}
              className="rounded-[4px] border border-aqua/60 px-3 py-1.5 text-[13.5px] text-aqua transition-colors hover:bg-aqua/10 disabled:opacity-50"
            >
              {busy ? "Sharing…" : "Share to gallery"}
            </button>
          </div>
          <p className="text-[12.5px] text-marble-3">Anyone can see it. $FORN holders can vote it into this week's contest.</p>
        </>
      )}
      {err && (
        <p role="alert" className="text-[13px] text-cinnabar">
          {err}
        </p>
      )}
    </div>
  );
}
