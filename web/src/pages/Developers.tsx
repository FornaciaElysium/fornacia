import { BRAND } from "../lib/brand";
import { API_URL } from "../lib/config";
import { PageHero, ProblemAnswer } from "../components/PageHero";
import { Button, Code, CopyButton, Heading, Label, Lead, Section } from "../components/ui";
import { X402Flow, X402_SAMPLE } from "../components/blocks";

const REST = `# 1. price first: free, no key needed
curl -s ${API_URL}/v1/quote -H 'content-type: application/json' \\
  -d '{"model":"z-image-turbo","input":{"prompt":"a lighthouse at dusk"}}'

# 2. run it with your key (create one in the Forge → Account)
curl -s ${API_URL}/v1/generate -H "authorization: Bearer $GPU_API_KEY" \\
  -H 'content-type: application/json' \\
  -d '{"model":"z-image-turbo","input":{"prompt":"a lighthouse at dusk"}}'

# 3. poll until status is "done"; files[].url are signed download links
curl -s ${API_URL}/v1/jobs/<id> -H "authorization: Bearer $GPU_API_KEY"`;

const MCP = `claude mcp add --transport http ${BRAND.name.toLowerCase()} ${API_URL}/mcp \\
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

const ENDPOINTS: [string, string, string, string][] = [
  ["GET", "/v1/models", "Every model with the JSON Schema of its input", "public"],
  ["POST", "/v1/quote", "Exact price of one output, before it runs", "public"],
  ["POST", "/v1/generate", "Run a model; charged up front, refunded if it fails", "key"],
  ["GET", "/v1/jobs/:id", "Status, cost and signed file links", "key"],
  ["GET", "/v1/jobs", "Your recent jobs", "key"],
  ["GET", "/v1/me", "Balance, tier and perks", "key"],
  ["GET", "/v1/gpus", "GPU classes and hourly prices", "public"],
  ["POST", "/v1/pods", "Rent a GPU (when rental is open)", "key"],
  ["GET", "/v1/tiers", "Holder tiers and what each unlocks", "public"],
  ["GET", "/v1/stats", "The public ledger", "public"],
  ["POST", "/x402/generate", "Pay per request in USDC, no key", "x402"],
  ["POST", "/mcp", "MCP over Streamable HTTP", "key"],
];

const ERRORS: [string, string][] = [
  ["400", "Bad input: the message says which field"],
  ["401", "Missing or revoked key"],
  ["402", "Not enough credit, or x402 payment required"],
  ["409", "x402 transfer still confirming: do not pay again"],
  ["429", "Rate, concurrency or the key's daily cap"],
  ["503", "Model is not available yet"],
];

export default function Developers() {
  return (
    <>
      <PageHero
        title={
          <>
            Build on the forge in <em>three</em> calls.
          </>
        }
        lead="A plain REST API, an MCP server for coding agents, a skill file they can read, and x402 so autonomous agents can pay per request with their own USDC."
      >
        <div className="flex flex-wrap gap-3">
          <Button href={`${API_URL}/v1/openapi.json`} arrow>
            OpenAPI spec
          </Button>
          <Button href={`${API_URL}/skill.md`} kind="secondary">
            skill.md
          </Button>
          <Button to="/app/account" kind="secondary">
            Create an API key
          </Button>
        </div>
        <div className="flex items-center gap-3 rounded-[2px] border border-seam bg-slate px-4 py-2.5 sm:self-start">
          <Label>Base URL</Label>
          <code className="truncate font-mono text-[13px] text-marble">{API_URL}</code>
          <CopyButton text={API_URL} />
        </div>
      </PageHero>

      <Section>
        <div className="wrap flex flex-col gap-12">
          <div className="flex flex-col gap-6">
            <Heading className="max-w-[24ch]">
              An API that tells you the price <em>first</em>.
            </Heading>
          </div>
          <ProblemAnswer
            items={[
              { problem: "Most media APIs bill after the fact, so a loop with a bug becomes an invoice.", answer: "Quote is free and exact. Every key can carry a daily dollar cap, so a runaway script stops at the cap." },
              { problem: "Each provider has its own SDK, auth and job format.", answer: "One schema per model from GET /v1/models, one job shape for every kind of output." },
              { problem: "Agents need a human's card before they can call anything.", answer: "x402: an agent with USDC on HyperEVM or Elysium pays per request without a key or an account." },
            ]}
          />
        </div>
      </Section>

      <Section band id="rest">
        <div className="wrap grid gap-12 lg:grid-cols-12">
          <div className="flex flex-col gap-6 lg:col-span-4">
            <Heading>Quote, run, poll.</Heading>
            <Lead>Create a key after you sign in with your wallet. Keys start with gpk_, can be revoked at any time, and can carry a daily spend cap.</Lead>
          </div>
          <div className="flex flex-col gap-6 lg:col-span-8">
            <Code code={REST} file="quickstart.sh" lang="curl" />
            <div className="overflow-x-auto rounded-[4px] border border-seam" data-reveal>
              <table className="w-full min-w-[620px] border-collapse text-left">
                <thead>
                  <tr className="bg-slate-2">
                    <th scope="col" className="label px-4 py-3 font-normal">Method</th>
                    <th scope="col" className="label px-4 py-3 font-normal">Path</th>
                    <th scope="col" className="label px-4 py-3 font-normal">What it does</th>
                    <th scope="col" className="label px-4 py-3 font-normal">Auth</th>
                  </tr>
                </thead>
                <tbody>
                  {ENDPOINTS.map(([m, p, d, a]) => (
                    <tr key={m + p} className="border-t border-seam">
                      <td className={`px-4 py-3 font-mono text-[12px] ${m === "GET" ? "text-verdigris" : m === "POST" ? "text-aqua" : "text-cinnabar"}`}>{m}</td>
                      <td className="px-4 py-3 font-mono text-[13px] text-marble">{p}</td>
                      <td className="px-4 py-3 text-[14px] text-marble-2">{d}</td>
                      <td className="px-4 py-3 font-mono text-[11.5px] uppercase tracking-[0.1em] text-marble-3">{a}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </Section>

      <Section id="mcp">
        <div className="wrap grid gap-12 lg:grid-cols-12">
          <div className="flex flex-col gap-6 lg:col-span-4">
            <Heading>
              Hand the forge to your <em>agent</em>.
            </Heading>
            <Lead>The MCP server gives coding agents tools to quote, generate, fetch jobs and rent GPUs. The skill file teaches them the rules: quote first, ask before spending, never print the key.</Lead>
            <ul className="flex flex-wrap gap-2 pt-2">
              {["get_account", "list_models", "estimate_price", "generate", "get_job", "list_jobs", "get_receipt", "rent_gpu", "stop_gpu"].map((t) => (
                <li key={t} className="rounded-[2px] border border-seam bg-slate px-2 py-1 font-mono text-[12px] text-marble-2">
                  {t}
                </li>
              ))}
            </ul>
          </div>
          <div className="flex flex-col gap-6 lg:col-span-8">
            <Code code={MCP} file="terminal" lang="claude code" />
            <Code code={MCP_JSON} file="mcp.json" lang="any MCP client" />
            <Code code={`curl -s ${API_URL}/skill.md > .claude/skills/${BRAND.name.toLowerCase()}/SKILL.md`} file="skill" lang="agent skill" />
          </div>
        </div>
      </Section>

      <Section band id="x402">
        <div className="wrap flex flex-col gap-12">
          <div className="grid gap-6 lg:grid-cols-12">
            <div className="flex flex-col gap-6 lg:col-span-7">
              <Heading>
                Agents that pay their <em>own</em> way.
              </Heading>
            </div>
            <Lead className="lg:col-span-5 lg:self-end">HTTP 402 finally does what it was named for. Any wallet with USDC on HyperEVM or Elysium can buy an output in one round trip, and our relayer pays the gas.</Lead>
          </div>
          <X402Flow />
          <div className="grid gap-8 lg:grid-cols-[1.4fr_1fr]">
            <Code code={X402_SAMPLE} file="agent.ts" lang="typescript" />
            <div className="flex flex-col gap-5">
              <Label>Safety, built in</Label>
              <ul className="flex flex-col gap-4 text-[14.5px] leading-relaxed text-marble-2">
                {[
                  "The authorization is for the exact price, to our treasury only, and expires within the hour.",
                  "Each nonce is paid once per network; a replay is refused before any chain call.",
                  "The transaction hash is stored before broadcast, so a retry never pays twice.",
                  "A 409 means the transfer is still confirming. Wait and poll, do not sign again.",
                  "A failed job is refunded as credit to the paying wallet.",
                ].map((t) => (
                  <li key={t} className="flex gap-3">
                    <span className="mt-[9px] size-1 shrink-0 bg-bronze" />
                    {t}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      </Section>

      <Section id="errors">
        <div className="wrap grid gap-12 lg:grid-cols-12">
          <div className="flex flex-col gap-6 lg:col-span-4">
            <Heading>Errors that say what to do.</Heading>
          </div>
          <dl className="grid gap-px overflow-hidden rounded-[4px] border border-seam bg-seam sm:grid-cols-2 lg:col-span-8">
            {ERRORS.map(([c, d]) => (
              <div key={c} className="flex items-baseline gap-5 bg-obsidian px-5 py-4">
                <dt className={`font-mono text-[15px] ${c.startsWith("4") ? "text-ochre" : "text-cinnabar"}`}>{c}</dt>
                <dd className="text-[14.5px] text-marble-2">{d}</dd>
              </div>
            ))}
          </dl>
        </div>
      </Section>
    </>
  );
}
