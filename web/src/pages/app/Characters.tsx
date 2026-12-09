import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ImagePlus, Loader2, Trash2, X } from "lucide-react";
import { api, ApiError, safeUrl, type Character } from "../../lib/api";
import { useSession } from "../../lib/session";
import { AppShell } from "../../components/AppShell";
import { Button, Chip, Label } from "../../components/ui";

const MIN = 5;
const MAX = 30;
const BATCH = 10;
const MAX_SIDE = 1536;

const field = "w-full rounded-[4px] border border-seam bg-basalt px-3.5 py-2.5 text-[15px] text-marble placeholder:text-marble-3 transition-colors focus:border-marble-3 focus:outline-none";

/** A picture made ready to send: upright, at most 1536 px on its longest side, as JPEG. */
async function shrink(file: File): Promise<Blob> {
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new Error(`${file.name} could not be read; use JPEG, PNG or WebP`);
  }
  if (Math.min(bmp.width, bmp.height) < 256) throw new Error(`${file.name} is smaller than 256 px`);
  const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  return new Promise((ok, fail) => canvas.toBlob((b) => (b ? ok(b) : fail(new Error(`${file.name} could not be converted`))), "image/jpeg", 0.9));
}

const STATUS: Record<Character["status"], { label: string; tone: "live" | "soon" | undefined }> = {
  draft: { label: "Draft", tone: undefined },
  training: { label: "Training", tone: "soon" },
  ready: { label: "Ready", tone: "live" },
  failed: { label: "Failed", tone: undefined },
};

function NewCharacter({ onMade }: { onMade: (c: Character) => void }) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"subject" | "style">("subject");
  const [what, setWhat] = useState("");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const make = async () => {
    setBusy(true);
    setErr("");
    try {
      onMade(await api.createCharacter(name.trim(), kind, what.trim()));
      setName("");
      setWhat("");
      setConsent(false);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="card flex flex-col gap-5 p-6 sm:p-7"
      onSubmit={(e) => {
        e.preventDefault();
        void make();
      }}
    >
      <Label>New character</Label>
      <div className="grid gap-5 sm:grid-cols-[1fr_auto]">
        <div className="flex flex-col gap-2">
          <label htmlFor="c-name" className="label text-marble-2">
            Name
          </label>
          <input id="c-name" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} placeholder="Copper the robot" className={field} />
        </div>
        <div className="flex flex-col gap-2">
          <span className="label text-marble-2" id="c-kind">
            Kind
          </span>
          <div className="flex gap-2" role="radiogroup" aria-labelledby="c-kind">
            {(["subject", "style"] as const).map((k) => (
              <button
                key={k}
                type="button"
                role="radio"
                aria-checked={kind === k}
                onClick={() => setKind(k)}
                className={`h-[46px] rounded-[4px] border px-4 text-[14px] transition-colors ${kind === k ? "border-aqua/70 bg-aqua/10 text-marble" : "border-seam text-marble-2 hover:border-seam-2"}`}
              >
                {k === "subject" ? "A subject" : "A style"}
              </button>
            ))}
          </div>
        </div>
      </div>
      <p className="text-[13.5px] leading-relaxed text-marble-3">
        {kind === "subject"
          ? "One person, pet, product or character of your own, so you can put it in any scene."
          : "A look: a drawing style, a colour grade, a way of lighting. Use it on any subject."}
      </p>
      {kind === "subject" && (
        <div className="flex flex-col gap-2">
          <label htmlFor="c-what" className="label text-marble-2">
            What is it?
          </label>
          <input
            id="c-what"
            value={what}
            maxLength={30}
            onChange={(e) => setWhat(e.target.value)}
            placeholder="woman, dog, copper robot"
            aria-describedby="c-what-note"
            className={field}
          />
          <p id="c-what-note" className="text-[13px] leading-relaxed text-marble-3">
            A word or three, letters only. It goes after the character&apos;s own word in every prompt, so a busy scene still draws it.
          </p>
        </div>
      )}
      <label className="flex cursor-pointer items-start gap-3 text-[14px] leading-relaxed text-marble-2">
        <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-1 size-4 shrink-0 accent-[var(--color-aqua)]" />
        <span>
          I may use the pictures I will add. If they show a real person, it is me or I have their permission. I will not use it to deceive, harass or sexualise anyone (see the{" "}
          <Link to="/terms" className="text-aqua hover:underline">
            terms
          </Link>
          ).
        </span>
      </label>
      <div className="flex flex-wrap items-center gap-4">
        <Button type="submit" disabled={busy || !name.trim() || !consent || (kind === "subject" && what.trim().length < 3)}>
          {busy ? "Creating…" : "Create"}
        </Button>
        {err && (
          <p role="alert" className="text-[14px] text-cinnabar">
            {err}
          </p>
        )}
      </div>
    </form>
  );
}

