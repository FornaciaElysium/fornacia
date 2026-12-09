import { BRAND } from "../lib/brand";
import { API_URL } from "../lib/config";
import { KIND_LABEL, MODEL_META, useModels } from "../lib/data";
import { toRoman } from "../lib/motion";
import { Dither } from "../components/Dither";
import { PageHero, ProblemAnswer } from "../components/PageHero";
import { Button, Chip, Code, Heading, Label, Lead, Plate, Section } from "../components/ui";
import { QuoteDemo } from "../components/blocks";

export default function Models() {
  const models = useModels();
  return (
    <>
      <PageHero
        title={
          <>
            Five open models. <em>One</em> price list.
          </>
        }
        lead="Image, video, 3D and voice from open-weight models you can read the license of. Each output has one price, quoted before it runs and refunded if it fails."
        aside={
          <Plate caption={<span>Fig. II · Manus, forged on {BRAND.name}</span>}>
            <Dither src="/art/hand1.webp" warm heat zoom={1.55} className="aspect-square w-full" focusY={0.55} label="A marble hand holding a glowing chip, rendered as dots" />
          </Plate>
        }
      >
        <div className="flex flex-wrap gap-3">
          <Button to="/app" arrow>
            Try a model
          </Button>
          <Button href={`${API_URL}/v1/models`} kind="secondary">
            GET /v1/models
          </Button>
        </div>
      </PageHero>

      <Section>
        <div className="wrap flex flex-col gap-12">
          <div className="flex flex-col gap-6">
            <Heading className="max-w-[20ch]">
              Closed models move under your <em>feet</em>.
            </Heading>
          </div>
          <ProblemAnswer
            items={[
              { problem: "Closed APIs retrain, filter and reprice a model overnight. The prompt that worked last week now gives a different picture.", answer: "We run fixed open-weight versions. The same model id gives you the same model until we announce a new id next to it." },
              { problem: "Licenses buried in terms of service leave commercial use unclear.", answer: "Every model lists its license (Apache-2.0 or MIT) on the page and in the API. Commercial use is allowed." },
              { problem: "Pricing by credit, step or second makes the cost of one output a guessing game.", answer: "One price per output, in dollars, from POST /v1/quote before anything runs." },
            ]}
          />
        </div>
      </Section>

      <Section band>
        <div className="wrap flex flex-col gap-10">
          <div className="flex flex-col gap-6">
            <Heading>Every model, in full.</Heading>
          </div>
          <div className="flex flex-col gap-6">
            {(models.data ?? []).map((m, i) => {
              const meta = MODEL_META[m.id];
              return (
                <article key={m.id} id={m.id} className="card grid scroll-mt-24 gap-8 p-6 sm:p-8 lg:grid-cols-[1.1fr_1fr]" data-reveal>
                  <div className="flex flex-col gap-5">
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="font-inscription text-[14px] text-bronze">{toRoman(i + 1)}</span>
                      <Chip tone={m.available ? "live" : "soon"}>{m.available ? "Live" : "Warming up"}</Chip>
                      <Chip>{KIND_LABEL[m.kind]}</Chip>
                      {m.freeForHolders && <Chip tone="ember">Free for holders</Chip>}
                    </div>
                    <h3 className="font-display text-[36px] leading-none text-marble">{m.title}</h3>
                    <p className="max-w-[52ch] text-[15.5px] leading-relaxed text-marble-2">{meta?.blurb}</p>
                    <dl className="grid grid-cols-2 gap-x-6 gap-y-4 border-t border-seam pt-5 sm:grid-cols-4">
                      {[
                        ["Price", meta?.price],
                        ["Input", meta?.input],
                        ["Output", meta?.output],
                        ["Weights", `${meta?.maker} · ${m.license}`],
                      ].map(([k, v]) => (
                        <div key={k} className="flex flex-col gap-1.5">
                          <dt className="label">{k}</dt>
                          <dd className="text-[13.5px] leading-snug text-marble">{v}</dd>
                        </div>
                      ))}
                    </dl>
                    <div className="flex flex-wrap gap-3 pt-1">
                      <Button to={`/app?model=${m.id}`} arrow className="h-10">
                        Forge with {m.title.split(" ")[0]}
                      </Button>
                    </div>
                  </div>
                  <Code
                    file={`${m.id}.sh`}
                    lang="curl"
                    code={`curl -s ${API_URL}/v1/generate \\
  -H "authorization: Bearer $GPU_API_KEY" \\
  -H 'content-type: application/json' \\
  -d '${JSON.stringify({ model: m.id, input: sampleInput(m.id) })}'`}
                  />
                </article>
              );
            })}
            {!models.data && Array.from({ length: 3 }, (_, i) => <div key={i} className="card h-72 animate-pulse" />)}
          </div>
        </div>
      </Section>

      <Section>
        <div className="wrap flex flex-col gap-10">
          <div className="grid gap-6 lg:grid-cols-12">
            <div className="flex flex-col gap-6 lg:col-span-7">
              <Heading>
                Weigh it <em>before</em> you strike.
              </Heading>
            </div>
            <Lead className="lg:col-span-5 lg:self-end">The same quote endpoint your code uses. Change the size, the length or the script and the price follows.</Lead>
          </div>
          <QuoteDemo />
          <div className="flex flex-wrap items-center gap-3">
            <Label>Missing a model?</Label>
            <span className="text-[14.5px] text-marble-2">New furnaces are lit where the ledger shows demand. More open models and longer video are next.</span>
          </div>
        </div>
      </Section>
    </>
  );
}

function sampleInput(id: string) {
  switch (id) {
    case "flux-schnell":
      return { prompt: "a bronze legionary helmet, studio light", width: 1024, height: 1024 };
    case "z-image-turbo":
      return { prompt: "a marble atrium at dawn", aspect: "16:9" };
    case "wan-video-small":
      return { prompt: "embers rising from a forge", seconds: 5 };
    case "trellis-3d":
      return { imageUrl: "https://…/helmet.png" };
    default:
      return { text: "Ave. The forge is lit." };
  }
}
