import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { BRAND } from "../lib/brand";
import { API_URL, ELYSIUM, HYPEREVM } from "../lib/config";
import { api } from "../lib/api";
import { Code, CopyButton, Label } from "../components/ui";
import { X402_SAMPLE } from "../components/blocks";

const T = BRAND.ticker;

// ------------------------------------------------------------------ table of contents

const TOC: { id: string; title: string; group: string }[] = [
  { id: "introduction", title: "Introduction", group: "Start" },
  { id: "quickstart", title: "Quickstart", group: "Start" },
  { id: "concepts", title: "How it works", group: "Start" },
  { id: "accounts", title: "Accounts and sign-in", group: "Use the forge" },
  { id: "api-keys", title: "API keys", group: "Use the forge" },
  { id: "payments", title: "Credits and payments", group: "Use the forge" },
  { id: "models", title: "Models and prices", group: "Use the forge" },
  { id: "jobs", title: "Jobs and files", group: "Use the forge" },
  { id: "characters", title: "Characters", group: "Use the forge" },
  { id: "gallery", title: "Gallery and contest", group: "Use the forge" },
  { id: "reference", title: "API reference", group: "Build" },
  { id: "errors", title: "Errors and limits", group: "Build" },
  { id: "x402", title: "x402: pay per request", group: "Build" },
  { id: "mcp", title: "MCP and agents", group: "Build" },
  { id: "gpus", title: "GPU rental", group: "Build" },
  { id: "token", title: `$${T} and tiers`, group: "Token and chain" },
  { id: "onchain", title: "Contracts and receipts", group: "Token and chain" },
  { id: "security", title: "Security", group: "Token and chain" },
  { id: "faq", title: "FAQ", group: "Token and chain" },
];
const GROUPS = [...new Set(TOC.map((t) => t.group))];

/** The section currently at the top of the viewport, for the sidebar highlight. */
function useActive() {
  const [active, setActive] = useState(TOC[0]!.id);
  useEffect(() => {
    const els = TOC.map((t) => document.getElementById(t.id)).filter((e): e is HTMLElement => !!e);
    const io = new IntersectionObserver(
      (entries) => {
        const seen = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (seen[0]) setActive(seen[0].target.id);
      },
      { rootMargin: "-80px 0px -70% 0px" },
    );
    els.forEach((e) => io.observe(e));
    return () => io.disconnect();
  }, []);
  return active;
}

// ------------------------------------------------------------------ building blocks

function Doc({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-24 border-t border-seam pt-12 first:border-t-0 first:pt-0">
      <h2 className="display mb-6 text-[30px] text-marble sm:text-[36px]">
        <a href={`#${id}`} className="hover:text-aqua">
          {title}
        </a>
      </h2>
      <div className="flex flex-col gap-5">{children}</div>
    </section>
  );
}

const H3 = ({ children, id }: { children: ReactNode; id?: string }) => (
  <h3 id={id} className="scroll-mt-24 pt-3 font-display text-[21px] text-marble">
    {children}
  </h3>
);
const P = ({ children }: { children: ReactNode }) => <p className="max-w-[72ch] text-[15.5px] leading-[1.7] text-marble-2">{children}</p>;
const C = ({ children }: { children: ReactNode }) => <code className="rounded-[2px] bg-slate-2 px-1.5 py-0.5 font-mono text-[13px] text-marble">{children}</code>;

function List({ items }: { items: ReactNode[] }) {
  return (
    <ul className="flex max-w-[72ch] flex-col gap-2.5 text-[15.5px] leading-[1.65] text-marble-2">
      {items.map((t, i) => (
        <li key={i} className="flex gap-3">
          <span className="mt-[11px] size-1 shrink-0 bg-bronze" />
          <span>{t}</span>
        </li>
      ))}
    </ul>
  );
}

function Steps({ items }: { items: ReactNode[] }) {
  return (
    <ol className="flex max-w-[72ch] flex-col gap-3 text-[15.5px] leading-[1.65] text-marble-2">
      {items.map((t, i) => (
        <li key={i} className="flex gap-4">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-[2px] border border-seam font-mono text-[12px] text-aqua">{i + 1}</span>
          <span className="pt-0.5">{t}</span>
        </li>
      ))}
    </ol>
  );
}

function Note({ children, tone = "info" }: { children: ReactNode; tone?: "info" | "warn" }) {
  return (
    <div className={`max-w-[72ch] rounded-[4px] border px-5 py-4 text-[14.5px] leading-[1.65] ${tone === "warn" ? "border-ochre/40 bg-ochre/5 text-marble-2" : "border-aqua/30 bg-aqua/5 text-marble-2"}`}>
      {children}
    </div>
  );
}

