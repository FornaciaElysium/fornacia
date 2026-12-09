import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { PageHero } from "../components/PageHero";
import { Section } from "../components/ui";
import { BRAND } from "../lib/brand";

const EFFECTIVE = "9 December 2026";

type Clause = { h: string; body: ReactNode };

function Doc({ clauses }: { clauses: Clause[] }) {
  return (
    <Section>
      <div className="wrap grid max-w-[1080px] gap-12 lg:grid-cols-[220px_1fr]">
        <nav aria-label="Sections" className="hidden lg:block">
          <ol className="sticky top-28 flex flex-col gap-2.5 font-mono text-[12px] uppercase tracking-[0.1em] text-marble-3">
            {clauses.map((c, i) => (
              <li key={c.h}>
                <a href={`#c${i + 1}`} className="transition-colors hover:text-marble">
                  <span className="text-bronze">{toRoman(i + 1)}</span> · {c.h}
                </a>
              </li>
            ))}
          </ol>
        </nav>
        <div className="flex flex-col gap-12">
          {clauses.map((c, i) => (
            <section key={c.h} id={`c${i + 1}`} className="scroll-mt-28 border-t border-seam pt-8">
              <h2 className="mb-5 flex items-baseline gap-4 font-inscription text-[22px] font-semibold tracking-[0.04em] text-marble sm:text-[26px]">
                <span className="font-mono text-[13px] tracking-[0.12em] text-bronze">{toRoman(i + 1)}</span>
                {c.h}
              </h2>
              <div className="flex max-w-[68ch] flex-col gap-4 text-[16px] leading-[1.7] text-marble-2 [&_a]:text-aqua [&_a]:underline-offset-4 hover:[&_a]:underline [&_li]:pl-1 [&_strong]:font-medium [&_strong]:text-marble [&_ul]:flex [&_ul]:list-['–__'] [&_ul]:flex-col [&_ul]:gap-2 [&_ul]:pl-5">
                {c.body}
              </div>
            </section>
          ))}
          <p className="border-t border-seam pt-8 font-mono text-[12.5px] leading-relaxed text-marble-3">
            Effective {EFFECTIVE}. When this page changes, the date above changes with it. Questions:{" "}
            <a href={BRAND.x} target="_blank" rel="noreferrer" className="text-aqua hover:underline">
              @{BRAND.x.split("/").pop()} on X
            </a>
            .
          </p>
        </div>
      </div>
    </Section>
  );
}

const toRoman = (n: number) =>
  [
    [10, "X"],
    [9, "IX"],
    [5, "V"],
    [4, "IV"],
    [1, "I"],
  ].reduce((s, [v, r]) => {
    let out = s;
    while (n >= (v as number)) {
      out += r;
      n -= v as number;
    }
    return out;
  }, "");

