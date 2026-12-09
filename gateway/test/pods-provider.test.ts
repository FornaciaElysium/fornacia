import { describe, expect, it } from "vitest";
import { RunPodPods } from "../src/providers/pods.ts";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe("RunPodPods.prices", () => {
  it("prices only GPU types with stock, secure cloud before community", async () => {
    const calls: string[] = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method} ${url}`);
      return json({
        data: {
          gpuTypes: [
            { id: "NVIDIA GeForce RTX 4090", secure: { stockStatus: "Low", uninterruptablePrice: 0.89 }, community: { stockStatus: "High", uninterruptablePrice: 0.59 } },
            { id: "NVIDIA GeForce RTX 3090", secure: { stockStatus: null, uninterruptablePrice: null }, community: { stockStatus: "Low", uninterruptablePrice: 0.22 } },
            { id: "NVIDIA RTX A6000", secure: { stockStatus: null, uninterruptablePrice: 0.69 }, community: null },
            { id: "NVIDIA H200", secure: null, community: null },
          ],
        },
      });
    }) as typeof fetch;
    const p = new RunPodPods("k", fetchFn);
    const v = await p.prices();
    expect(v.get("NVIDIA GeForce RTX 4090")).toBe(0.89); // secure wins while it has stock
    expect(v.get("NVIDIA GeForce RTX 3090")).toBe(0.22); // community when secure is sold out
    expect(v.get("NVIDIA RTX A6000")).toBeNull(); // a price without stock is not rentable
    expect(v.get("NVIDIA H200")).toBeNull();
    await p.prices(); // cached
    expect(calls).toEqual(["POST https://api.runpod.io/graphql"]);
  });

  it("fails loudly on an empty answer, so capacity reports nothing available", async () => {
    const fetchFn = (async () => json({ data: { gpuTypes: [] } })) as unknown as typeof fetch;
    await expect(new RunPodPods("k", fetchFn).prices()).rejects.toThrow(/no gpu types/);
  });
});

describe("RunPodPods.create", () => {
  it("starts on the cloud that had stock, and falls back to the other cloud", async () => {
    const tried: string[] = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      if (url.endsWith("/graphql")) {
        return json({
          data: { gpuTypes: [{ id: "NVIDIA GeForce RTX 3090", secure: null, community: { stockStatus: "Low", uninterruptablePrice: 0.22 } }] },
        });
      }
      if (init?.method === "GET") return json([]); // list(): nothing was made
      const body = JSON.parse(String(init?.body)) as { cloud: string; gpu: { id: string } };
      tried.push(`${body.gpu.id}/${body.cloud}`);
      if (body.cloud === "COMMUNITY" && body.gpu.id === "NVIDIA GeForce RTX 3090") return json({ id: "pod1", status: "RUNNING", cost: 0.22, gpu: { id: body.gpu.id } });
      return json({ error: "There are no longer any instances available" }, 500);
    }) as typeof fetch;
    const p = new RunPodPods("k", fetchFn);
    await p.prices();
    const info = await p.create({ name: "pod_x", gpuTypeIds: ["NVIDIA GeForce RTX 3090"], image: "img", diskGb: 40, env: {}, ports: [] });
    expect(info.ref).toBe("pod1");
    expect(tried).toEqual(["NVIDIA GeForce RTX 3090/COMMUNITY"]); // community first: secure had no stock

    const p2 = new RunPodPods("k", fetchFn); // no price check yet: secure, then community
    tried.length = 0;
    await p2.create({ name: "pod_y", gpuTypeIds: ["NVIDIA GeForce RTX 3090"], image: "img", diskGb: 40, env: {}, ports: [] });
    expect(tried).toEqual(["NVIDIA GeForce RTX 3090/SECURE", "NVIDIA GeForce RTX 3090/COMMUNITY"]);
  });
});
