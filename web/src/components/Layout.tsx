import { Component, useEffect, useState, type ReactNode } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { Menu, X } from "lucide-react";
import { applyMeta, isAppPath } from "../lib/seo";
import { BRAND } from "../lib/brand";
import { API_URL, FORN } from "../lib/config";
import { useStats } from "../lib/data";
import { Mark } from "./Seal";
import { BlockTicker, Button, Dot } from "./ui";
import { Swarm } from "./Swarm";

const LINKS = [
  { to: "/models", label: "Models" },
  { to: "/gpus", label: "GPUs" },
  { to: "/gallery", label: "Gallery" },
  { to: "/developers", label: "Developers" },
  { to: "/docs", label: "Docs" },
  { to: "/token", label: `$${BRAND.ticker}` },
  { to: "/pricing", label: "Pricing" },
  { to: "/ledger", label: "Ledger" },
];

function Wordmark({ swarm }: { swarm?: boolean }) {
  return (
    <Link to="/" className="group flex items-center gap-2.5" aria-label={`${BRAND.name} home`} data-swarm={swarm ? "BUILDING [LOGO]" : undefined}>
      <Mark size={26} />
      <span className="inscription font-inscription text-[15px] font-semibold tracking-[0.26em] text-marble">{BRAND.name}</span>
    </Link>
  );
}

function LiveChip() {
  const s = useStats();
  const ok = s.isSuccess;
  return (
    <Link to="/ledger" data-swarm="BUILDING [SYS]" className="hidden items-center gap-2 font-mono text-[11px] uppercase tracking-[0.12em] text-marble-3 transition-colors hover:text-marble xl:flex">
      <Dot tone={ok ? "live" : s.isError ? "error" : "soon"} ping={ok} />
      {ok ? "Forge live" : s.isError ? "Forge offline" : "Checking"}
    </Link>
  );
}

function Nav() {
  const [open, setOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const loc = useLocation();
  useEffect(() => setOpen(false), [loc.pathname]);
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 8);
    on();
    window.addEventListener("scroll", on, { passive: true });
    return () => window.removeEventListener("scroll", on);
  }, []);
  useEffect(() => {
    document.body.style.overflow = open ? "hidden" : "";
  }, [open]);

  return (
    <header className={`fixed inset-x-0 top-0 z-50 transition-[background-color,border-color] duration-300 ${scrolled || open ? "border-b border-seam bg-obsidian/80 backdrop-blur-md" : "border-b border-transparent"}`}>
      <div className="wrap-wide flex h-16 items-center justify-between gap-6">
        <Wordmark swarm />
        <nav aria-label="Main" className="hidden items-center gap-1 lg:flex" data-swarm="ETCHING [NAV]">
          {LINKS.map((l) => (
            <NavLink
              key={l.to}
              to={l.to}
              className={({ isActive }) => `relative px-3 py-2 text-[14px] transition-colors ${isActive ? "text-marble" : "text-marble-2 hover:text-marble"}`}
            >
              {({ isActive }) => (
                <>
                  {l.label}
                  {isActive && <span className="absolute inset-x-3 -bottom-[13px] h-px bg-aqua" />}
                </>
              )}
            </NavLink>
          ))}
        </nav>
        <div className="flex items-center gap-4">
          <LiveChip />
          <span className="hidden sm:block" data-swarm="BUILDING [CONNECT]">
            <Button to="/app" className="h-9 px-4 text-[13.5px]">
              Open the Forge
            </Button>
          </span>
          <button
            type="button"
            className="-mr-2 inline-flex size-10 items-center justify-center text-marble lg:hidden"
            aria-label={open ? "Close menu" : "Open menu"}
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? <X className="size-5" strokeWidth={1.5} /> : <Menu className="size-5" strokeWidth={1.5} />}
          </button>
        </div>
      </div>
      {open && (
        <div data-swarm-skip className="h-[calc(100dvh-64px)] overflow-y-auto border-t border-seam bg-obsidian lg:hidden">
          <nav aria-label="Mobile" className="wrap flex flex-col py-6">
            {[{ to: "/", label: "Home" }, ...LINKS, { to: "/roadmap", label: "Roadmap" }].map((l, i) => (
              <NavLink key={l.to} to={l.to} end className="flex items-baseline gap-4 border-b border-seam py-4">
                <span className="font-mono text-[11px] text-bronze">{String(i + 1).padStart(2, "0")}</span>
                <span className="font-display text-[30px] leading-none text-marble">{l.label}</span>
              </NavLink>
            ))}
            <Button to="/app" className="mt-8 w-full">
              Open the Forge
            </Button>
          </nav>
        </div>
      )}
    </header>
  );
}

