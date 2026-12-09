# Fornacia design system

Working name: Fornacia (from Fornax, the Roman goddess of the furnace). One idea runs through every
page: **the imperial forge and mint**. Compute is forged, every output is struck like a coin, every
job is sealed onchain. Roman in its materials, numerals and inscriptions; modern in its layout,
type and data. Dark only.

Studied before deciding (crawled 2026-12-09, desktop and mobile, every page): texel.run, coreamm.com,
elevon.live, kickbackpad.online, mnea.online, offrouter.org, sigilvault.fun, minervachain.org,
troy-protocol.xyz, ablion.ai, hephfleet.tech, montramarkets.xyz, elysium.kinetiq.xyz; motion from
linear, vercel, raycast, resend, railway, modal, fal, hyperliquid, runpod, together.

## Principles

1. **Proof next to every claim.** A claim sits beside live data, a price, a code sample or an onchain
   link. No testimonials, logos or numbers we cannot show.
2. **Roman by material, not clip-art.** Inscriptional capitals, Roman numerals, bronze, marble,
   seals and engraving. Never laurel clip-art, column icons, gold gradients or "ancient" filters on UI.
3. **Mono for facts.** Prices, addresses, ids, counts and labels are monospace; prose is sans; only
   headlines are serif.
4. **One hot color.** Ember is the only saturated accent and appears where the user should act or
   where something burns. Verdigris marks "live". Bronze only on tiers, seals and medallions.
5. **Honest states.** Anything not live yet says so ("Opens at launch") instead of showing zeros or
   fake numbers.

## Color

Named after materials. Text contrast is checked against `obsidian`.

| Token | Value | Role |
|---|---|---|
| obsidian | `#080706` | page background |
| basalt | `#0E0C0A` | alternate section bands, footer |
| slate | `#14110E` | cards, panels, inputs |
| slate-2 | `#1B1713` | raised/hover surfaces, table header |
| seam | `#2A241E` | hairline borders, dividers |
| seam-2 | `#3B332A` | strong borders, focus ring base |
| marble | `#F2ECE2` | primary text (17:1) |
| marble-2 | `#B8AFA2` | secondary text (9.4:1) |
| marble-3 | `#8A8174` | captions, meta, placeholders (5.3:1) |
| ember | `#E8743B` | primary action, key highlight, burn |
| ember-hot | `#FF8F4F` | ember hover |
| ember-deep | `#7A2E10` | ember glow base, selection |
| bronze | `#C49A63` | tiers, seals, medallions, Roman numerals |
| bronze-dim | `#7D6141` | bronze borders |
| verdigris | `#5FB3A3` | live / success / available |
| cinnabar | `#E05A4E` | errors, failed |
| ochre | `#D9B44A` | warnings, pending |

Text on ember uses `obsidian`. No other gradients except: ember glow (radial, low alpha) and the
bronze sheen on medallions.

## Typography

| Role | Family | Use |
|---|---|---|
| Display | Cormorant Garamond 500/600 (+ 500 italic) | h1/h2 and big numerals; at most one italic word per headline |
| Inscription | Cinzel 500/600, tracking 0.2em, uppercase | wordmark, chapter stamps, seal legends; never body |
| Sans | IBM Plex Sans 400/500/600 | body, UI, buttons |
| Mono | IBM Plex Mono 400/500 | labels (uppercase, tracking 0.14em), prices, ids, code |

Scale (desktop / mobile, line height):
display 84/52 (0.98) · h1 64/42 (1.02) · h2 48/34 (1.05) · h3 28/24 (1.15) · lead 20/18 (1.55) ·
body 16 (1.6) · small 14 (1.5) · label 11.5 mono uppercase (1.2).
Display tracking −0.01em. Body lines max 68ch.

## Spacing and layout

4px base: 4 8 12 16 20 24 32 40 48 64 80 96 128 160.
Content width 1200px (12 columns, 24px gutters), wide bands 1360px. Section padding 128px desktop,
88px mobile. Chapters are numbered I–VII with an inscription stamp and a hairline rule.

## Shape and depth

Radius: 2px buttons and chips (cut stone), 4px cards and inputs, full round only for status dots and
live pills. No drop shadows on cards: depth comes from surface steps, 1px seams and an inset
highlight (`inset 0 1px 0 rgb(255 255 255 / 0.04)`). One glow: ember, for the primary button and
the live furnace. Grain overlay (SVG noise, 3.5%) on the whole page.

## Components

- **Button primary**: ember fill, obsidian text, 2px radius, one chamfered corner (8px clip), 44px
  tall; hover ember-hot + glow; focus 2px marble ring offset 2px; disabled seam fill, marble-3 text.
- **Button secondary**: transparent, 1px seam-2 border, marble text; hover border marble-3 and an
  inner double ring. **Quiet**: text with underline offset 4px.