const TERMS: Clause[] = [
  {
    h: "The service",
    body: (
      <>
        <p>
          {BRAND.name} runs open AI models and rents GPUs, and charges per output. You pay from prepaid credits, or per call over x402. Usage is settled on
          the Elysium chain. The compute itself runs on third-party GPU providers that we choose and may change.
        </p>
        <p>
          The service is in an early stage. Models, prices, limits and features change, and some parts are marked as not yet live. We show a price before
          every paid job; that quote is what you are charged.
        </p>
      </>
    ),
  },
  {
    h: "Your wallet",
    body: (
      <>
        <p>
          You sign in by signing a message with your wallet. We never hold your keys and cannot recover a wallet, reverse a transaction or move funds on your
          behalf. Keeping your wallet and API keys safe is up to you; anything done with them is treated as done by you.
        </p>
        <p>
          You must be old enough to enter a binding agreement where you live, you must not be a sanctioned person or in a sanctioned place, and you are
          responsible for following the laws that apply to you.
        </p>
      </>
    ),
  },
  {
    h: "Credits and payments",
    body: (
      <>
        <ul>
          <li>Deposits are made onchain to the credits contract and become a credit balance valued in US dollars at the time of deposit.</li>
          <li>
            <strong>Credits are for compute only.</strong> They cannot be withdrawn, transferred to another account or exchanged back into tokens or cash.
          </li>
          <li>Onchain transactions are final. Check the address, chain and amount before you confirm.</li>
          <li>x402 payments pay for a single request and are settled when that request is answered.</li>
          <li>Free allowances, tiers and perks are limited, may change and have no cash value.</li>
        </ul>
      </>
    ),
  },
  {
    h: "Failed jobs",
    body: (
      <p>
        If a job fails on our side or the provider's, or cannot run with the input you gave, its charge is returned to your credit balance automatically. A
        job that finished as requested is not refunded because you dislike the result.
      </p>
    ),
  },
  {
    h: "Acceptable use",
    body: (
      <>
        <p>Do not use {BRAND.name} to:</p>
        <ul>
          <li>make or share sexual content involving minors, or content that is illegal where you or we are;</li>
          <li>infringe others' rights, impersonate real people to deceive, or harass anyone;</li>
          <li>
            make sexual or intimate images of a real person, or train or use a character of a real person without their permission (a character of
            yourself is fine);
          </li>
          <li>build malware, attack systems, or probe, overload or work around our limits and billing;</li>
          <li>resell access in a way that hides who is running the jobs.</li>
        </ul>
        <p>We may refuse or stop a job, revoke API keys or close access when we believe these terms are broken. Unused credits of an account closed for abuse may be forfeited.</p>
      </>
    ),
  },
  {
    h: "Inputs and outputs",
    body: (
      <>
        <p>
          Between you and us, your inputs and outputs are yours. You let us process them only to run your jobs, deliver results and keep the service working.
          Result files are deleted 30 days after a job finishes.
        </p>
        <p>
          Characters: the pictures you add to train one are kept only until training succeeds (or 7 days for a draft you never train or a training that failed), then deleted. The
          trained character stays until you delete it, and only you can use it. Deleting it deletes its files from our servers at once; a GPU
          worker that recently drew with it may keep a cached copy until that worker shuts down, and never uses it for anyone else.
        </p>
        <p>
          Each model comes with its own licence, listed next to it. Following that licence, and checking that an output is fit for your use, is up to
          you. AI output can be wrong.
        </p>
      </>
    ),
  },
  {
    h: `$${BRAND.ticker}`,
    body: (
      <>
        <p>
          ${BRAND.ticker} is a utility token for paying for compute on {BRAND.name}. It is not a share, a deposit or an investment, and nothing on this site is
          financial advice or a promise of value, income or return.
        </p>
        <p>
          Holder features (fee sharing, staking, burns) run on smart contracts that have <strong>not been audited</strong>. They may change, pause or stop,
          and they may not be available where you live. Tokens can lose all their value. Only use what you can afford to lose.
        </p>
      </>
    ),
  },
  {
    h: "No warranty",
    body: (
      <p>
        The service is provided as is and as available. We do not promise that it will be uninterrupted, error-free or fit for a particular purpose, or that
        a given model or GPU will stay available.
      </p>
    ),
  },
  {
    h: "Liability",
    body: (
      <p>
        As far as the law allows, we are not liable for indirect or consequential losses, lost profits or lost data, and our total liability for any claim is
        limited to what you paid us for compute in the 30 days before it. Nothing here limits liability that cannot be limited by law.
      </p>
    ),
  },
  {
    h: "Changes",
    body: (
      <p>
        We may change these terms. The effective date at the bottom tells you which version applies; using the service after a change means you accept it. Our{" "}
        <Link to="/privacy">privacy notice</Link> explains what we store.
      </p>
    ),
  },
];

