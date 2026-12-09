import { brand } from "./brand.ts";
import { models } from "./models.ts";

/** skill.md: what a coding agent needs to use this API safely. Served at /skill.md. */
export function skillMarkdown(origin: string): string {
  const list = models.map((m) => `- \`${m.id}\` (${m.kind}): ${m.title}`).join("\n");
  return `---
name: ${brand.name.toLowerCase()}-gpu
description: Generate images, video, 3D models and speech on GPUs, or rent a GPU by the second, paid from the user's ${brand.name} credits on Elysium. Use when the user asks for generated media or GPU compute.
---

# ${brand.name} GPU

Base URL: \`${origin}\`. Every call that costs money needs an API key (\`${brand.apiKeyPrefix}…\`), created by
the user in their dashboard after signing in with their wallet. The key may carry a daily spend cap.

## Rules for agents

1. Never ask for, print, log or commit the API key. Read it from the \`GPU_API_KEY\` environment variable.
2. Before each paid call, get the price (\`POST /v1/quote\` or the \`estimate_price\` tool) and ask the
   user unless they already approved that amount. Always ask before renting a GPU.
3. Stop rented GPUs as soon as the work is done (\`DELETE /v1/pods/:id\` or \`stop_gpu\`).
4. Failed jobs are refunded automatically; do not retry a failed job more than once without asking.
5. Result links expire. Download the files the user wants to keep.

## MCP

Streamable HTTP at \`${origin}/mcp\` with header \`Authorization: Bearer $GPU_API_KEY\`.

\`\`\`sh
claude mcp add --transport http gpu ${origin}/mcp --header "Authorization: Bearer $GPU_API_KEY"
\`\`\`

Tools: \`get_account\`, \`list_models\`, \`estimate_price\`, \`generate\`, \`get_job\`, \`list_jobs\`,
\`get_receipt\`, \`list_characters\` (use a ready one in z-image-turbo with input \`character\`), and while GPU rental is open \`list_gpus\`, \`rent_gpu\`, \`get_gpu\`, \`stop_gpu\`.

## REST

\`\`\`sh
# price first (free, no key needed)
curl -s ${origin}/v1/quote -H 'content-type: application/json' \\
  -d '{"model":"z-image-turbo","input":{"prompt":"a lighthouse at dusk"}}'

# then run it
curl -s ${origin}/v1/generate -H "authorization: Bearer $GPU_API_KEY" -H 'content-type: application/json' \\
  -d '{"model":"z-image-turbo","input":{"prompt":"a lighthouse at dusk"}}'

# poll until status is "done" or "failed"; files[].url are signed download links
curl -s ${origin}/v1/jobs/<id> -H "authorization: Bearer $GPU_API_KEY"
\`\`\`

\`GET /v1/models\` lists every model with the JSON Schema of its input. The full API is described at
\`${origin}/v1/openapi.json\`.

Errors: 400 bad input, 401 bad key, 402 not enough credits (top up first), 429 rate, concurrency or
key spend cap, 503 model not available yet.

## x402: pay per request without an account

When \`GET ${origin}/x402\` says \`enabled: true\`, an agent with USDC can pay per output, without an
account and without gas. The 402 response lists one option per network in \`accepts\`:

- **HyperEVM** (\`eip155:999\`, scheme \`exact\`): the standard x402 EVM scheme. Sign an EIP-3009
  \`TransferWithAuthorization\` to \`payTo\` for exactly \`maxAmountRequired\`; the EIP-712 domain is
  \`{ name: extra.name, version: extra.version, chainId: 999, verifyingContract: asset }\`.
- **Elysium** (\`eip155:99901\`, scheme \`permit\`): Elysium's USDC has no EIP-3009, so sign an
  EIP-2612 permit for \`extra.spender\` with the domain in \`extra.domain\`.

Either way our relayer submits the transaction and pays the gas; the USDC goes straight to \`payTo\`.
Ask the user before paying, as with any spend.

\`\`\`ts
import { createPublicClient, http, parseAbi, toHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
const account = privateKeyToAccount(process.env.AGENT_KEY as \`0x\${string}\`);
const body = JSON.stringify({ model: "z-image-turbo", input: { prompt: "a lighthouse at dusk" } });
const post = (headers = {}) => fetch("${origin}/x402/generate", { method: "POST", headers: { "content-type": "application/json", ...headers }, body });
const { accepts } = await (await post()).json(); // status 402
const now = Math.floor(Date.now() / 1000);
let payload, req;

if ((req = accepts.find((a) => a.network === "eip155:999"))) {
  // HyperEVM: EIP-3009
  const authorization = { from: account.address, to: req.payTo, value: BigInt(req.maxAmountRequired),
    validAfter: BigInt(now - 600), validBefore: BigInt(now + req.maxTimeoutSeconds), nonce: toHex(crypto.getRandomValues(new Uint8Array(32))) };
  const signature = await account.signTypedData({
    domain: { name: req.extra.name, version: req.extra.version, chainId: 999, verifyingContract: req.asset },
    types: { TransferWithAuthorization: [{ name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
      { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" }] },
    primaryType: "TransferWithAuthorization", message: authorization,
  });
  payload = { signature, authorization: { ...authorization, value: String(authorization.value),
    validAfter: String(authorization.validAfter), validBefore: String(authorization.validBefore) } };
} else {
  // Elysium: EIP-2612 permit for the relayer
  req = accepts.find((a) => a.network === "eip155:99901");
  const pub = createPublicClient({ transport: http("https://rpc.elysium.kinetiq.xyz") });
  const nonce = await pub.readContract({ address: req.asset, abi: parseAbi(["function nonces(address) view returns (uint256)"]), functionName: "nonces", args: [account.address] });
  const deadline = BigInt(now + 600);
  const value = BigInt(req.maxAmountRequired);
  const signature = await account.signTypedData({
    domain: req.extra.domain,
    types: { Permit: [{ name: "owner", type: "address" }, { name: "spender", type: "address" }, { name: "value", type: "uint256" }, { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" }] },
    primaryType: "Permit",
    message: { owner: account.address, spender: req.extra.spender, value, nonce, deadline },
  });
  payload = { owner: account.address, value: String(value), nonce: String(nonce), deadline: String(deadline), signature };
}
const payment = btoa(JSON.stringify({ x402Version: 1, scheme: req.scheme, network: req.network, payload }));
const job = await (await post({ "x-payment": payment })).json();
// poll job.poll until status is "done"; files[].url are download links
\`\`\`

A 409 that says the transfer "is still confirming" means the payment was sent: do not pay again.

If a paid job fails, the amount stays as credits on the paying wallet (sign in with it to use them).

## Models

${list}
`;
}
