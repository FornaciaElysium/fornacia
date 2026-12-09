import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { usd } from "../../lib/api";
import { AppShell, useMe } from "../../components/AppShell";
import { CopyButton, Label } from "../../components/ui";
import { GpuCard } from "./Utility";

const KEYGEN = "ssh-keygen -t ed25519";
const SHOW_KEY = "cat ~/.ssh/id_ed25519.pub";

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-4">
      <span className="flex size-7 shrink-0 items-center justify-center rounded-full border border-seam font-mono text-[12.5px] text-aqua">{n}</span>
      <div className="flex min-w-0 flex-col gap-2">
        <span className="text-[15px] text-marble">{title}</span>
        <div className="flex flex-col gap-2 text-[13.5px] leading-relaxed text-marble-2">{children}</div>
      </div>
    </li>
  );
}

function Cmd({ text }: { text: string }) {
  return (
    <span className="flex items-center gap-2 rounded-[4px] border border-seam bg-basalt px-3 py-2">
      <code className="flex-1 break-all font-mono text-[12.5px] text-marble">{text}</code>
      <CopyButton text={text} />
    </span>
  );
}

function RentGpus() {
  const me = useMe();
  const m = me.data;
  return (
    <div className="wrap-wide flex flex-col gap-8 py-10 lg:py-12">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-2">
          <h1 className="display text-[40px] text-marble">Rent a GPU</h1>
          <p className="max-w-[62ch] text-[15px] leading-relaxed text-marble-2">
            Your own machine with PyTorch, Jupyter and SSH. Train, fine-tune or serve a model; pay per minute from your credit and stop it whenever you like.
          </p>
        </div>
        <div className="flex flex-col items-end gap-1">
          <span className="label">Credit</span>
          <span className="font-display text-[32px] font-semibold leading-none text-marble">{m ? usd(m.balanceUsd, 2) : "—"}</span>
          <Link to="/app/account" className="text-[13px] text-aqua hover:underline">
            Top up
          </Link>
        </div>
      </div>

      <GpuCard />

      <section className="card flex flex-col gap-5 p-6 sm:p-7">
        <Label>How to connect</Label>
        <ol className="flex flex-col gap-6">
          <Step n={1} title="Make an SSH key (once)">
            <p>On your computer, in a terminal (macOS, Linux or Windows PowerShell):</p>
            <Cmd text={KEYGEN} />
            <p>Then print the public half and paste it in the field above. Never share the file without .pub.</p>
            <Cmd text={SHOW_KEY} />
          </Step>
          <Step n={2} title="Pick a GPU and start it">
            <p>
              Choose a card with a free machine. Starting takes one to three minutes. Free machines change every few minutes; the list refreshes by itself, so a sold-out card often comes back soon.
            </p>
          </Step>
          <Step n={3} title="Connect">
            <p>When the machine shows running, copy its SSH command into your terminal, or open Jupyter in the browser with the password shown on the card.</p>
          </Step>
          <Step n={4} title="Stop it when you are done">
            <p>Billing ends the minute you stop. The disk is deleted with the machine, so copy your results off first. It also stops by itself when your credit runs out.</p>
          </Step>
        </ol>
      </section>
    </div>
  );
}

export default function Rent() {
  return (
    <AppShell>
      <RentGpus />
    </AppShell>
  );
}
