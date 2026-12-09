/**
 * Pay for one output with x402 from your own wallet, like an agent would.
 *
 *   npx tsx scripts/x402-pay.ts [hyperevm|elysium] [prompt]
 *
 * The private key is asked for with hidden input (or read from PAYER_KEY). It never leaves this
 * computer: only the signed payment is sent. The wallet needs USDC on the chosen network; no gas.
 */
import { createPublicClient, http, parseAbi, toHex, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { writeFile } from "node:fs/promises";
import * as readline from "node:readline";

const API = process.env.GPU_API ?? "https://gpu-api.2-24-205-219.sslip.io";
const NETS = {
  hyperevm: { network: "eip155:999", rpc: "https://rpc.hyperliquid.xyz/evm", name: "HyperEVM" },
  elysium: { network: "eip155:99901", rpc: "https://rpc.elysium.kinetiq.xyz", name: "Elysium" },
} as const;
const which = (process.argv[2] ?? "hyperevm").toLowerCase() as keyof typeof NETS;
if (!NETS[which]) throw new Error("network must be hyperevm or elysium");
const net = NETS[which];
const prompt = process.argv.slice(3).join(" ") || "a lighthouse on a cliff at dusk, photo";

function ask(q: string, hidden = false): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  if (hidden) (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = (s) => s.includes(q) && process.stdout.write(q);
  return new Promise((res) =>
    rl.question(q, (a) => {
      rl.close();
      if (hidden) process.stdout.write("\n");
      res(a.trim());
    }),
  );
}

let key = process.env.PAYER_KEY ?? (await ask("Payer private key (hidden): ", true));
if (!key.startsWith("0x")) key = `0x${key}`;
if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error("that is not a 32-byte private key");
const account = privateKeyToAccount(key as Hex);
key = "";

const body = JSON.stringify({ model: "z-image-turbo", input: { prompt } });
const post = (headers: Record<string, string> = {}) => fetch(`${API}/x402/generate`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body });

const first = await post();
if (first.status !== 402) throw new Error(`expected 402, got ${first.status}: ${await first.text()}`);
const { accepts } = (await first.json()) as { accepts: any[] };
const req = accepts.find((a) => a.network === net.network);
if (!req) throw new Error(`${net.name} is not offered right now`);

const pub = createPublicClient({ transport: http(net.rpc) });
const bal = await pub.readContract({ address: req.asset, abi: parseAbi(["function balanceOf(address) view returns (uint256)"]), functionName: "balanceOf", args: [account.address] });
const value = BigInt(req.maxAmountRequired);
console.log(`Payer  ${account.address}`);
console.log(`Pays   ${Number(value) / 1e6} USDC on ${net.name} to ${req.payTo}`);
console.log(`Has    ${Number(bal) / 1e6} USDC on ${net.name}`);
if (bal < value) throw new Error("not enough USDC on this network");
if ((await ask("Pay? (y/n) ")).toLowerCase() !== "y") process.exit(0);

const now = Math.floor(Date.now() / 1000);
let payload: unknown;
if (req.scheme === "exact") {
  const authorization = {
    from: account.address,
    to: req.payTo as Address,
    value,
    validAfter: BigInt(now - 600),
    validBefore: BigInt(now + req.maxTimeoutSeconds),
    nonce: toHex(crypto.getRandomValues(new Uint8Array(32))),
  };
  const signature = await account.signTypedData({
    domain: { name: req.extra.name, version: req.extra.version, chainId: Number(net.network.split(":")[1]), verifyingContract: req.asset },
    types: {
      TransferWithAuthorization: [
        { name: "from", type: "address" },
        { name: "to", type: "address" },
        { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" },
        { name: "validBefore", type: "uint256" },
        { name: "nonce", type: "bytes32" },
      ],
    },
    primaryType: "TransferWithAuthorization",
    message: authorization,
  });
  payload = { signature, authorization: { ...authorization, value: String(value), validAfter: String(authorization.validAfter), validBefore: String(authorization.validBefore) } };
} else {
  const nonce = await pub.readContract({ address: req.asset, abi: parseAbi(["function nonces(address) view returns (uint256)"]), functionName: "nonces", args: [account.address] });
  const deadline = BigInt(now + 600);
  const signature = await account.signTypedData({
    domain: req.extra.domain,
    types: {
      Permit: [
        { name: "owner", type: "address" },
        { name: "spender", type: "address" },
        { name: "value", type: "uint256" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
      ],
    },
    primaryType: "Permit",
    message: { owner: account.address, spender: req.extra.spender, value, nonce, deadline },
  });
  payload = { owner: account.address, value: String(value), nonce: String(nonce), deadline: String(deadline), signature };
}
const payment = Buffer.from(JSON.stringify({ x402Version: 1, scheme: req.scheme, network: req.network, payload })).toString("base64");

const paid = await post({ "x-payment": payment });
const job = (await paid.json()) as any;
if (paid.status !== 202) throw new Error(`payment refused (${paid.status}): ${job.error}`);
const receipt = JSON.parse(Buffer.from(paid.headers.get("x-payment-response")!, "base64").toString());
console.log(`Paid   tx ${receipt.transaction} on ${receipt.network}`);
console.log(`Job    ${job.id}`);

let j = job;
for (let i = 0; i < 120 && !["done", "failed"].includes(j.status); i++) {
  await new Promise((r) => setTimeout(r, 5000));
  j = await (await fetch(job.poll)).json();
  process.stdout.write(`\r       ${j.status}…   `);
}
console.log();
if (j.status !== "done") throw new Error(`job ${j.status}: ${j.error ?? ""} (the payment stays as credits on ${account.address})`);
const url = j.files?.[0]?.url;
if (url) {
  const out = `x402-${job.id.slice(2, 10)}.png`;
  await writeFile(out, Buffer.from(await (await fetch(url)).arrayBuffer()));
  console.log(`Saved  ${out}`);
} else console.log(JSON.stringify(j, null, 2));
