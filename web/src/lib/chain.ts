import { useEffect, useState } from "react";
import { ELYSIUM } from "./config";

/** The latest Elysium block, polled from the public RPC every 2 s while the tab is visible. */
export function useElysiumBlock() {
  const [block, setBlock] = useState<number | null>(null);
  useEffect(() => {
    let alive = true;
    let t: ReturnType<typeof setTimeout>;
    const tick = async () => {
      if (!document.hidden) {
        try {
          const r = await fetch(ELYSIUM.rpc, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] }),
          });
          const j = (await r.json()) as { result?: string };
          if (alive && j.result) setBlock(parseInt(j.result, 16));
        } catch {
          /* keep the last value */
        }
      }
      if (alive) t = setTimeout(tick, 2000);
    };
    void tick();
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, []);
  return block;
}