const PRIVACY: Clause[] = [
  {
    h: "In short",
    body: (
      <p>
        You sign in with a wallet, so we never ask for your name, email or phone. We do not use tracking cookies, analytics or ads. We store what we need to
        run jobs and keep accounts, and payments on a public chain are public by nature.
      </p>
    ),
  },
  {
    h: "What we store",
    body: (
      <ul>
        <li>
          <strong>Your wallet address</strong> and a deposit tag that links onchain deposits to your account.
        </li>
        <li>
          <strong>Balances and a ledger</strong> of deposits, charges and refunds.
        </li>
        <li>
          <strong>Jobs:</strong> the model, your inputs, the outputs, status, cost and times.
        </li>
        <li>
          <strong>Characters:</strong> the name, the pictures you add (until training succeeds, or 7 days for an untrained draft) and the trained model, until
          you delete it.
        </li>
        <li>
          <strong>Gallery:</strong> the outputs you share, your likes and your reports with their reasons.
        </li>
        <li>
          <strong>API keys</strong> as one-way hashes, with a short prefix and the label you gave them.
        </li>
        <li>
          <strong>Sign-in sessions</strong> as hashes; they expire after 7 days. Sign-in challenges expire within minutes.
        </li>
      </ul>
    ),
  },
  {
    h: "What is public",
    body: (
      <>
        <p>
          Deposits, x402 payments and token transfers are transactions on public chains, visible to anyone with your address. Our public ledger shows
          totals, not accounts.
        </p>
        <p>
          Each hour we publish one Merkle root of the jobs billed in that hour. Only the root goes onchain; the receipt behind it (job id, wallet, model, units,
          cost, finish time) is shown only to its owner, who can use it to prove the charge.
        </p>
        <p>
          Outputs you share in the gallery are public, with your wallet address and, if you chose to show it, the prompt, until you take them down. Characters
          are never public.
        </p>
      </>
    ),
  },
  {
    h: "Who else sees data",
    body: (
      <ul>
        <li>GPU providers receive the inputs of your jobs in order to run them, and return the outputs to us.</li>
        <li>Your browser talks to the Elysium RPC to read the chain. If you connect through WalletConnect, its relay passes messages between this site and your wallet app.</li>
        <li>We do not sell data and do not share it for advertising.</li>
      </ul>
    ),
  },
  {
    h: "IP addresses and logs",
    body: (
      <p>
        Your IP address is used in memory to rate-limit requests and is not written to our database. Our web servers may keep standard access logs (address,
        time, path) for a short time to run and secure the service.
      </p>
    ),
  },
  {
    h: "In your browser",
    body: (
      <p>
        We keep your session token, and your wallet library keeps which wallet you connected, in your browser's local storage. Signing out or clearing site
        data removes them. No third-party cookies are set.
      </p>
    ),
  },
  {
    h: "How long we keep it",
    body: (
      <p>
        Result files are deleted 30 days after a job finishes, except those you share in the gallery (kept while they are shown) and trained characters
        (kept until you delete them). Character training pictures go once training succeeds. Account, ledger and job records are kept while the service runs, for accounting and to answer
        disputes. Anything written onchain is permanent and cannot be deleted by anyone.
      </p>
    ),
  },
  {
    h: "Your choices",
    body: (
      <p>
        You can revoke API keys and sign out at any time from your account. To ask what we hold about your wallet, or to have offchain records removed where we
        are not required to keep them, message us and sign with that wallet so we know it is yours.
      </p>
    ),
  },
];

export function Terms() {
  return (
    <>
      <PageHero title={<>Terms of <em>use</em></>} lead={`The rules for using ${BRAND.name}, written plainly. Read them before you deposit.`} />
      <Doc clauses={TERMS} />
    </>
  );
}

export function Privacy() {
  return (
    <>
      <PageHero title={<>Privacy <em>notice</em></>} lead="What we store when you use the forge, what is public onchain, and what we never collect." />
      <Doc clauses={PRIVACY} />
    </>
  );
}
