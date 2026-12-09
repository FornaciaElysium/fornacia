import { z } from "zod";
import { brand } from "./brand.ts";
import { models } from "./models.ts";

/** OpenAPI 3.1 description of the public API, served at /v1/openapi.json. */
export function openApi(origin: string) {
  const json = (schema: object, description = "OK") => ({ description, content: { "application/json": { schema } } });
  const obj = { type: "object" };
  const err = { $ref: "#/components/responses/Error" };
  const secured = [{ bearer: [] }];
  const idParam = (name: string) => ({ name, in: "path", required: true, schema: { type: "string" } });

  // One request shape per model, so clients and agents can validate input before paying.
  const generateBody = {
    oneOf: models.map((m) => ({
      title: m.id,
      type: "object",
      required: ["model", "input"],
      properties: {
        model: { const: m.id },
        input: (() => {
          const { $schema: _drop, ...s } = z.toJSONSchema(m.input, { io: "input" }) as Record<string, unknown>;
          return s;
        })(),
        useFree: { type: "boolean", default: true },
      },
    })),
  };
  const quoteBody = { type: "object", required: ["model", "input"], properties: { model: { type: "string" }, input: obj } };

  const get = (summary: string, extra: Record<string, unknown> = {}) => ({ get: { summary, responses: { 200: json(obj) }, ...extra } });

  return {
    openapi: "3.1.0",
    info: { title: `${brand.name} GPU API`, version: "1.0.0", description: "GPU outputs and rental paid with onchain credits on Elysium." },
    servers: [{ url: origin }],
    components: {
      securitySchemes: { bearer: { type: "http", scheme: "bearer", description: `API key (${brand.apiKeyPrefix}…) or wallet session token` } },
      responses: { Error: json({ type: "object", properties: { error: { type: "string" } } }, "Error") },
    },
    paths: {
      "/v1/health": get("Service status"),
      "/v1/models": get("Models with their input JSON Schema and availability"),
      "/v1/pricing": get("Lowest price of each model and payment bonuses"),
      "/v1/quote": { post: { summary: "Price of one output, without running it", requestBody: { required: true, content: { "application/json": { schema: quoteBody } } }, responses: { 200: json(obj), 400: err, 404: err } } },
      "/v1/tiers": get("Holder tiers in USD and tokens, and their perks"),
      "/v1/stats": get("Public usage: outputs, GPU rental, burns, receipt roots and Earn, with their transactions"),
      "/v1/yield": get("Stake credit: latest daily budget for stakers"),
      "/v1/earn/{wallet}": get("HYPE earned by a wallet and its Merkle proof", { parameters: [idParam("wallet")] }),
      "/v1/capacity": get("Rentable GPUs, prices and availability"),
      "/v1/receipts/job/{id}": get("Onchain receipt proof of one of your jobs", { parameters: [idParam("id")], security: secured }),
      "/v1/auth/nonce": { post: { summary: "Sign-In with Ethereum: get a nonce", responses: { 200: json(obj) } } },
      "/v1/auth/verify": { post: { summary: "Sign-In with Ethereum: exchange the signed message for a session token", requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["message", "signature"], properties: { message: { type: "string" }, signature: { type: "string" } } } } } }, responses: { 200: json(obj), 401: err } } },
      "/v1/me": { get: { summary: "Balance, tier and deposit account", security: secured, responses: { 200: json(obj), 401: err } } },
      "/v1/auth/logout": { post: { summary: "End this session on the server (session only)", security: secured, responses: { 204: { description: "Signed out" }, 401: err } } },
      "/v1/auth/logout-all": { post: { summary: "End every session of this wallet on every device (session only); API keys stay", security: secured, responses: { 200: json(obj), 401: err } } },
      "/v1/keys": {
        get: { summary: "API keys (wallet session only)", security: secured, responses: { 200: json(obj) } },
        post: { summary: "Create an API key (wallet session only); shown once", security: secured, requestBody: { content: { "application/json": { schema: { type: "object", properties: { label: { type: "string" }, dailyCapUsd: { type: "number" } } } } } }, responses: { 201: json(obj) } },
      },
      "/v1/keys/{id}": { delete: { summary: "Revoke an API key", security: secured, parameters: [idParam("id")], responses: { 204: { description: "Revoked" } } } },
      "/v1/generate": {
        post: {
          summary: "Run a model; charged up front and refunded in full if it fails",
          security: secured,
          requestBody: { required: true, content: { "application/json": { schema: generateBody } } },
          responses: { 202: json(obj, "Job created"), 400: err, 402: err, 403: err, 429: err, 503: err },
        },
      },
      "/v1/jobs": { get: { summary: "Latest jobs", security: secured, parameters: [{ name: "limit", in: "query", schema: { type: "integer", maximum: 200 } }], responses: { 200: json(obj) } } },
      "/v1/jobs/{id}": { get: { summary: "Job status, output and signed file links", security: secured, parameters: [idParam("id")], responses: { 200: json(obj), 404: err } } },
      "/v1/pods": {
        get: { summary: "Rented GPUs", security: secured, responses: { 200: json(obj) } },
        post: { summary: "Rent a GPU, billed per second", security: secured, requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["gpu", "sshPublicKey"], properties: { gpu: { type: "string" }, sshPublicKey: { type: "string" }, image: { type: "string" }, diskGb: { type: "integer" } } } } } }, responses: { 201: json(obj), 402: err, 404: err } },
      },
      "/v1/pods/{id}": {
        get: { summary: "One rented GPU", security: secured, parameters: [idParam("id")], responses: { 200: json(obj), 404: err } },
        delete: { summary: "Stop a rented GPU", security: secured, parameters: [idParam("id")], responses: { 200: json(obj), 404: err } },
      },
      "/v1/gallery": get("Shared outputs. sort=top: one week (default this week), most votes first, cursor is an offset; sort=new: newest first, pass `next` back as cursor", {
        parameters: [
          { name: "sort", in: "query", schema: { type: "string", enum: ["top", "new"] } },
          { name: "week", in: "query", schema: { type: "integer", minimum: 0 } },
          { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 48 } },
          { name: "cursor", in: "query", schema: { type: "string" } },
        ],
      }),
      "/v1/gallery/{id}/file": get("The file of a visible gallery entry; supports byte ranges", { parameters: [idParam("id")] }),
      "/v1/contest": get("This week's contest: dates, prizes, minimum votes, leaders, and past winners"),
      "/v1/gallery/mine": { get: { summary: "Your gallery entries, hidden ones included", security: secured, responses: { 200: json(obj), 401: err } } },
      "/v1/gallery/{id}": {
        post: { summary: "Share one of your finished images or videos (wallet session only)", security: secured, parameters: [idParam("id")], requestBody: { content: { "application/json": { schema: { type: "object", properties: { showPrompt: { type: "boolean" } } } } } }, responses: { 201: json(obj), 400: err, 403: err, 404: err, 409: err, 429: err } },
        delete: { summary: "Take your entry down (wallet session only)", security: secured, parameters: [idParam("id")], responses: { 204: { description: "Taken down" }, 403: err } },
      },
      "/v1/gallery/{id}/like": {
        post: { summary: "Like an entry (wallet session only); holder likes count as contest votes", security: secured, parameters: [idParam("id")], responses: { 200: json(obj), 400: err, 403: err, 404: err } },
        delete: { summary: "Take a like back; votes for a closed week are final (409)", security: secured, parameters: [idParam("id")], responses: { 200: json(obj), 403: err, 404: err, 409: err } },
      },
      "/v1/gallery/{id}/report": { post: { summary: "Report an entry to the moderators (wallet session only)", security: secured, parameters: [idParam("id")], requestBody: { content: { "application/json": { schema: { type: "object", properties: { reason: { type: "string", description: "Optional; the first 500 characters are kept" } } } } } }, responses: { 200: json(obj), 400: err, 403: err, 404: err } } },
      "/v1/characters": {
        get: { summary: "Your characters and styles, with the training price", security: secured, responses: { 200: json(obj), 401: err } },
        post: { summary: "Start a character or style (wallet session only); consent must be true: you own the pictures and anyone shown agreed", security: secured, requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["name", "consent"], properties: { name: { type: "string", maxLength: 40 }, kind: { type: "string", enum: ["subject", "style"] }, classWord: { type: "string", description: "Required for a subject: what it is in a word or three (woman, dog, copper robot)" }, consent: { type: "boolean", enum: [true] } } } } } }, responses: { 201: json(obj), 400: err, 402: err, 403: err, 409: err } },
      },
      "/v1/characters/{id}": {
        get: { summary: "One character", security: secured, parameters: [idParam("id")], responses: { 200: json(obj), 404: err } },
        delete: { summary: "Delete a character, its pictures and its trained file (wallet session only)", security: secured, parameters: [idParam("id")], responses: { 204: { description: "Deleted" }, 403: err, 404: err } },
      },
      "/v1/characters/{id}/images": { post: { summary: "Add 1 to 10 pictures (JPEG, PNG or WebP, 10 MB each, 30 in all) as multipart field `images` (wallet session only)", security: secured, parameters: [idParam("id")], requestBody: { required: true, content: { "multipart/form-data": { schema: { type: "object", properties: { images: { type: "array", items: { type: "string", format: "binary" } } } } } } }, responses: { 201: json(obj), 400: err, 403: err, 404: err, 409: err, 413: err } } },
      "/v1/characters/{id}/images/{name}": { delete: { summary: "Remove one picture before training (wallet session only)", security: secured, parameters: [idParam("id"), idParam("name")], responses: { 200: json(obj), 403: err, 404: err, 409: err } } },
      "/v1/characters/{id}/train": { post: { summary: "Train it (wallet session only); charged up front and refunded in full if training fails", security: secured, parameters: [idParam("id")], responses: { 202: json(obj), 400: err, 402: err, 403: err, 404: err, 409: err, 503: err } } },
      "/x402": get("x402 status: payTo, and per network the scheme, USDC asset, relayer and whether payments are paused"),
      "/x402/generate": {
        post: {
          summary: "Pay per request in USDC (x402) on HyperEVM (exact, EIP-3009) or Elysium (permit, EIP-2612): 402 with requirements first, then send X-PAYMENT",
          parameters: [{ name: "x-payment", in: "header", required: false, schema: { type: "string" }, description: "base64 JSON { x402Version: 1, scheme, network, payload }. exact: payload { signature, authorization: { from, to, value, validAfter, validBefore, nonce } }. permit: payload { owner, value, nonce, deadline, signature }" }],
          requestBody: { required: true, content: { "application/json": { schema: generateBody } } },
          responses: { 202: json(obj, "Paid; job created"), 400: err, 402: err, 409: err, 503: err },
        },
      },
      "/x402/jobs/{id}": get("Status of a job paid with x402", { parameters: [idParam("id")] }),
      "/mcp": { post: { summary: "MCP server (Streamable HTTP, JSON-RPC)", security: secured, responses: { 200: json(obj), 202: { description: "Notification accepted" } } } },
    },
  };
}