function Pictures({ c, refresh }: { c: Character; refresh: (c: Character) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const room = MAX - c.imageCount;

  const add = async (files: File[]) => {
    setErr("");
    const take = files.slice(0, room);
    if (files.length > room) setErr(`Only ${room} more fit; the rest were left out.`);
    try {
      const blobs: Blob[] = [];
      for (let i = 0; i < take.length; i++) {
        setBusy(`Preparing ${i + 1} of ${take.length}…`);
        blobs.push(await shrink(take[i]!));
      }
      let last = c;
      for (let i = 0; i < blobs.length; i += BATCH) {
        setBusy(`Uploading ${Math.min(i + BATCH, blobs.length)} of ${blobs.length}…`);
        last = await api.addCharacterImages(c.id, blobs.slice(i, i + BATCH));
        refresh(last);
      }
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy("");
      if (input.current) input.current.value = "";
    }
  };
  const remove = async (name: string) => {
    setErr("");
    try {
      refresh(await api.removeCharacterImage(c.id, name));
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-[14px] text-marble-2">
          <span className="font-mono text-marble">{c.imageCount}</span> of {MAX} pictures{c.imageCount < MIN ? `, at least ${MIN} to train` : ""}
        </span>
        <input
          ref={input}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
          multiple
          className="sr-only"
          id={`add-${c.id}`}
          onChange={(e) => void add(Array.from(e.target.files ?? []))}
          disabled={Boolean(busy) || room <= 0}
        />
        <label
          htmlFor={`add-${c.id}`}
          className={`inline-flex h-10 cursor-pointer items-center gap-2 rounded-[4px] border border-seam px-4 text-[14px] text-marble transition-colors hover:border-seam-2 focus-within:outline ${busy || room <= 0 ? "pointer-events-none opacity-50" : ""}`}
        >
          <ImagePlus className="size-4" strokeWidth={1.75} aria-hidden /> Add pictures
        </label>
      </div>
      {busy && (
        <p role="status" className="flex items-center gap-2 text-[13.5px] text-marble-2">
          <Loader2 className="size-4 animate-spin text-aqua" strokeWidth={1.5} aria-hidden /> {busy}
        </p>
      )}
      {err && (
        <p role="alert" className="text-[13.5px] text-cinnabar">
          {err}
        </p>
      )}
      {c.images.length > 0 && (
        <ul className="grid grid-cols-3 gap-2 sm:grid-cols-5 lg:grid-cols-6">
          {c.images.map((im) => (
            <li key={im.name} className="group relative overflow-hidden rounded-[4px] border border-seam bg-basalt">
              <img src={safeUrl(im.url)} alt={`Training picture ${im.name}`} loading="lazy" className="aspect-square w-full object-cover" />
              <button
                type="button"
                onClick={() => void remove(im.name)}
                aria-label={`Remove picture ${im.name}`}
                className="absolute right-1 top-1 flex size-7 items-center justify-center rounded-full bg-obsidian/80 text-marble opacity-100 transition-opacity hover:text-cinnabar sm:opacity-0 sm:group-hover:opacity-100 sm:focus:opacity-100"
              >
                <X className="size-4" strokeWidth={2} aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      <ul className="flex flex-col gap-1.5 text-[13px] leading-snug text-marble-3">
        {c.kind === "subject" ? (
          <>
            <li>10 to 20 clear pictures of the same subject work best: different angles, light and backgrounds.</li>
            <li>One subject per picture, filling a good part of it. No other people, no text, no heavy filters.</li>
          </>
        ) : (
          <>
            <li>10 to 30 pictures that share the look, on different subjects, so the style is what they have in common.</li>
            <li>Use pictures you made or may use. No watermarks or text.</li>
          </>
        )}
      </ul>
    </div>
  );
}

function CharacterCard({ c, price, refresh, gone }: { c: Character; price: string; refresh: (c: Character) => void; gone: (id: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const st = STATUS[c.status];
  const train = async () => {
    if (!window.confirm(`Train "${c.name}" for $${price}? It takes 30 to 45 minutes. If it fails, the price comes back.`)) return;
    setBusy(true);
    setErr("");
    try {
      refresh(await api.trainCharacter(c.id));
    } catch (e) {
      const ae = e as ApiError;
      setErr(ae.status === 402 ? "Not enough credit. Top up under Account first." : ae.message);
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!window.confirm(`Delete "${c.name}"? Its pictures and its trained model are deleted from our servers.`)) return;
    setBusy(true);
    try {
      await api.deleteCharacter(c.id);
      gone(c.id);
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };
  const preview = safeUrl(c.previewUrl);
  return (
    <li className="card flex flex-col gap-5 p-6 sm:p-7">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <Chip tone={st.tone}>{st.label}</Chip>
            <Chip>{c.kind === "subject" ? "Subject" : "Style"}</Chip>
          </div>
          <h2 className="font-display text-[26px] leading-tight text-marble">{c.name}</h2>
          {c.status === "ready" && (
            <span className="text-[13.5px] text-marble-3">
              Its words: <span className="font-mono text-marble-2">{c.classWord ? `${c.trigger} ${c.classWord}` : c.trigger}</span>
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => void remove()}
          disabled={busy || c.status === "training"}
          title={c.status === "training" ? "It can be deleted once training ends" : undefined}
          className="inline-flex items-center gap-1.5 font-mono text-[11.5px] uppercase tracking-[0.12em] text-marble-3 transition-colors hover:text-cinnabar disabled:opacity-50">
          <Trash2 className="size-3.5" strokeWidth={1.75} aria-hidden /> Delete
        </button>
      </div>

      {c.status === "ready" ? (
        <div className="grid gap-5 sm:grid-cols-[220px_1fr] sm:items-start">
          {preview ? <img src={preview} alt={`Sample of ${c.name}`} className="aspect-square w-full rounded-[4px] border border-seam bg-basalt object-cover" /> : <div className="aspect-square w-full rounded-[4px] border border-seam bg-basalt" />}
          <div className="flex flex-col gap-3 text-[14px] leading-relaxed text-marble-2">
            <p>
              Trained on {c.imageCount} pictures{c.trainedAt ? ` on ${new Date(c.trainedAt).toLocaleDateString("en-US")}` : ""}. The pictures themselves were deleted after training. Only you can use it.
            </p>
            <p>
              Pick it in the Forge with Z-Image Turbo, or send <span className="font-mono text-[13px] text-marble">"character": "{c.id}"</span> in the input from the API.
            </p>
            <Button to={`/app?${new URLSearchParams({ model: "z-image-turbo", character: c.id })}`} arrow className="self-start">
              Use in the Forge
            </Button>
          </div>
        </div>
      ) : c.status === "training" ? (
        <div className="flex items-center gap-3 rounded-[4px] border border-seam bg-basalt px-5 py-4 text-[14px] text-marble-2" role="status">
          <Loader2 className="size-5 animate-spin text-aqua" strokeWidth={1.5} aria-hidden />
          Training on {c.imageCount} pictures. It usually takes 30 to 45 minutes; you can close this page.
        </div>
      ) : (
        <>
          {c.status === "failed" && c.error && (
            <p role="alert" className="rounded-[4px] border border-cinnabar/40 bg-cinnabar/5 px-5 py-4 text-[14px] text-marble-2">
              {c.error}
            </p>
          )}
          <Pictures c={c} refresh={refresh} />
          <div className="flex flex-wrap items-center gap-4 border-t border-seam pt-5">
            <Button onClick={() => void train()} disabled={busy || c.imageCount < MIN}>
              {busy ? "Starting…" : `${c.status === "failed" ? "Train again" : "Train"} · $${price}`}
            </Button>
            <span className="text-[13px] text-marble-3">Charged when it starts, refunded if it fails.</span>
          </div>
          {err && (
            <p role="alert" className="text-[14px] text-cinnabar">
              {err}
            </p>
          )}
        </>
      )}
    </li>
  );
}

function CharacterList() {
  const token = useSession();
  const qc = useQueryClient();
  const key = ["characters", token];
  const q = useQuery({
    queryKey: key,
    queryFn: api.characters,
    enabled: Boolean(token),
    refetchInterval: (s) => (s.state.data?.characters.some((c) => c.status === "training") ? 20_000 : false),
  });
  const set = (fn: (cs: Character[]) => Character[]) =>
    qc.setQueryData(key, (d: Awaited<ReturnType<typeof api.characters>> | undefined) => (d ? { ...d, characters: fn(d.characters) } : d));
  const refresh = (c: Character) => set((cs) => (cs.some((x) => x.id === c.id) ? cs.map((x) => (x.id === c.id ? c : x)) : [c, ...cs]));
  const gone = (id: string) => set((cs) => cs.filter((x) => x.id !== id));
  const price = q.data?.trainPriceUsd ?? "…";
  const list = q.data?.characters ?? [];

  return (
    <div className="wrap flex flex-col gap-8 py-10 lg:py-12">
      <div className="flex flex-col gap-3">
        <h1 className="display text-[40px] text-marble">Characters</h1>
        <p className="max-w-[64ch] text-[15px] leading-relaxed text-marble-2">
          Teach the forge one subject or one style from a few of your pictures, then put it in any image you make with Z-Image Turbo. Training costs ${price}, takes 30 to 45 minutes, and each image with a character costs $0.015.
        </p>
      </div>
      <NewCharacter onMade={refresh} />
      {q.isError && (
        <p role="alert" className="text-[14px] text-cinnabar">
          Could not load your characters: {(q.error as Error).message}
        </p>
      )}
      {q.isLoading && <div className="card h-48 animate-pulse" />}
      {list.length > 0 && (
        <ul className="flex flex-col gap-6">
          {list.map((c) => (
            <CharacterCard key={c.id} c={c} price={price} refresh={refresh} gone={gone} />
          ))}
        </ul>
      )}
    </div>
  );
}

export default function Characters() {
  return (
    <AppShell>
      <CharacterList />
    </AppShell>
  );
}
