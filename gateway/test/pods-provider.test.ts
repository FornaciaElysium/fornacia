import { describe, expect, it } from "vitest";
import { RunPodPods } from "../src/providers/pods.ts";

describe("RunPodPods.prices", () => {
  it("prices only GPU types with secure-cloud stock", async () => {
    const calls: string[] = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method} ${url}`);
      return new Response(
        JSON.stringify({
          data: {
            gpuTypes: [
              { id: "NVIDIA GeForce RTX 4090", lowestPrice: { stockStatus: "Low", uninterruptablePrice: 0.89 } },
              { id: "NVIDIA GeForce RTX 3090", lowestPrice: { stockStatus: null, uninterruptablePrice: null } },
              { id: "NVIDIA RTX A6000", lowestPrice: { stockStatus: null, uninterruptablePrice: 0.69 } },
              { id: "NVIDIA H200", lowestPrice: null },
            ],
          },
        }),
        { status: 200 },
      );
    }) as typeof fetch;
    const p = new RunPodPods("k", fetchFn);
    const v = await p.prices();
    expect(v.get("NVIDIA GeForce RTX 4090")).toBe(0.89);
    expect(v.get("NVIDIA GeForce RTX 3090")).toBeNull();
    expect(v.get("NVIDIA RTX A6000")).toBeNull(); // a price without stock is not rentable
    expect(v.get("NVIDIA H200")).toBeNull();
    await p.prices(); // cached
    expect(calls).toEqual(["POST https://api.runpod.io/graphql"]);
  });

  it("fails loudly on an empty answer, so capacity reports nothing available", async () => {
    const fetchFn = (async () => new Response(JSON.stringify({ data: { gpuTypes: [] } }), { status: 200 })) as unknown as typeof fetch;
    await expect(new RunPodPods("k", fetchFn).prices()).rejects.toThrow(/no gpu types/);
  });
});