const COLS = [
  {
    title: "Forge",
    links: [
      { to: "/app", label: "Open the Forge" },
      { to: "/models", label: "Models" },
      { to: "/gpus", label: "GPU rental" },
      { to: "/gallery", label: "Gallery & contest" },
      { to: "/pricing", label: "Pricing" },
    ],
  },
  {
    title: "Build",
    links: [
      { to: "/developers", label: "Developers" },
      { to: "/docs", label: "Documentation" },
      { href: `${API_URL}/v1/openapi.json`, label: "OpenAPI spec" },
      { href: `${API_URL}/skill.md`, label: "Agent skill.md" },
      { to: "/developers#x402", label: "x402 payments" },
    ],
  },
  {
    title: "Treasury",
    links: [
      { to: "/token", label: `$${BRAND.ticker} token` },
      { to: "/ledger", label: "Public ledger" },
      { to: "/contracts", label: "Contract source" },
      { to: "/roadmap", label: "Roadmap" },
    ],
  },
];

const SOCIALS = [
  {
    href: BRAND.x,
    label: "X",
    handle: BRAND.x.replace(/^https?:\/\/(www\.)?(x|twitter)\.com\//, "@"),
    icon: <path d="M13.7 10.6 20.5 3h-1.6l-5.9 6.6L8.3 3H3l7.1 10.1L3 21h1.6l6.2-7 5 7H21l-7.3-10.4Zm-2.2 2.5-.7-1L5.2 4.2h2.5l4.6 6.4.7 1 6 8.3h-2.5l-4.9-6.8Z" />,
  },
  { href: BRAND.telegram, label: "Telegram", handle: "Telegram", icon: <path d="M21.4 4.1 2.9 11.3c-1.3.5-1.2 1.2-.2 1.5l4.7 1.5 1.8 5.6c.2.6.4.8.9.8.4 0 .6-.2.9-.4l2.3-2.2 4.7 3.5c.9.5 1.5.2 1.7-.8l3.1-14.6c.3-1.3-.5-1.9-1.4-1.6ZM9 14l9-5.7c.4-.3.8-.1.5.2l-7.6 6.9-.3 3.2L9 14Z" /> },
  { href: BRAND.github, label: "GitHub", handle: "GitHub", icon: <path d="M12 2a10 10 0 0 0-3.2 19.5c.5.1.7-.2.7-.5v-1.7c-2.8.6-3.4-1.3-3.4-1.3-.4-1.2-1.1-1.5-1.1-1.5-.9-.6.1-.6.1-.6 1 .1 1.5 1 1.5 1 .9 1.5 2.4 1.1 2.9.8.1-.7.4-1.1.6-1.3-2.2-.3-4.6-1.1-4.6-5 0-1.1.4-2 1-2.7-.1-.3-.4-1.3.1-2.6 0 0 .8-.3 2.7 1a9.4 9.4 0 0 1 5 0c1.9-1.3 2.7-1 2.7-1 .5 1.3.2 2.3.1 2.6.6.7 1 1.6 1 2.7 0 3.9-2.4 4.7-4.6 5 .4.3.7.9.7 1.9V21c0 .3.2.6.7.5A10 10 0 0 0 12 2Z" /> },
].filter((s) => s.href);

function Socials() {
  if (!SOCIALS.length) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {SOCIALS.map((s) => (
        <a
          key={s.label}
          href={s.href}
          target="_blank"
          rel="noreferrer"
          aria-label={`${BRAND.name} on ${s.label}`}
          className="group inline-flex h-9 items-center gap-2.5 rounded-[2px] border border-seam-2 px-3 font-mono text-[12px] tracking-[0.06em] text-marble-2 transition-colors hover:border-aqua/60 hover:text-marble"
        >
          <svg viewBox="0 0 24 24" className="size-4 fill-current text-marble-3 transition-colors group-hover:text-aqua" aria-hidden>
            {s.icon}
          </svg>
          {s.handle}
        </a>
      ))}
    </div>
  );
}

