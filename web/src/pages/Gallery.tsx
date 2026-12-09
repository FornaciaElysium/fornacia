import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { Flag, Heart, Trophy } from "lucide-react";
import { api, safeUrl, type ContestWinner, type GalleryEntry, type LikeState } from "../lib/api";
import { BRAND } from "../lib/brand";
import { useModels } from "../lib/data";
import { useSession } from "../lib/session";
import { Button, Chip, Label, short } from "../components/ui";

type Tab = "top" | "new" | "winners" | "review";

const PLACE = ["1st", "2nd", "3rd", "4th", "5th"];
const weekLabel = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

function useCountdown(endIso: string | undefined) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  if (!endIso) return "";
  const ms = Math.max(0, Date.parse(endIso) - now);
  const d = Math.floor(ms / 86_400_000);
  const h = Math.floor((ms % 86_400_000) / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${m}m`;
}

function Media({ entry, big }: { entry: Pick<GalleryEntry, "url" | "kind" | "prompt">; big?: boolean }) {
  const url = safeUrl(entry.url);
  const [broken, setBroken] = useState(false);
  const cls = big ? "max-h-[70dvh] w-full rounded-[4px] bg-basalt object-contain" : "aspect-square w-full bg-basalt object-cover";
  if (!url || broken) return <div className={`${big ? "aspect-video" : "aspect-square"} flex w-full items-center justify-center bg-basalt font-mono text-[11px] uppercase tracking-[0.12em] text-marble-3`}>Removed</div>;
  return entry.kind === "video" ? (
    <video src={url} muted loop playsInline autoPlay={big} controls={big} preload="metadata" className={cls} onError={() => setBroken(true)}
      onMouseEnter={(e) => !big && void e.currentTarget.play().catch(() => {})} onMouseLeave={(e) => !big && e.currentTarget.pause()} />
  ) : (
    <img src={url} alt={entry.prompt ? `Image: ${entry.prompt.slice(0, 120)}` : "Image from the gallery"} loading="lazy" className={cls} onError={() => setBroken(true)} />
  );
}

/**
 * The viewer's own likes, kept above the grid and the dialog so both show the same count after a
 * click (the grid's pages are not refetched for every like).
 */
type Likes = { of: (e: GalleryEntry) => LikeState; set: (id: string, s: LikeState) => void };

function LikeButton({ entry, signedIn, likes }: { entry: GalleryEntry; signedIn: boolean; likes: Likes }) {
  const qc = useQueryClient();
  const state = likes.of(entry);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  if (!signedIn || entry.mine) {
    return (
      <span className="flex items-center gap-1.5 font-mono text-[12px] text-marble-3" title={`${state.votes} holder votes`}>
        <Heart className="size-3.5" strokeWidth={1.75} aria-hidden /> {state.likes}
      </span>
    );
  }
  const toggle = async () => {
    setErr("");
    setBusy(true);
    try {
      likes.set(entry.id, await api.like(entry.id, !state.liked));
      void qc.invalidateQueries({ queryKey: ["contest"] });
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="flex min-w-0 items-center gap-2">
      {err && (
        <span role="alert" title={err} className="min-w-0 truncate font-mono text-[11px] text-cinnabar">
          {err}
        </span>
      )}
      <button
        type="button"
        onClick={() => void toggle()}
        disabled={busy}
        aria-pressed={state.liked}
        aria-label={state.liked ? `Unlike (${state.likes} likes)` : `Like (${state.likes} likes)`}
        title={`${state.votes} holder votes`}
        className={`flex items-center gap-1.5 rounded-[4px] px-1.5 py-1 font-mono text-[12px] transition-colors disabled:opacity-50 ${state.liked ? "text-cinnabar" : "text-marble-2 hover:text-marble"}`}
      >
        <Heart className="size-3.5" strokeWidth={1.75} fill={state.liked ? "currentColor" : "none"} aria-hidden /> {state.likes}
      </button>
    </span>
  );
}

/** `past`: a winner of a closed week, shown as it stood at the close (no liking or reporting). */
function Viewer({ entry, title, close, signedIn, past, likes }: { entry: GalleryEntry; title: string; close: () => void; signedIn: boolean; past?: string; likes: Likes }) {
  const box = useRef<HTMLDivElement>(null);
  const [reported, setReported] = useState("");
  const votes = past ? entry.votes : likes.of(entry).votes;
  useEffect(() => {
    // the page behind the dialog must not scroll under it
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = overflow;
    };
  }, []);
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
      if (e.key !== "Tab" || !box.current) return;
      const items = box.current.querySelectorAll<HTMLElement>("a[href], button:not([disabled]), video[controls]");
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
  const doReport = async () => {
    const reason = window.prompt("Why should this be removed? (optional)");
    if (reason === null) return;
    try {
      const r = await api.report(entry.id, reason.slice(0, 500));
      setReported(r.hidden ? "Thanks. It is hidden until a moderator reviews it." : "Thanks. A moderator will look at it.");
    } catch (e) {
      setReported((e as Error).message);
    }
  };
  return (
    <div role="dialog" aria-modal="true" aria-label={`Gallery entry by ${short(entry.author)}`} className="fixed inset-0 z-[80] flex items-center justify-center bg-obsidian/85 p-4 backdrop-blur-sm" onClick={close}>
      <div ref={box} className="card max-h-[92dvh] w-full max-w-[860px] overflow-y-auto p-5" onClick={(e) => e.stopPropagation()}>
        <div className="mb-4 flex items-center justify-between gap-4">
          <span className="text-[15px] text-marble">{title}</span>
          <button type="button" onClick={close} className="font-mono text-[12px] uppercase tracking-[0.12em] text-marble-3 hover:text-marble" autoFocus>
            Close
          </button>
        </div>
        <Media entry={entry} big />
        {entry.prompt && <p className="mt-4 whitespace-pre-wrap break-words text-[14.5px] leading-relaxed text-marble-2">{entry.prompt}</p>}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-seam pt-4">
          <span className="font-mono text-[12px] text-marble-3">
            by {short(entry.author)} · {votes} holder {votes === 1 ? "vote" : "votes"} · {past ?? new Date(entry.createdAt).toLocaleDateString("en-US")}
          </span>
          <span className="flex items-center gap-3">
            {!past && <LikeButton entry={entry} signedIn={signedIn} likes={likes} />}
            {!past && signedIn && !entry.mine && (
              <button type="button" onClick={() => void doReport()} disabled={Boolean(reported)} className="flex items-center gap-1.5 font-mono text-[11.5px] uppercase tracking-[0.12em] text-marble-3 transition-colors hover:text-cinnabar disabled:opacity-60">
                <Flag className="size-3.5" strokeWidth={1.75} aria-hidden /> Report
              </button>
            )}
          </span>
        </div>
        {reported && <p role="status" className="mt-3 text-[13px] text-marble-2">{reported}</p>}
        <Link to={`/app?${new URLSearchParams({ model: entry.model })}`} className="mt-4 inline-block text-[14px] text-marble-2 underline decoration-seam-2 underline-offset-4 hover:text-marble">
          Forge your own with this model
        </Link>
      </div>
    </div>
  );
}

function Card({ entry, rank, title, open, signedIn, likes }: { entry: GalleryEntry; rank?: number; title: string; open: () => void; signedIn: boolean; likes: Likes }) {
  return (
    <li className="flex flex-col overflow-hidden rounded-[4px] border border-seam bg-slate">
      <button type="button" onClick={open} className="relative block text-left" aria-label={`Open entry by ${short(entry.author)}${entry.prompt ? `: ${entry.prompt.slice(0, 80)}` : ""}`}>
        <Media entry={entry} />
        {rank != null && rank <= 3 && (
          <span className="absolute left-2 top-2 flex items-center gap-1 rounded-[3px] bg-obsidian/80 px-1.5 py-0.5 font-mono text-[11px] text-aqua">
            <Trophy className="size-3" strokeWidth={1.75} aria-hidden /> {PLACE[rank - 1]}
          </span>
        )}
      </button>
      <div className="flex flex-1 flex-col gap-2 p-3">
        {entry.prompt && <p className="line-clamp-2 text-[13px] leading-snug text-marble-2">{entry.prompt}</p>}
        <div className="mt-auto flex items-center justify-between gap-2">
          <span className="min-w-0 truncate font-mono text-[11px] text-marble-3">
            {short(entry.author)} · {title}
          </span>
          <LikeButton entry={entry} signedIn={signedIn} likes={likes} />
        </div>
      </div>
    </li>
  );
}

function Grid({
  tab,
  signedIn,
  token,
  onOpen,
  titleOf,
  likes,
}: {
  tab: "top" | "new";
  signedIn: boolean;
  token: string | null;
  onOpen: (e: GalleryEntry) => void;
  titleOf: (id: string) => string;
  likes: Likes;
}) {
  const q = useInfiniteQuery({
    queryKey: ["gallery", tab, token],
    queryFn: ({ pageParam }) => api.gallery(tab, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next,
    staleTime: 30_000,
  });
  const entries = q.data?.pages.flatMap((p) => p.entries) ?? [];
  return (
    <div className="flex flex-col gap-6">
      {q.isError && <p role="alert" className="text-[14px] text-cinnabar">Could not load the gallery: {(q.error as Error).message}</p>}
      {q.isSuccess && entries.length === 0 && (
        <div className="card flex flex-col items-center gap-4 px-6 py-16 text-center">
          <span className="font-display text-[28px] italic text-marble-2">{tab === "top" ? "No entries this week yet." : "Nothing published yet."}</span>
          <p className="max-w-[46ch] text-[14px] text-marble-3">Forge an image or a clip, then share it from your output. The first entries of the week have the whole week to collect votes.</p>
          <Button to="/app" arrow>
            Open the Forge
          </Button>
        </div>
      )}
      <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
        {entries.map((e, i) => (
          <Card key={e.id} entry={e} rank={tab === "top" && e.votes > 0 ? i + 1 : undefined} title={titleOf(e.model)} open={() => onOpen(e)} signedIn={signedIn} likes={likes} />
        ))}
        {q.isLoading && Array.from({ length: 8 }, (_, i) => <li key={i} className="aspect-[4/5] animate-pulse rounded-[4px] bg-slate" />)}
      </ul>
      {q.hasNextPage && (
        <Button kind="secondary" className="self-center" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
          {q.isFetchingNextPage ? "Loading…" : "Show more"}
        </Button>
      )}
    </div>
  );
}

function Winners({ onOpen, titleOf }: { onOpen: (w: ContestWinner, weekStart: string) => void; titleOf: (id: string) => string }) {
  const c = useQuery({ queryKey: ["contest"], queryFn: api.contest, staleTime: 60_000 });
  const results = c.data?.results ?? [];
  if (c.isSuccess && results.length === 0) {
    return (
      <div className="card px-6 py-16 text-center">
        <span className="font-display text-[26px] italic text-marble-2">The first week has not closed yet.</span>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-8">
      {results.map((r) => (
        <section key={r.week} className="flex flex-col gap-3">
          <Label>Week of {weekLabel(r.startsAt)}</Label>
          {r.winners.length === 0 ? (
            <p className="text-[14px] text-marble-3">No entry reached the minimum of {c.data?.minVotes} holder votes.</p>
          ) : (
            <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3">
              {r.winners.map((w) => (
                <li key={w.id} className="flex flex-col overflow-hidden rounded-[4px] border border-seam bg-slate">
                  <button type="button" onClick={() => onOpen(w, r.startsAt)} className="relative block text-left" aria-label={`Open the ${PLACE[w.rank - 1]} place entry`}>
                    <Media entry={{ url: w.url, kind: w.kind === "video" ? "video" : "image", prompt: null }} />
                    <span className="absolute left-2 top-2 flex items-center gap-1 rounded-[3px] bg-obsidian/80 px-1.5 py-0.5 font-mono text-[11px] text-aqua">
                      <Trophy className="size-3" strokeWidth={1.75} aria-hidden /> {PLACE[w.rank - 1]}
                    </span>
                  </button>
                  <div className="flex flex-col gap-1 p-3 font-mono text-[11.5px] text-marble-3">
                    <span>
                      {short(w.author)} · {titleOf(w.model)}
                    </span>
                    <span className="text-marble-2">
                      {w.votes} votes · ${w.prizeUsd} credit
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
    </div>
  );
}

function Review({ titleOf }: { titleOf: (id: string) => string }) {
  const token = useSession();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["gallery-review", token], queryFn: api.reviewQueue, enabled: Boolean(token) });
  const [busy, setBusy] = useState("");
  const decide = async (id: string, hidden: boolean) => {
    setBusy(id);
    try {
      await api.moderate(id, hidden);
      await qc.invalidateQueries({ queryKey: ["gallery-review"] });
      void qc.invalidateQueries({ queryKey: ["gallery"] });
    } finally {
      setBusy("");
    }
  };
  if (q.isSuccess && q.data.length === 0) return <p className="text-[14px] text-marble-3">Nothing to review.</p>;
  return (
    <ul className="flex flex-col gap-4">
      {(q.data ?? []).map((e) => (
        <li key={e.id} className="card grid gap-4 p-4 sm:grid-cols-[160px_1fr]">
          <Media entry={e} />
          <div className="flex flex-col gap-2 text-[13.5px] text-marble-2">
            <span className="font-mono text-[12px] text-marble-3">
              {short(e.author)} · {titleOf(e.model)} · {e.reports} {e.reports === 1 ? "report" : "reports"} · {e.hidden ? "hidden" : "visible"}
            </span>
            {e.prompt && <p className="break-words">{e.prompt}</p>}
            {(e.reasons ?? []).map((r, i) => (
              <p key={i} className="text-marble-3">“{r}”</p>
            ))}
            <div className="mt-1 flex gap-3">
              <Button kind="secondary" disabled={busy === e.id} onClick={() => void decide(e.id, true)}>
                Keep hidden
              </Button>
              <Button kind="secondary" disabled={busy === e.id} onClick={() => void decide(e.id, false)}>
                Show
              </Button>
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}

export default function Gallery() {
  const token = useSession();
  const signedIn = Boolean(token);
  const me = useQuery({ queryKey: ["me", token], queryFn: api.me, enabled: signedIn, retry: false });
  const contest = useQuery({ queryKey: ["contest"], queryFn: api.contest, staleTime: 60_000, refetchInterval: 120_000 });
  const models = useModels();
  const titleOf = useCallback((id: string) => models.data?.find((m) => m.id === id)?.title ?? id, [models.data]);
  const [picked, setTab] = useState<Tab>("top");
  // the review tab exists only for moderators: anyone else (or a signed-out moderator) sees this week
  const tab: Tab = picked === "review" && !me.data?.admin ? "top" : picked;
  const [liked, setLiked] = useState<Record<string, LikeState>>({});
  useEffect(() => setLiked({}), [token]);
  const likes = useMemo<Likes>(
    () => ({
      of: (e) => liked[e.id] ?? { likes: e.likes, votes: e.votes, liked: Boolean(e.liked) },
      set: (id, s) => setLiked((m) => ({ ...m, [id]: s })),
    }),
    [liked],
  );
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [open, setOpen] = useState<GalleryEntry | null>(null);
  const [past, setPast] = useState<string | undefined>(undefined);
  const close = useCallback(() => setOpen(null), []);
  const openLive = useCallback((e: GalleryEntry) => {
    setPast(undefined);
    setOpen(e);
  }, []);
  const left = useCountdown(contest.data?.endsAt);
  const c = contest.data;
  const tabs: { id: Tab; label: string }[] = [
    { id: "top", label: "This week" },
    { id: "new", label: "Newest" },
    { id: "winners", label: "Winners" },
    ...(me.data?.admin ? [{ id: "review" as const, label: "Review" }] : []),
  ];

  return (
    <div className="wrap-wide flex flex-col gap-10 pb-20 pt-28 lg:pt-32">
      <div className="grid gap-8 lg:grid-cols-[1.2fr_1fr] lg:items-end">
        <div className="flex flex-col gap-4">
          <h1 className="display text-[44px] leading-[1.02] text-marble sm:text-[56px]">
            The <em>gallery</em>
          </h1>
          <p className="max-w-[58ch] text-[16px] leading-relaxed text-marble-2">
            Images and clips forged on {BRAND.name}, shared by the people who made them. Each week the entries with the most ${BRAND.ticker} holder votes win credit for more.
          </p>
        </div>
        <section className="card flex flex-col gap-4 p-5" aria-label="This week's contest">
          <div className="flex items-center justify-between gap-3">
            <Label>Weekly contest</Label>
            {c && <Chip tone="live">{left ? `ends in ${left}` : "closing"}</Chip>}
          </div>
          {c ? (
            <>
              {c.prizesUsd.length > 0 && (
                <div className="flex flex-wrap gap-x-5 gap-y-1">
                  {c.prizesUsd.map((p, i) => (
                    <span key={i} className="font-display text-[22px] text-marble">
                      <span className="mr-1.5 font-mono text-[11px] uppercase tracking-[0.12em] text-marble-3">{PLACE[i]}</span>${Number(p).toFixed(0)}
                    </span>
                  ))}
                  <span className="self-end font-mono text-[11px] text-marble-3">in forge credit</span>
                </div>
              )}
              <ul className="flex flex-col gap-1.5 text-[13px] leading-snug text-marble-2">
                <li>Share an image or video from your outputs. It competes in the week you share it (weeks run Monday to Monday, UTC).</li>
                <li>
                  Anyone signed in can like. A like counts as a vote if its wallet holds the Holder rank, checked again when the week closes against the lowest balance of its last 24 hours. Votes cast before the close are final.
                </li>
                <li>
                  At least {c.minVotes} votes to place, one prize per wallet. Winners are confirmed {c.settleDelayHours} hours after the week closes, once reports are reviewed.
                </li>
              </ul>
            </>
          ) : (
            <span className="text-[13px] text-marble-3">{contest.isError ? "Contest details are not available right now." : "Loading…"}</span>
          )}
        </section>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-seam">
        <div role="tablist" aria-label="Gallery views" className="flex gap-1">
          {tabs.map((t, i) => (
            <button
              key={t.id}
              ref={(el) => {
                tabRefs.current[i] = el;
              }}
              id={`gallery-tab-${t.id}`}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              aria-controls="gallery-panel"
              tabIndex={tab === t.id ? 0 : -1}
              onClick={() => setTab(t.id)}
              onKeyDown={(e) => {
                const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
                const to = e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : step ? (i + step + tabs.length) % tabs.length : -1;
                if (to < 0) return;
                e.preventDefault();
                setTab(tabs[to]!.id);
                tabRefs.current[to]?.focus();
              }}
              className={`-mb-px border-b-2 px-3 py-2.5 text-[14px] transition-colors ${tab === t.id ? "border-aqua text-marble" : "border-transparent text-marble-3 hover:text-marble"}`}
            >
              {t.label}
            </button>
          ))}
        </div>
        {!signedIn && (
          <span className="pb-2 text-[13px] text-marble-3">
            <Link to="/app" className="text-aqua hover:underline">
              Sign in
            </Link>{" "}
            to like and vote.
          </span>
        )}
      </div>

      <div role="tabpanel" id="gallery-panel" aria-labelledby={`gallery-tab-${tab}`}>
        {tab === "top" || tab === "new" ? (
          <Grid tab={tab} signedIn={signedIn} token={token} onOpen={openLive} titleOf={titleOf} likes={likes} />
        ) : tab === "winners" ? (
          <Winners
            titleOf={titleOf}
            onOpen={(w, weekStart) => {
              setPast(`${PLACE[w.rank - 1]} place, week of ${weekLabel(weekStart)} · $${w.prizeUsd} credit`);
              setOpen({ id: w.id, model: w.model, kind: w.kind === "video" ? "video" : "image", url: w.url, prompt: null, author: w.author, likes: 0, votes: w.votes, week: 0, createdAt: weekStart });
            }}
          />
        ) : (
          <Review titleOf={titleOf} />
        )}
      </div>

      {open && <Viewer entry={open} title={titleOf(open.model)} close={close} signedIn={signedIn} past={past} likes={likes} />}
    </div>
  );
}