function Table({ head, rows, mono = [] }: { head: string[]; rows: ReactNode[][]; mono?: number[] }) {
  return (
    <div className="overflow-x-auto rounded-[4px] border border-seam">
      <table className="w-full min-w-[560px] border-collapse text-left">
        <thead>
          <tr className="bg-slate-2">
            {head.map((h) => (
              <th key={h} scope="col" className="label px-4 py-3 font-normal">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-seam align-top">
              {r.map((c, k) => (
                <td key={k} className={`px-4 py-3 ${mono.includes(k) ? "font-mono text-[12.5px] text-marble" : "text-[14px] text-marble-2"}`}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const Method = ({ m }: { m: string }) => <span className={m === "GET" ? "text-verdigris" : m === "DELETE" ? "text-cinnabar" : m === "PUT" ? "text-ochre" : "text-aqua"}>{m}</span>;

// ------------------------------------------------------------------ content data

const QUICK = `# 1. price first: free, no key needed
curl -s ${API_URL}/v1/quote -H 'content-type: application/json' \\
  -d '{"model":"z-image-turbo","input":{"prompt":"a lighthouse at dusk"}}'

# 2. run it with your key (Forge → Account → API keys)
curl -s ${API_URL}/v1/generate -H "authorization: Bearer $GPU_API_KEY" \\
  -H 'content-type: application/json' \\
  -d '{"model":"z-image-turbo","input":{"prompt":"a lighthouse at dusk","aspect":"16:9"}}'

# 3. poll until status is "done" or "failed"
curl -s ${API_URL}/v1/jobs/<id> -H "authorization: Bearer $GPU_API_KEY"`;

const QUOTE_RES = `{
  "model": "z-image-turbo",
  "priceUsd": "0.010000",
  "freeEligible": true
}`;

const JOB_RES = `{
  "id": "0x5f1c…e9a0",
  "model": "z-image-turbo",
  "status": "done",                // queued → running → done | failed
  "costMicro": "10000",            // micro-USD: 10000 = $0.01
  "paidWith": "credits",           // "credits" or "free"
  "output": { … },                 // model-specific details
  "files": [
    {
      "name": "image.png",
      "bytes": 1482113,
      "contentType": "image/png",
      "url": "${API_URL}/v1/files/0x5f1c…e9a0/image.png?exp=…&sig=…"
    }
  ],
  "error": null,
  "createdAt": "2026-12-09T14:02:11.000Z",
  "finishedAt": "2026-12-09T14:02:24.000Z"
}`;

const POLL_TS = `const API = "${API_URL}";
const headers = { authorization: \`Bearer \${process.env.GPU_API_KEY}\`, "content-type": "application/json" };

const job = await (await fetch(\`\${API}/v1/generate\`, {
  method: "POST", headers,
  body: JSON.stringify({ model: "flux-schnell", input: { prompt: "a bronze helmet", width: 1024, height: 1024 } }),
})).json();

let j = job;
while (j.status === "queued" || j.status === "running") {
  await new Promise((r) => setTimeout(r, 2000));
  j = await (await fetch(\`\${API}/v1/jobs/\${job.id}\`, { headers })).json();
}
if (j.status === "failed") throw new Error(j.error); // the charge was refunded
for (const f of j.files) console.log(f.name, f.url);  // links expire after 24 h: download what you keep`;

const KEY_CREATE = `# needs a wallet session (not an API key): create keys from Forge → Account
curl -s ${API_URL}/v1/keys -X POST -H "authorization: Bearer $SESSION" \\
  -H 'content-type: application/json' -d '{"label":"render bot","dailyCapUsd":5}'
# → { "id": 7, "key": "gpk_…", "note": "Shown once. Store it now." }`;

const SIWE = `POST /v1/auth/nonce            → { nonce, domain, chainId, statement }
# sign an EIP-4361 message with those fields in the wallet (free, no transaction)
POST /v1/auth/verify  { message, signature }  → { token, wallet }
# use the token as "Authorization: Bearer <token>" (valid 7 days)
POST /v1/auth/logout                          → ends this session
POST /v1/auth/logout-all                      → ends every session of the wallet`;

const MCP_CLI = `claude mcp add --transport http ${BRAND.name.toLowerCase()} ${API_URL}/mcp \\
  --header "Authorization: Bearer $GPU_API_KEY"`;
const MCP_JSON = `{
  "mcpServers": {
    "${BRAND.name.toLowerCase()}": {
      "type": "http",
      "url": "${API_URL}/mcp",
      "headers": { "Authorization": "Bearer \${GPU_API_KEY}" }
    }
  }
}`;

const RECEIPT = `# 1. ask for the proof of one of your jobs
curl -s ${API_URL}/v1/receipts/job/<id> -H "authorization: Bearer $GPU_API_KEY"
# → { "hour": 494750, "sealed": true, "root": "0x…", "txHash": "0x…", "leaf": [...], "proof": ["0x…", …] }

# 2. check it against the root sealed onchain, from any node, without trusting us
cast call <UsageReceipts> "verifyReceipt(uint256,(bytes32,address,bytes32,uint256,uint256,uint64),bytes32[])(bool)" \\
  <hour> "(<jobId>,<account>,<model>,<units>,<costMicroUsd>,<finishedAt>)" "[<proof…>]" \\
  --rpc-url ${ELYSIUM.rpc}`;

const ENDPOINTS: [string, string, string, string][] = [
  ["GET", "/v1/health", "Gateway status and whether free outputs are available", "public"],
  ["GET", "/v1/models", "Every model, its kind, licence, availability and input JSON Schema", "public"],
  ["POST", "/v1/quote", "{ model, input } → list price of one output; nothing is charged", "public"],
  ["GET", "/v1/pricing", "Pricing unit, deposit and token-payment bonuses, a starting price per model", "public"],
  ["GET", "/v1/tiers", "Holder tiers in USD and tokens, with their perks", "public"],
  ["GET", "/v1/stats", "The public ledger: outputs, revenue, rental hours, burns, receipt roots", "public"],
  ["GET", "/v1/gpus", "Rentable GPU classes, VRAM and hourly price; whether rental is open", "public"],
  ["GET", "/v1/capacity", "Which GPUs can start now and hours left in their budget", "public"],
  ["GET", "/v1/yield", "Stake credit: the latest daily budget and its rate per million staked tokens", "public"],
  ["GET", "/v1/earn/:wallet", "HYPE allocated to a wallet, claimed so far and the Merkle proof for the rest", "public"],
  ["GET", "/v1/openapi.json", "OpenAPI 3.1 description of the API", "public"],
  ["GET", "/skill.md", "Instructions for coding agents", "public"],
  ["POST", "/v1/auth/nonce", "Start Sign-In with Ethereum", "public"],
  ["POST", "/v1/auth/verify", "{ message, signature } → session token", "public"],
  ["POST", "/v1/auth/logout", "End this session on the server", "session"],
  ["POST", "/v1/auth/logout-all", "End every session of this wallet, on every device", "session"],
  ["GET", "/v1/me", "Balance, stake credit, staked tokens, tier, perks, deposit account", "session / key"],
  ["POST", "/v1/keys", "{ label?, dailyCapUsd? } → a new API key, shown once", "session"],
  ["GET", "/v1/keys", "Your keys: prefix, label, daily cap, revoked", "session"],
  ["DELETE", "/v1/keys/:id", "Revoke a key at once", "session"],
  ["POST", "/v1/generate", "{ model, input, useFree? } → a job; charged up front, refunded on failure", "session / key"],
  ["GET", "/v1/jobs", "Your recent jobs (?limit=, at most 50 by default)", "session / key"],
  ["GET", "/v1/jobs/:id", "One job: status, cost, output and signed file links", "session / key"],
  ["GET", "/v1/receipts/job/:id", "Merkle proof of your job against the sealed hourly root", "session / key"],
  ["POST", "/v1/pods", "{ gpu, sshPublicKey, image?, diskGb? } → rent a GPU", "session / key"],
  ["GET", "/v1/pods", "Your GPUs", "session / key"],
  ["GET", "/v1/pods/:id", "SSH command, Jupyter URL, minutes of credit left", "session / key"],
  ["DELETE", "/v1/pods/:id", "Stop a GPU; billing stops with it", "session / key"],
  ["GET", "/v1/files/:job/:name", "Download a result through its signed link (byte ranges supported)", "signed link"],
  ["GET", "/v1/characters", "Your characters, their status and the training price", "session / key"],
  ["GET", "/v1/characters/:id", "One character: status, pictures while kept, sample, error", "session / key"],
  ["POST", "/v1/characters", "{ name, kind: subject | style, classWord (subject: what it is), consent: true } → a draft", "session"],
  ["POST", "/v1/characters/:id/images", "multipart, field images: 1 to 10 pictures (JPEG, PNG or WebP, 4 MB each)", "session"],
  ["DELETE", "/v1/characters/:id/images/:name", "Remove one picture from a draft", "session"],
  ["POST", "/v1/characters/:id/train", "Train it; charged up front, refunded if it fails", "session"],
  ["DELETE", "/v1/characters/:id", "Delete it with its pictures and trained model", "session"],
  ["GET", "/v1/gallery", "Shared outputs: ?sort=top (this week, or ?week=) or ?sort=new, ?limit=, ?cursor=", "public"],
  ["GET", "/v1/gallery/:job/file", "The file of a visible entry (byte ranges supported)", "public"],
  ["GET", "/v1/contest", "This week's dates, prizes, minimum votes, leaders, and past winners", "public"],
  ["GET", "/v1/gallery/mine", "Your entries, including hidden ones", "session / key"],
  ["POST", "/v1/gallery/:job", "{ showPrompt? } → share one of your finished images or videos", "session"],
  ["DELETE", "/v1/gallery/:job", "Take your entry down", "session"],
  ["POST", "/v1/gallery/:job/like", "Like an entry (DELETE to take the like back)", "session"],
  ["POST", "/v1/gallery/:job/report", "{ reason? } → report an entry to the moderators", "session"],
  ["GET", "/x402", "Whether x402 is on, the networks, assets and pay-to address", "public"],
  ["POST", "/x402/generate", "Run a model paid by an X-PAYMENT header; 402 tells you the terms", "x402"],
  ["GET", "/x402/jobs/:id", "Poll a job paid by x402", "public (job id)"],
  ["POST", "/mcp", "MCP server over Streamable HTTP (JSON-RPC, stateless)", "key"],
];

const ERRORS: [string, string, string][] = [
  ["400", "Bad input", "The message names each field that failed and why (for example prompt: too short). Fix the input; nothing was charged."],
  ["401", "Unauthorized", "No token, an expired session (7 days) or a revoked key. Sign in again or use another key."],
  ["402", "Payment required", "Not enough credit for this output (top up first), or an x402 request without a valid payment: the body lists what is accepted."],
  ["403", "Forbidden", "A session-only action called with an API key (keys, sign-out), or a model in early access for Pro and Elite."],
  ["404", "Not found", "Unknown model, job or file, or a job that is not yours."],
  ["409", "Conflict", "x402: the transfer for this payment is still confirming. Do not sign again; poll. Gallery: the output is not finished or its file has expired, or you tried to take back a vote for a week that has closed."],
  ["429", "Too many", "Rate limit, too many jobs at once for your tier, the key's daily spend cap, or 5 jobs failed on bad input within an hour."],
  ["503", "Unavailable", "The model has no worker or price right now. Nothing was charged."],
];

const MCP_TOOLS: [string, string][] = [
  ["get_account", "Balance, tier and perks"],
  ["list_models", "Models and their input schemas"],
  ["estimate_price", "Price of one output, nothing charged"],
  ["generate", "Run a model (charges credit)"],
  ["get_job", "Status and file links of a job"],
  ["list_jobs", "Recent jobs"],
  ["get_receipt", "Onchain receipt proof of a job"],
  ["list_characters", "Your trained characters and styles, to use in z-image-turbo"],
  ["list_gpus", "Rentable GPUs and prices"],
  ["rent_gpu", "Start a GPU (always ask the user first)"],
  ["get_gpu", "SSH and Jupyter details, credit left"],
  ["stop_gpu", "Stop a GPU and its billing"],
];

const CONTRACTS: [string, string][] = [
  ["ComputeCredits", "The cashier. Takes HYPE, USDC and $" + T + " deposits for your account, refunds once per id under a daily cap, burns the $" + T + " behind credit already spent (at most 1% of the supply per day), and only ever withdraws to the treasury."],
  ["UsageReceipts", "Write-once hourly Merkle roots of every billed job. Anyone can prove a job was billed with verifyReceipt."],
  ["PriceOracle", "Push oracle for HYPE and $" + T + " prices (from Hyperliquid), with staleness and per-update deviation limits and a TWAP. Deposits are priced at the lower of spot and TWAP."],
  ["TokenStaking", "Stake $" + T + " for tier and stake credit. No owner. Unstaking waits a fixed cooldown set at deploy (1 to 30 days)."],
  ["FeeSplitter", "Deployed, not in use: Montra creator fees stay with the creator wallet."],
  ["HolderEarn", "Pays HYPE to holders by cumulative Merkle roots. Each root is fully funded and waits a delay so the owner can veto it."],
  ["BuybackBurner", "Buys $" + T + " on its Montra pool with treasury HYPE and burns all of it in the same transaction, only near the oracle's TWAP, within per-call and daily limits."],
];

const FAQ: [string, ReactNode][] = [
  [`Do I need $${T}?`, "No. Pay per output in USDC with x402, or with credit. Holding the token unlocks tiers (free daily outputs, higher limits); paying with it adds 25% credit."],
  ["Can I withdraw credit?", <>No. Credit is for compute on {BRAND.name} only. It is not money, cannot be transferred and is not refunded in cash, except where the law requires it. See the <Link className="text-aqua hover:underline" to="/terms">terms</Link>.</>],
  ["What happens if a job fails?", "The full charge returns to your credit automatically, and free outputs go back to your daily allowance. x402 payments for a failed job stay as credit on the paying wallet."],
  ["How long are results kept?", "Files are kept 30 days. Download links are signed and last 24 hours; ask for the job again to get fresh links."],
  ["Is my prompt private?", <>Prompts and outputs are stored with your job so you can see them, and are not shared or sold. Onchain receipts carry the job id, account hash, model, units and cost: never your prompt. See the <Link className="text-aqua hover:underline" to="/privacy">privacy notice</Link>.</>],
  ["Why sign a message to log in?", "It proves you hold the wallet without sending a transaction or spending gas. The message names this site, the chain and a single-use nonce, so it cannot be replayed elsewhere."],
  ["Which wallets work?", "Any EVM wallet that can add a custom network: MetaMask, Rabby, OKX, Trust, Coinbase Wallet (app or extension), Rainbow, or any WalletConnect wallet. Smart-contract wallets sign in through ERC-1271."],
  ["Are the contracts audited?", <>Not yet. They are written, tested and public at <Link className="text-aqua hover:underline" to="/contracts">/contracts</Link>. Only deploy-time-safe features go live first; staking, holder payouts and buybacks follow an external audit.</>],
  [`Is $${T} an investment?`, "No. It is a utility token for compute on the forge. Its price can fall to zero, its features can change or pause, and nothing here is financial advice."],
];

// ------------------------------------------------------------------ page

export default function Docs() {
  const active = useActive();
  const tiers = useQuery({ queryKey: ["tiers"], queryFn: api.tiers, staleTime: 300_000 });
  const gpus = useQuery({ queryKey: ["gpus"], queryFn: api.gpus, staleTime: 300_000 });
  const models = useQuery({ queryKey: ["models"], queryFn: api.models, staleTime: 300_000 });
  const contest = useQuery({ queryKey: ["contest"], queryFn: api.contest, staleTime: 60_000 });

  return (
    <div className="pt-16">
      <header className="border-b border-seam">
        <div className="wrap-wide flex flex-col gap-5 py-14 lg:py-20">
          <Label>Documentation</Label>
          <h1 className="display text-[44px] text-marble sm:text-[60px]">{BRAND.name} docs</h1>
          <p className="max-w-[64ch] text-[17px] leading-[1.6] text-marble-2">
            Everything about the forge in one place: signing in, paying, every model and its inputs, the REST API, x402 for agents, MCP, GPU rental, the ${T} token and the contracts behind it.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-3 rounded-[2px] border border-seam bg-slate px-4 py-2.5">
              <Label>Base URL</Label>
              <code className="font-mono text-[13px] text-marble">{API_URL}</code>
              <CopyButton text={API_URL} />
            </div>
            <a className="rounded-[2px] border border-seam px-4 py-2.5 text-[14px] text-marble-2 hover:text-marble" href={`${API_URL}/v1/openapi.json`}>
              OpenAPI
            </a>
            <a className="rounded-[2px] border border-seam px-4 py-2.5 text-[14px] text-marble-2 hover:text-marble" href={`${API_URL}/skill.md`}>
              skill.md
            </a>
          </div>
        </div>
      </header>

      <div className="wrap-wide grid gap-12 py-12 lg:grid-cols-[220px_minmax(0,1fr)] lg:py-16">
        {/* sidebar: sticky list on large screens, a collapsible list on phones */}
        <nav aria-label="Docs" data-swarm-skip className="lg:sticky lg:top-24 lg:max-h-[calc(100dvh-7rem)] lg:self-start lg:overflow-y-auto">
          <details className="rounded-[4px] border border-seam p-4 lg:hidden">
            <summary className="cursor-pointer text-[14.5px] text-marble">On this page</summary>
            <TocList active={active} />
          </details>
          <div className="hidden lg:block">
            <TocList active={active} />
          </div>
        </nav>

        <article className="flex min-w-0 flex-col gap-14" data-swarm-skip>
          <Doc id="introduction" title="Introduction">
            <P>
              {BRAND.name} runs open AI models on GPUs and charges per output: an image, a second of video, a 3D model or a thousand characters of speech. You see the exact price before anything runs, pay in USDC or with credit, and every billed job is sealed into an onchain receipt you can check yourself.
            </P>
            <List
              items={[
                <>
                  <b className="text-marble">For people:</b> sign in with a wallet at <Link className="text-aqua hover:underline" to="/app">the Forge</Link>, type a prompt, download the result.
                </>,
                <>
                  <b className="text-marble">For developers:</b> a REST API with one job format for every model, API keys with daily spend caps, and an OpenAPI description.
                </>,
                <>
                  <b className="text-marble">For agents:</b> an MCP server, a skill file, and x402 so an agent with USDC can pay per request with no account at all.
                </>,
              ]}
            />
            <Table
              head={["What", "Status"]}
              rows={[
                ["Image, video, 3D and speech models", "Live"],
                ["x402 payments in USDC on HyperEVM and Elysium", "Live"],
                ["Wallet sign-in, API keys, MCP, skill.md", "Live"],
                [`Deposits of HYPE, USDC and $${T} into the credits contract`, "Live"],
                ["Hourly onchain receipts and burns", "Live"],
                ["GPU rental by the minute", "Live"],
                ["Staking, holder payouts, buybacks", "Live, not yet audited"],
              ]}
            />
          </Doc>

          <Doc id="quickstart" title="Quickstart">
            <H3>In the browser</H3>
            <Steps
              items={[
                <>
                  Open <Link className="text-aqua hover:underline" to="/app">the Forge</Link> and connect a wallet. Approve the sign-in message: it is free and sends no transaction.
                </>,
                "Pick a model, write a prompt, check the price shown on the button, and run it.",
                "The result appears in Outputs. Download what you want to keep: files stay 30 days.",
              ]}
            />
            <H3>With the API</H3>
            <Steps
              items={[
                <>
                  Sign in at the Forge, open <b className="text-marble">Account → API keys</b> and create a key. It starts with <C>gpk_</C> and is shown once.
                </>,
                <>
                  Keep it in an environment variable, e.g. <C>export GPU_API_KEY=gpk_…</C>. Never commit it.
                </>,
                "Quote, run, poll:",
              ]}
            />
            <Code code={QUICK} file="quickstart.sh" lang="curl" />
            <H3>As an agent, without an account</H3>
            <P>
              Send the request to <C>/x402/generate</C> without payment, read the 402 terms, sign a USDC authorization and send it again. See <a className="text-aqua hover:underline" href="#x402">x402</a>.
            </P>
          </Doc>

          <Doc id="concepts" title="How it works">
            <Steps
              items={[
                <>
                  <b className="text-marble">Quote.</b> Every model has a fixed price rule (per image, per second of video, per 1,000 characters). <C>POST /v1/quote</C> returns the exact price for your input.
                </>,
                <>
                  <b className="text-marble">Charge.</b> When you run a job the price is taken from your credit up front, or from your free daily allowance if your tier has one.
                </>,
                <>
                  <b className="text-marble">Run.</b> The job goes to a serverless GPU worker. Its status moves <C>queued</C> → <C>running</C> → <C>done</C> or <C>failed</C>.
                </>,
                <>
                  <b className="text-marble">Refund or deliver.</b> A failed job is refunded in full. A finished job returns files through signed links.
                </>,
                <>
                  <b className="text-marble">Seal.</b> Every hour, finished jobs are hashed into a Merkle tree whose root is written to the UsageReceipts contract on Elysium, and the ${T} behind spent credit is burned.
                </>,
              ]}
            />
            <Note>
              Elysium is the chain everything settles on (chain id {ELYSIUM.id}, gas in HYPE). x402 also accepts USDC on {HYPEREVM.name} (chain id {HYPEREVM.id}).
            </Note>
          </Doc>

          <Doc id="accounts" title="Accounts and sign-in">
            <P>
              There are no passwords and no emails. Your wallet is your account, proved with Sign-In with Ethereum (EIP-4361): the site asks for a nonce, your wallet signs a short message naming this site, the chain and the nonce, and the gateway returns a session token.
            </P>
            <Code code={SIWE} file="sign-in" lang="http" />
            <List
              items={[
                "Signing in costs nothing and moves no funds. Never sign a message that asks for anything else on this site.",
                "Each nonce works once and expires after 10 minutes, so a signed message cannot be replayed.",
                "Smart-contract wallets (Safe and others) sign in through ERC-1271 and ERC-6492.",
                "A session lasts 7 days. Sign out ends it on the server too, so a copied token stops working at once.",
                <>
                  Lost a device? <b className="text-marble">Account → Sign out everywhere</b> ends every session of your wallet. API keys keep working until you revoke them.
                </>,
              ]}
            />
          </Doc>

          <Doc id="api-keys" title="API keys">
            <P>
              API keys let scripts and agents spend your credit without your wallet. Create, list and revoke them from <b className="text-marble">Account</b>, which needs a wallet session: a key cannot create or revoke keys, or end sessions.
            </P>
            <Code code={KEY_CREATE} file="keys" lang="curl" />
            <List
              items={[
                <>
                  Send it as <C>Authorization: Bearer gpk_…</C>.
                </>,
                "Only a hash is stored. The key is shown once; if you lose it, revoke it and make a new one.",
                <>
                  <C>dailyCapUsd</C> limits what the key can spend per UTC day (0 to 1,000,000). When it is reached, paid calls return 429 until midnight UTC.
                </>,
                "Revoking takes effect on the next request.",
              ]}
            />
          </Doc>

          <Doc id="payments" title="Credits and payments">
            <H3>Ways to pay</H3>
            <Table
              head={["Method", "How", "Status"]}
              rows={[
                ["x402, USDC", `Per request, from any wallet with USDC on ${HYPEREVM.name} or Elysium. Our relayer pays the gas.`, "Live"],
                ["Deposit HYPE or USDC", "Send to the ComputeCredits contract with your account id; credit lands after 3 confirmations.", `At the $${T} launch`],
                [`Deposit $${T}`, "Same, and adds 25% extra credit.", `At the $${T} launch`],
                ["Free daily outputs", "Holder tiers get a daily allowance for image and speech models.", `At the $${T} launch`],
              ]}
            />
            <H3>Rules</H3>
            <List
              items={[
                "Prices are list prices in USD. Credit is counted in micro-USD (1,000,000 = $1).",
                "Deposits are priced at the lower of the oracle's spot price and its time-weighted average, so a price spike cannot mint extra credit.",
                `Credit is spent in this order: stake credit, contest prize credit, credit bought with $${T}, then everything else.`,
                "Jobs are charged when they start and refunded in full if they fail. Free outputs return to the day's allowance.",
                "Free outputs also need the shared daily pool (about $5 across all holders) to have room and the GPU provider to be healthy; otherwise the job uses credit.",
                <>
                  Credit cannot be withdrawn or transferred. It is not money. See the <Link className="text-aqua hover:underline" to="/terms">terms</Link>.
                </>,
              ]}
            />
          </Doc>

          <Doc id="models" title="Models and prices">
            <P>
              All models are open-weight and run on our own workers. <C>GET /v1/models</C> returns the live list with each model's JSON Schema; the table below is the summary.
            </P>
            <Table
              head={["Model id", "Makes", "Price", "Input", "Licence"]}
              mono={[0]}
              rows={[
                ["flux-schnell", "Image", "$0.012 per image up to 1 MP, $0.016 above", "prompt (1–2000), width and height 256–1536 (default 1024), seed?", "Apache-2.0"],
                ["z-image-turbo", "Image", "$0.01 per image, $0.015 with a character", "prompt, aspect 1:1 | 16:9 | 9:16 | 4:3 | 3:4 (default 1:1), seed?, character? (one of yours), strength? 0.2–1.5 (default 1)", "Apache-2.0"],
                ["wan-video-small", "Video, 480p", "$0.03 per second", "prompt, seconds 2–5 (default 5), aspect 16:9 | 9:16, seed?", "Apache-2.0"],
                ["trellis-3d", "3D model (GLB)", "$0.08 per model", "imageUrl: a public https image, seed?", "MIT"],
                ["chatterbox-tts", "Speech (WAV)", "$0.02 per started 1,000 characters", "text (1–5000), voiceUrl?: a public https clip to copy the voice", "MIT"],
              ]}
            />
            {models.data && (
              <p className="text-[13.5px] text-marble-3">
                Live now: {models.data.filter((m) => m.available).map((m) => m.id).join(", ") || "none"}.
              </p>
            )}
            <H3>Input rules</H3>
            <List
              items={[
                "Unknown fields are ignored; missing optional fields take their defaults.",
                "seed is a whole number from 0 to 2147483647. The same seed and input give the same result on the same model.",
                "URLs (imageUrl, voiceUrl) must be public https addresses. Private, local and internal addresses are refused before any GPU time, and the worker checks again when it downloads.",
                "Free daily outputs apply to flux-schnell, z-image-turbo and chatterbox-tts. Video and 3D always use credit.",
                "A model in early access can be limited to Pro and Elite until a date it announces.",
              ]}
            />
          </Doc>

          <Doc id="jobs" title="Jobs and files">
            <H3>Quote</H3>
            <Code code={`POST /v1/quote  { "model": "z-image-turbo", "input": { "prompt": "a lighthouse at dusk" } }`} file="request" lang="http" />
            <Code code={QUOTE_RES} file="response.json" lang="json" />
            <H3>Run and poll</H3>
            <P>
              <C>POST /v1/generate</C> takes <C>{"{ model, input, useFree? }"}</C> and returns the job at once. Set <C>useFree: false</C> to keep your free allowance for later. Then poll <C>GET /v1/jobs/:id</C> every 2 seconds or so until the status is <C>done</C> or <C>failed</C>.
            </P>
            <Code code={JOB_RES} file="GET /v1/jobs/:id" lang="json" />
            <Code code={POLL_TS} file="run.ts" lang="typescript" />
            <H3>Timing</H3>
            <P>
              A warm worker returns an image in a few seconds. The first job after a quiet spell waits for a cold start (about 20 seconds for images, longer for video and 3D). Video takes roughly a minute of GPU per 2 seconds of footage.
            </P>
            <H3>Files</H3>
            <Table
              head={["Model", "File", "Type"]}
              mono={[0, 1]}
              rows={[
                ["flux-schnell, z-image-turbo", "image.png", "image/png"],
                ["wan-video-small", "video.mp4", "video/mp4"],
                ["trellis-3d", "model.glb", "model/gltf-binary"],
                ["chatterbox-tts", "audio.wav", "audio/wav"],
              ]}
            />
            <List
              items={[
                <>
                  Files are kept 30 days, then deleted. Outputs shared in the <a href="#gallery" className="text-aqua hover:underline">gallery</a> are kept for as long as they stay there.
                </>,
                "Download links are signed and valid 24 hours. Fetch the job again for fresh links.",
                "Anyone with a link can download until it expires, so share links, not your key.",
              ]}
            />
          </Doc>

          <Doc id="characters" title="Characters">
            <P>
              A character teaches Z-Image Turbo one subject (you, a pet, a product, a character you drew) or one style from a few of your pictures. Once
              trained, put it in any prompt. Make them on the <Link to="/app/characters" className="text-aqua hover:underline">Characters</Link> page.
            </P>
            <Steps
              items={[
                <>
                  Create one: give it a name, choose <b className="text-marble">subject</b> or <b className="text-marble">style</b>, say in a word or three
                  what a subject is (<C>woman</C>, <C>dog</C>, <C>copper robot</C>), and confirm you may use the pictures.
                </>,
                "Add 5 to 30 pictures. 10 to 20 varied, clear pictures of one subject work best. The page shrinks them to 1536 px before upload.",
                "Train it. Training takes 30 to 45 minutes; you can close the page meanwhile. It is charged when it starts and refunded if it fails.",
                "Use it: pick it in the Forge with Z-Image Turbo, or send its id in the input from the API.",
              ]}
            />
            <Code
              code={`POST /v1/generate
{ "model": "z-image-turbo",
  "input": { "prompt": "riding a bicycle through Paris at dawn", "character": "ch_…", "strength": 1 } }`}
              file="generate with a character"
              lang="http"
            />
            <List
              items={[
                <>
                  Each character has its own word (its <C>trigger</C>), followed for a subject by what it is: <C>kavori12 woman</C>. Write them in the prompt to
                  place it, for example <C>a watercolor of kavori12 woman reading</C>; if the prompt lacks the trigger, both are added for you.
                </>,
                <>
                  <C>strength</C> from 0.2 to 1.5 sets how strongly it shows (default 1).
                </>,
                "Only you can use your characters. They are never shown in the gallery or to anyone else.",
                "The pictures are deleted once training succeeds, and a draft you never train is deleted after 7 days. The trained character stays until you delete it, which deletes its files at once.",
                "One character trains at a time per account, and a training does not hold your slot for ordinary outputs. Up to 20 characters per account, of which 3 untrained. Making one needs credit for its training.",
                "Pictures of a real person need that person's permission, unless they are of you. Sexual or intimate images of real people are not allowed.",
              ]}
            />
          </Doc>

          <Doc id="gallery" title="Gallery and weekly contest">
            <P>
              The <Link to="/gallery" className="text-aqua hover:underline">gallery</Link> shows images and clips people made on {BRAND.name} and chose to share. Every week the entries with the most ${T} holder votes win forge credit.
            </P>
            <H3>Share an output</H3>
            <Steps
              items={[
                <>
                  Open a finished image or video in the Forge or in <b className="text-marble">Outputs</b> and choose <b className="text-marble">Share to gallery</b>. Tick the box if you want your prompt shown with it; it is hidden by default.
                </>,
                "It enters the contest of the week you share it in. Weeks run from Monday 00:00 UTC to the next Monday.",
                "Take it down at any time from the same place. Its likes go with it.",
              ]}
            />
            <List
              items={[
                "Only images and videos can be shared, only your own, and only while the file is still kept (30 days after the job).",
                "Up to 10 shares a day per account.",
                "Sharing, liking and reporting need a wallet session. API keys can read your entries but cannot do these.",
                "Each entry shows the wallet that shared it, and its prompt only if you chose to show it.",
              ]}
            />
            <H3>Likes and votes</H3>
            <List
              items={[
                "Anyone signed in can like an entry once. You cannot like your own.",
                <>
                  A like counts as a <b className="text-marble">vote</b> when its wallet holds at least the Holder tier. This is checked again when the week closes, against the lowest balance of the week's last 24 hours, so tokens sold or moved before the close no longer count, and one bag passed between wallets counts once.
                </>,
                "Only likes made before the close count for that week. Once a week has closed, the votes cast in it are final and cannot be taken back.",
                "The live count on an entry shows the votes as they stand now. The final count is the one made at the close.",
              ]}
            />
            <H3>Prizes</H3>
            <Table
              head={["Rule", "Now"]}
              rows={[
                ["Prizes, 1st / 2nd / 3rd", contest.data ? contest.data.prizesUsd.map((p) => `$${Number(p).toFixed(0)}`).join(" / ") + " in forge credit" : "Loading…"],
                ["Minimum votes to place", contest.data ? String(contest.data.minVotes) : "Loading…"],
                ["Winners confirmed", contest.data ? `${contest.data.settleDelayHours} hours after the week closes, once reports are reviewed` : "Loading…"],
                ["Prizes per wallet", "One per week, for its best-placed entry"],
              ]}
            />
            <List
              items={[
                "Ties go to the entry shared first.",
                "Prize credit lands on the winning account automatically. It is spent after stake credit and before other credit, and like all credit it cannot be withdrawn or transferred.",
                `The part of a job paid with prize credit adds nothing to the revenue that sets the daily stake credit budget, and burns no $${T}.`,
                "Recent winners are listed on the Winners tab with their vote count and prize.",
              ]}
            />
            <H3>Reports and moderation</H3>
            <List
              items={[
                "Report an entry from its page if it should not be there: illegal content, real people shown without their consent, harassment or spam. One report per wallet per entry.",
                "After 3 reports an entry is hidden until a moderator looks at it. A moderator decides to show it or keep it hidden; a new report after that goes back to the moderators.",
                "Taking down an entry that has reports nobody has reviewed yet withdraws it for good: it cannot be shared again to clear them.",
                "A week does not settle while any of its entries is hidden and waiting for review, so reports cannot knock out a leader at the last minute.",
              ]}
            />
            <Code
              code={`GET  /v1/gallery?sort=top            → this week's entries, most votes first
GET  /v1/gallery?sort=new&limit=24   → newest first; pass "next" back as ?cursor=
GET  /v1/contest                     → dates, prizes, leaders, past winners
POST /v1/gallery/:jobId  { "showPrompt": true }   (wallet session)
POST /v1/gallery/:jobId/like                      (wallet session)`}
              file="gallery"
              lang="http"
            />
          </Doc>

          <Doc id="reference" title="API reference">
            <P>
              Base URL <C>{API_URL}</C>. JSON in, JSON out. Auth: <b className="text-marble">session</b> = a wallet session token, <b className="text-marble">key</b> = an API key, both as <C>Authorization: Bearer …</C>. The machine-readable version is <a className="text-aqua hover:underline" href={`${API_URL}/v1/openapi.json`}>openapi.json</a>.
            </P>
            <Table head={["Method", "Path", "What it does", "Auth"]} mono={[0, 1]} rows={ENDPOINTS.map(([m, p, d, a]) => [<Method key={m} m={m} />, p, d, a])} />
          </Doc>

          <Doc id="errors" title="Errors and limits">
            <P>
              Errors are JSON: <C>{'{ "error": "what went wrong" }'}</C>. Nothing is charged for a request that fails before a job starts.
            </P>
            <Table head={["Code", "Meaning", "What to do"]} mono={[0]} rows={ERRORS} />
            <H3>Limits by tier</H3>
            <Table
              head={["Tier", "Requests / min", "Jobs at once", "Free per day", "Priority", "GPU classes"]}
              rows={
                tiers.data?.tiers.map((t) => [
                  t.perks.title,
                  String(t.perks.requestsPerMinute),
                  String(t.perks.concurrentJobs),
                  Number(t.perks.freeDailyUsd) > 0 ? `$${Number(t.perks.freeDailyUsd).toFixed(2)}` : "—",
                  t.perks.priority ? "Yes" : "—",
                  t.perks.gpuClasses.join(", "),
                ]) ?? [
                  ["Public", "20", "1", "—", "—", "consumer, pro"],
                  ["Holder", "60", "2", "$0.25", "—", "consumer, pro"],
                  ["Pro", "200", "5", "$1.00", "Yes", "consumer, pro, datacenter"],
                  ["Elite", "600", "10", "$3.00", "Yes", "consumer, pro, datacenter, top"],
                ]
              }
            />
            <List
              items={[
                "Public endpoints are limited to 120 requests per minute per IP address.",
                "Signed-in limits are per wallet, in one-minute windows. A 429 carries retry-after: 60.",
                "Five jobs failing on bad input (for example an unreachable imageUrl) within an hour pause new jobs for that account for the rest of the hour.",
              ]}
            />
          </Doc>

          <Doc id="x402" title="x402: pay per request">
            <P>
              x402 lets any wallet with USDC buy one output in one round trip, with no account, no key and no gas. Ask without payment, read the terms in the 402 response, sign, and ask again with an <C>X-PAYMENT</C> header.
            </P>
            <Table
              head={["Network", "Scheme", "What you sign"]}
              rows={[
                [`${HYPEREVM.name} (eip155:${HYPEREVM.id})`, "exact", "EIP-3009 TransferWithAuthorization of exactly maxAmountRequired to payTo"],
                [`Elysium (eip155:${ELYSIUM.id})`, "permit", "EIP-2612 permit for extra.spender, using the domain in extra.domain"],
              ]}
            />
            <Code code={X402_SAMPLE} file="agent.ts" lang="typescript" />
            <List
              items={[
                <>
                  <C>GET /x402</C> says whether x402 is on, and lists each network's USDC address and relayer.
                </>,
                "Our relayer submits the transfer and pays the gas; the USDC goes straight to the pay-to address.",
                "Each authorization is for the exact price and a single nonce; a replay is refused before any chain call.",
                <>
                  A <b className="text-marble">409</b> means your transfer is still confirming. Do not sign again: poll the job.
                </>,
                <>
                  Poll with <C>GET /x402/jobs/:id</C> (the 202 response includes the URL).
                </>,
                "If the job fails, the amount stays as credit on the paying wallet: sign in with that wallet to use it.",
              ]}
            />
          </Doc>

          <Doc id="mcp" title="MCP and agents">
            <P>
              The MCP server gives coding agents (Claude Code, Cursor, Codex and any MCP client) tools to quote, generate, fetch jobs and rent GPUs. It speaks Streamable HTTP at <C>{API_URL}/mcp</C> and authenticates with an API key.
            </P>
            <Code code={MCP_CLI} file="terminal" lang="claude code" />
            <Code code={MCP_JSON} file="mcp.json" lang="any MCP client" />
            <Table head={["Tool", "Does"]} mono={[0]} rows={MCP_TOOLS} />
            <H3>skill.md</H3>
            <P>
              <a className="text-aqua hover:underline" href={`${API_URL}/skill.md`}>
                /skill.md
              </a>{" "}
              teaches an agent the rules of the road. Drop it into your agent's skills folder:
            </P>
            <Code code={`curl -s ${API_URL}/skill.md > .claude/skills/${BRAND.name.toLowerCase()}/SKILL.md`} file="terminal" lang="shell" />
            <List
              items={[
                "Read the key from GPU_API_KEY; never print, log or commit it.",
                "Quote before every paid call and ask the user unless they already approved that amount. Always ask before renting a GPU.",
                "Stop rented GPUs as soon as the work is done.",
                "Do not retry a failed job more than once without asking; failed jobs are refunded.",
                "Download results the user wants to keep; links expire.",
                "Give each agent its own key with a daily cap, so a runaway loop stops at the cap.",
              ]}
            />
          </Doc>

          <Doc id="gpus" title="GPU rental">
            <Note tone="warn">
              GPU rental is {gpus.data?.open ? <b className="text-marble">open</b> : <b className="text-marble">paused</b>}. Rent from the GPUs page in the app, or with the API and MCP tools below. A card shows as unavailable when the provider has no free machine of that type.
            </Note>
            <P>
              Rent a whole GPU with SSH and Jupyter, billed every minute by the second from your credit, and stopped automatically before your credit runs out. Each tier can rent certain classes.
            </P>
            <Table
              head={["GPU", "VRAM", "Class", "Price / hour"]}
              rows={
                gpus.data?.gpus.map((g) => [g.title, `${g.vramGb} GB`, g.class, `$${g.priceUsdHr}`]) ?? [["Loading…", "", "", ""]]
              }
            />
            <Code
              code={`POST /v1/pods  { "gpu": "rtx4090", "sshPublicKey": "ssh-ed25519 AAAA…", "image": "runpod/pytorch:…", "diskGb": 40 }
GET  /v1/pods/:id   → SSH command, Jupyter URL, minutes of credit left
DELETE /v1/pods/:id → stop it; billing stops with it`}
              file="pods"
              lang="http"
            />
          </Doc>

          <Doc id="token" title={`$${T} and tiers`}>
            <Note tone="warn">
              ${T} is a utility token for compute on {BRAND.name}. It is not an investment and carries risk: its price can fall to zero, and its features can change, pause or be unavailable where you live.
            </Note>
            <H3>What it does</H3>
            <List
              items={[
                <>
                  <b className="text-marble">Pay:</b> paying with ${T} adds 25% credit.
                </>,
                <>
                  <b className="text-marble">Burn:</b> every hour, the ${T} behind credit already spent is burned by the credits contract.
                </>,
                <>
                  <b className="text-marble">Rank:</b> holding unlocks tiers with free daily outputs, higher limits, priority and early access.
                </>,
                <>
                  <b className="text-marble">Stake:</b> stakers share a daily budget of compute credit (after audit).
                </>,
              ]}
            />
            <H3>Tiers</H3>
            <Table
              head={["Tier", "Hold (USD value)", "Tokens today"]}
              rows={
                tiers.data?.tiers.map((t) => [t.perks.title, t.usd ? `$${t.usd.toLocaleString("en-US")}` : "—", t.tokens == null ? "set at launch" : Number(t.tokens).toLocaleString("en-US")]) ?? [
                  ["Public", "—", "—"],
                  ["Holder", "$25", "set at launch"],
                  ["Pro", "$250", "set at launch"],
                  ["Elite", "$1,000", "set at launch"],
                ]
              }
            />
            <List
              items={[
                "Tier lines are set in USD and converted to tokens once a day from the 7-day average price, so they follow the market.",
                "Your holding is your wallet balance plus your stake, taken at its lowest point over the last 24 hours: buying and selling at once unlocks nothing.",
                "When the token lines go up, the old, lower lines still count for 7 days.",
              ]}
            />
            <H3>Stake credit, holder payouts, buybacks</H3>
            <List
              items={[
                "Stake credit: each day, a share of the previous day's paid revenue (within daily limits) becomes compute credit for stakers, by stake. It is spent first, piles up for at most 7 days, and is never cash.",
                "Holder payouts (Earn): the treasury adds HYPE to HolderEarn; it is split by 24-hour-lowest holding and claimed with a Merkle proof from the Account page.",
                `Buyback and burn: HYPE set aside from profit buys $${T} on its pool in small pieces, only near the oracle's average price, and burns all of it.`,
                "These three go live only after an external audit.",
              ]}
            />
          </Doc>

          <Doc id="onchain" title="Contracts and receipts">
            <P>
              The contracts are written in Solidity for Elysium and published in full at <Link className="text-aqua hover:underline" to="/contracts">/contracts</Link> with file hashes, and in the <a className="text-aqua hover:underline" href={BRAND.github}>GitHub repository</a>. Addresses appear on the <Link className="text-aqua hover:underline" to="/token">token page</Link> once deployed.
            </P>
            <Table head={["Contract", "Role"]} mono={[0]} rows={CONTRACTS} />
            <H3>Who controls what</H3>
            <List
              items={[
                "Owner: a 2-of-3 Safe multisig. It can change limits and roles, pause deposits, veto a payout root, correct a price feed, and withdraw revenue, which only ever goes to the treasury. It cannot touch staked tokens or the $" + T + " that backs unspent credit. Ownership moves in two steps and can never be renounced.",
                "Operator and reporter: hot keys on the gateway with narrow powers: seal receipts, burn within the daily cap, refund within the daily cap, post prices within the deviation guard.",
                "TokenStaking has no owner at all: nobody can stop your unstake.",
              ]}
            />
            <H3>Verify a receipt yourself</H3>
            <P>Every hour the gateway seals the jobs finished in that hour. With the proof from the API you can check, against the chain alone, that your job was billed as shown:</P>
            <Code code={RECEIPT} file="verify" lang="shell" />
          </Doc>

          <Doc id="security" title="Security">
            <List
              items={[
                "No custody: the gateway never holds your keys or your tokens. Signing in is a signature, not a transaction.",
                "Sessions and API keys are stored only as SHA-256 hashes. Sign out ends the session on the server.",
                "Download links are HMAC-signed and expire; uploads from workers use separate one-job tokens.",
                "User-supplied URLs are checked against private and internal networks in the gateway and again in the worker, with the resolved address pinned.",
                "The site sends a strict Content-Security-Policy and loads no trackers.",
                "Contracts: two-step ownership that cannot be renounced, daily caps on burns and refunds, oracle staleness and deviation guards, and write-once receipts.",
              ]}
            />
            <Note>
              Found a vulnerability? Please report it privately to <a className="text-aqua hover:underline" href={BRAND.x}>@fornacia on X</a> rather than in public.
            </Note>
          </Doc>

          <Doc id="faq" title="FAQ">
            <div className="flex flex-col divide-y divide-seam rounded-[4px] border border-seam">
              {FAQ.map(([q, a]) => (
                <details key={q} className="group px-5 py-4">
                  <summary className="cursor-pointer list-none text-[15.5px] text-marble marker:hidden">
                    <span className="mr-3 inline-block font-mono text-aqua transition-transform group-open:rotate-45">+</span>
                    {q}
                  </summary>
                  <div className="pt-3 pl-7 text-[15px] leading-[1.7] text-marble-2">{a}</div>
                </details>
              ))}
            </div>
          </Doc>
        </article>
      </div>
    </div>
  );
}

function TocList({ active }: { active: string }) {
  return (
    <div className="mt-4 flex flex-col gap-6 lg:mt-0">
      {GROUPS.map((g) => (
        <div key={g} className="flex flex-col gap-1">
          <span className="label mb-1">{g}</span>
          {TOC.filter((t) => t.group === g).map((t) => (
            <a
              key={t.id}
              href={`#${t.id}`}
              onClick={(e) => {
                const el = document.getElementById(t.id);
                if (!el) return;
                e.preventDefault();
                el.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
                window.history.replaceState(window.history.state, "", `#${t.id}`);
                (e.currentTarget.closest("details") as HTMLDetailsElement | null)?.removeAttribute("open");
              }}
              aria-current={active === t.id ? "true" : undefined}
              className={`border-l-2 py-1 pl-3 text-[14px] transition-colors ${active === t.id ? "border-aqua text-marble" : "border-transparent text-marble-3 hover:text-marble"}`}
            >
              {t.title}
            </a>
          ))}
        </div>
      ))}
    </div>
  );
}