function Footer() {
  return (
    <footer className="relative overflow-hidden border-t border-seam bg-basalt">
      <div className="wrap-wide grid gap-14 pb-10 pt-20 lg:grid-cols-[1.3fr_2fr]">
        <div className="flex flex-col gap-6">
          <Wordmark />
          <p className="max-w-[38ch] text-[14.5px] leading-relaxed text-marble-3">
            The forge for onchain compute. Open AI models paid per output, whole GPUs by the minute, and ${BRAND.ticker} as the fuel. Settled on Elysium.
          </p>
          <div className="flex flex-wrap gap-2">
            <span className="inline-flex h-7 items-center gap-2 rounded-[2px] border border-seam px-2.5 font-mono text-[11px] uppercase tracking-[0.12em] text-marble-3">
              <Dot tone="live" /> Elysium · 99901
            </span>
            <span className="inline-flex h-7 items-center gap-2 rounded-[2px] border border-seam px-2.5 font-mono text-[11px] uppercase tracking-[0.12em] text-marble-3">
              <Dot tone="live" /> HyperEVM · 999
            </span>
            <a href={FORN.montra} target="_blank" rel="noreferrer" className="inline-flex h-7 items-center gap-2 rounded-[2px] border border-seam px-2.5 font-mono text-[11px] uppercase tracking-[0.12em] text-marble-3 transition-colors hover:text-marble">
              <Dot tone="live" /> ${BRAND.ticker} · live on Montra
            </a>
          </div>
          <Socials />
        </div>
        <div className="grid grid-cols-2 gap-10 sm:grid-cols-3">
          {COLS.map((c) => (
            <div key={c.title} className="flex flex-col gap-4">
              <span className="label">{c.title}</span>
              <ul className="flex flex-col gap-2.5">
                {c.links.map((l) => (
                  <li key={l.label}>
                    {"to" in l && l.to ? (
                      <Link to={l.to} className="text-[14.5px] text-marble-2 transition-colors hover:text-marble">
                        {l.label}
                      </Link>
                    ) : (
                      <a href={(l as { href: string }).href} target="_blank" rel="noreferrer" className="text-[14.5px] text-marble-2 transition-colors hover:text-marble">
                        {l.label}
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
      <div className="wrap-wide">
        <div aria-hidden className="select-none overflow-hidden whitespace-nowrap text-center font-inscription text-[15vw] font-semibold leading-[0.8] tracking-[0.12em] text-transparent [-webkit-text-stroke:1px_var(--color-seam-2)] lg:text-[13.4vw] 2xl:text-[180px]">
          {BRAND.name.toUpperCase()}
        </div>
      </div>
      <div className="wrap-wide flex flex-col gap-3 border-t border-seam py-6 text-[12.5px] leading-relaxed text-marble-3 sm:flex-row sm:items-center sm:justify-between">
        <span className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <span className="font-mono uppercase tracking-[0.12em]">© MMXXVI {BRAND.name}</span>
          <BlockTicker />
          <Link to="/terms" className="transition-colors hover:text-marble">Terms</Link>
          <Link to="/privacy" className="transition-colors hover:text-marble">Privacy</Link>
        </span>
        <span className="max-w-[80ch] sm:text-right">
          ${BRAND.ticker} is a utility token for compute on {BRAND.name}. It is not an investment contract and carries risk. Contracts are not yet audited.
        </span>
      </div>
    </footer>
  );
}

const RELOADED = "fx.reloaded";

/**
 * A page that throws while rendering, or whose code chunk is gone after a deploy, must not blank the
 * whole site. A missing chunk reloads the page once (the new build has it); anything else shows a
 * short notice and keeps the header and footer.
 */
class PageBoundary extends Component<{ path: string; children: ReactNode }, { failed: boolean; path: string }> {
  state = { failed: false, path: this.props.path };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  // a new route gets a fresh try (a key would remount the wallet providers on every /app tab)
  static getDerivedStateFromProps(props: { path: string }, state: { path: string }) {
    return props.path === state.path ? null : { failed: false, path: props.path };
  }
  componentDidCatch(error: unknown) {
    document.documentElement.classList.remove("swarm-boot"); // never leave the notice hidden
    const msg = String((error as Error)?.message ?? error);
    if (/dynamically imported module|module script failed|Loading chunk/i.test(msg)) {
      try {
        if (!sessionStorage.getItem(RELOADED)) {
          sessionStorage.setItem(RELOADED, "1");
          window.location.reload();
        }
      } catch {
        /* storage blocked: show the notice */
      }
    }
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="wrap flex min-h-[60dvh] flex-col items-start justify-center gap-5 py-24" role="alert">
        <h1 className="display text-[40px] text-marble">This page failed to load.</h1>
        <p className="text-[15.5px] text-marble-2">Reload to try again. If it keeps happening, the forge may be updating.</p>
        <Button onClick={() => window.location.reload()}>Reload</Button>
      </div>
    );
  }
}

export function Layout() {
  const loc = useLocation();
  useEffect(() => applyMeta(loc.pathname.replace(/\/+$/, "") || "/"), [loc.pathname]);
  useEffect(() => {
    if (loc.hash) {
      const el = document.getElementById(loc.hash.slice(1));
      if (el) {
        el.scrollIntoView();
        return;
      }
    }
    window.scrollTo(0, 0);
  }, [loc.pathname, loc.hash]);
  return (
    <div className="grain gridpaper flex min-h-dvh flex-col">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[70] focus:rounded-[2px] focus:bg-marble focus:px-3 focus:py-2 focus:text-obsidian">
        Skip to content
      </a>
      <Nav />
      <main id="main" className="flex-1">
        <PageBoundary path={loc.pathname}>
          <Outlet />
        </PageBoundary>
      </main>
      <Footer />
      {!isAppPath(loc.pathname) && <Swarm />}
    </div>
  );
}