- **Chip / label**: mono 11.5px uppercase, 1px seam border, slate fill. Status chip with a dot:
  verdigris live, ochre soon, marble-3 planned.
- **Card**: slate, 1px seam, 4px radius, 24–32px padding; hover lifts border to seam-2.
- **Stat**: mono label on top, display numeral (Cormorant 600) below, mono caption.
- **Table**: hairline rows, mono numbers right-aligned, header in mono labels.
- **Code block**: basalt panel, seam border, mono 13.5px, header bar with filename and copy button.
- **Seal**: circular SVG with Cinzel legend on a path, bronze lines; used for receipts, the token
  medallion and tier badges.
- **Nav**: 64px, obsidian at 80% with blur over content, wordmark left, links center, live chain
  status + app button right; mobile: full-screen sheet.
- **Footer**: basalt, wordmark, link columns, contract chips, chain status, risk note.

## Imagery and icons

Original art generated on our own FLUX endpoint (marble busts, the forge, a marble hand holding a
chip), shown monochrome and rendered as an ordered-dither dot screen that resolves on load. Images
always sit in a framed panel with a mono caption ("Forged on Fornacia · FLUX.1 schnell · 5.6 s").
Icons: Lucide, 1.5px stroke, marble-2. Roman numerals for steps and chapters.

## Motion

Ease out `cubic-bezier(0.22, 1, 0.36, 1)`; standard `cubic-bezier(0.4, 0, 0.2, 1)`.
Durations: 120 (press), 180 (hover), 320 (UI), 700 (reveal), 1600 (hero resolve).
Reveal on scroll: 12px rise + fade, 60ms stagger, once. Numbers tick to value over 900ms.
Everything stops under `prefers-reduced-motion`.

### Signature motion (from the motion study, 22 sites)

- **Imago**: the hero bust is our own FLUX render drawn as an 8×8 Bayer dither on canvas. It resolves
  bottom-up in 1.5 s (heat rising) and then stays still; a mouse "heats" nearby dots to ember.
  Never gates the copy; nothing animates under reduced motion.
- **Inscriptio**: hero lines are uncovered by a clip-path wipe (960 ms, out-expo); text is laid out
  from frame 0. A bronze rule draws beneath.
- **Numeri**: ledger numbers roll per digit like an odometer, once, right to left (1.4 s).
- **Sigillum**: the seal's ring legend turns once per 120 s; the flame flickers irregularly (3.2 s).
- **Ascensio**: one reveal for the site: 12 px rise, 720 ms out-quart, 80 ms stagger; headings rise
  20 px with a 4 px de-blur over 900 ms.
- Ambient: sparse ember sparks, a 7 s furnace glow, a 70 s price ticker that pauses on hover.
- Avoid: preloaders, loops in the reading path, bounce, scrambles, typewriter headlines, scroll-jacking.

## Revision 2026-12-09 (user feedback): Elysium night + the fabri

Supersedes the colour and chapter rules above where they differ.

- **Colour follows Elysium.** Surfaces are deep teal-black (`obsidian #051114`, `basalt #071619`,
  `slate #0B1D22`, `slate-2 #10262C`, seams `#1A343C` / `#26474F`); text is Elysium cream
  (`#F1EFE7`, `#AFC0C2`, `#7F979A`). The one action colour is the chain's cyan `aqua #6CCBE3`
  (hover `#9ADDF0`, deep `#155363`), with obsidian text on it (10.3:1). Italic headline words are aqua.
  `flame #EB7A42` is kept only for fire: sparks, the seal's flame, warm pixels in art. Bronze stays for
  seals and ranks; its verdigris patina is the same teal, which is why the two sit together.
  `verdigris #5FD6A2` now means "live". Faint 64 px grid paper in aqua at 4.5% sits behind every page.
- **No chapter stamps.** "CAPUT II — THE FORGE" style eyebrows and Latin section labels are removed;
  headings open sections on their own.
- **The fabri (signature motion, after elevon.live).** Four labelled agent cursors (FABER-I, SCRIBA,
  QUAESTOR, AGENS-402) strike the elements in view on every marketing page: each drags a dashed box
  with a live px readout and a verb ("INSCRIBING [HEADLINE]"), the element locks in with a flash, then
  they patrol and inspect as you scroll. Dock bottom-right: FABRI · 4 AGENTS [Pause] [Replay]. Two
  agents under 1024 px, none under reduced motion, none in the app. Targets are `data-swarm`.
- Also live: the Elysium block number ticking (public RPC, 2 s), a lifecycle marquee
  (Quote ✦ Sign ✦ Forge ✦ Deliver ✦ Seal ✦ Burn), and the four steps lighting up in turn.
