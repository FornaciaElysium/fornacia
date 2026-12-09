/**
 * End-to-end smoke test against a running gateway.
 *   tsx scripts/smoke.ts login <baseUrl> <stateFile>      -> signs in with a fresh wallet
 *   tsx scripts/smoke.ts generate <baseUrl> <stateFile> <model> <inputJson>
 *   tsx scripts/smoke.ts watch <baseUrl> <stateFile> <jobId>   -> resumes waiting on a submitted job
 */
import { readFileSync, writeFileSync } from "node:fs";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createSiweMessage } from "viem/siwe";

const [mode, base, stateFile, model, inputJson] = process.argv.slice(2);

async function api(path: string, init: RequestInit & { token?: string } = {}) {
  const opts = {
    ...init,
    headers: { "content-type": "application/json", ...(init.token ? { authorization: `Bearer ${init.token}` } : {}) },
  };
  // Polls (GET) retry through short network drops; a POST is sent once, so a job is never submitted twice.
  let res: Response;
  for (let attempt = 1; ; attempt++) {
    try {
      res = await fetch(base + path, opts);
      break;
    } catch (e) {
      if ((init.method ?? "GET") !== "GET" || attempt >= 10) throw e;
      await new Promise((r) => setTimeout(r, 3000 * attempt));
    }
  }
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

if (mode === "login") {
  const account = privateKeyToAccount(generatePrivateKey());
  const n = (await api("/v1/auth/nonce", { method: "POST" })).body;
  const message = createSiweMessage({
    address: account.address,
    chainId: n.chainId,
    domain: n.domain,
    nonce: n.nonce,
    uri: `http://${n.domain}`,
    version: "1",
    statement: n.statement,
  });
  const v = await api("/v1/auth/verify", { method: "POST", body: JSON.stringify({ message, signature: await account.signMessage({ message }) }) });
  if (v.status !== 200) throw new Error(`login failed: ${JSON.stringify(v.body)}`);
  writeFileSync(stateFile!, JSON.stringify({ token: v.body.token, wallet: v.body.wallet }));
  console.log(`logged in as ${v.body.wallet}`);
} else if (mode === "generate" || mode === "watch") {
  const { token } = JSON.parse(readFileSync(stateFile!, "utf8"));
  const before = (await api("/v1/me", { token })).body;
  console.log(`balance before: $${before.balanceUsd} | tier: ${before.tier.tier}`);
  const t0 = Date.now();
  // watch: the 4th argument is the id of a job already submitted
  let job =
    mode === "watch"
      ? (await api(`/v1/jobs/${model}`, { token })).body
      : (await api("/v1/generate", { method: "POST", token, body: JSON.stringify({ model, input: JSON.parse(inputJson!), useFree: false }) })).body;
  console.log(`job ${job.id ?? JSON.stringify(job)} status=${job.status} cost=$${(Number(job.costMicro) / 1e6).toFixed(4)}`);
  while (job.status === "queued" || job.status === "running") {
    await new Promise((r) => setTimeout(r, 3000));
    job = (await api(`/v1/jobs/${job.id}`, { token })).body;
  }
  console.log(`final: ${job.status} after ${((Date.now() - t0) / 1000).toFixed(1)}s | error: ${job.error} | output: ${JSON.stringify(job.output)}`);
  for (const f of job.files ?? []) {
    const res = await fetch(f.url); // signed link: no login needed
    const data = Buffer.from(await res.arrayBuffer());
    const file = stateFile!.replace(/\.json$/, `-${f.name}`);
    writeFileSync(file, data);
    console.log(`file ${f.name}: HTTP ${res.status} ${res.headers.get("content-type")} ${Math.round(data.length / 1024)} KB -> ${file}`);
  }
  const after = (await api("/v1/me", { token })).body;
  console.log(`balance after: $${after.balanceUsd}`);
}
