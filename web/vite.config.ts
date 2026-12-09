import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { defineConfig, type Plugin } from "vite";

// The contracts' Solidity source, published with the site: `virtual:contract-source` for the /contracts page,
// and the raw files at /source/<path>.sol. Read from ../contracts/src at build time, so the two never drift.
function contractSource(): Plugin {
  const dir = join(__dirname, "../contracts/src");
  const ID = "virtual:contract-source";
  const RESOLVED = "\0" + ID;
  const walk = (d: string): string[] =>
    readdirSync(d, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(join(d, e.name)) : e.name.endsWith(".sol") ? [join(d, e.name)] : [],
    );
  const files = () =>
    walk(dir)
      .map((f) => {
        const code = readFileSync(f, "utf8").replace(/\r\n/g, "\n");
        return {
          path: relative(dir, f).split("\\").join("/"),
          code,
          lines: code.trimEnd().split("\n").length,
          sha256: createHash("sha256").update(code).digest("hex"),
        };
      })
      .sort((a, b) => Number(a.path.includes("/")) - Number(b.path.includes("/")) || a.path.localeCompare(b.path));
  return {
    name: "contract-source",
    resolveId: (id) => (id === ID ? RESOLVED : undefined),
    load(id) {
      if (id !== RESOLVED) return;
      for (const f of walk(dir)) this.addWatchFile(f);
      return `export default ${JSON.stringify(files())};`;
    },
    generateBundle() {
      for (const f of files()) this.emitFile({ type: "asset", fileName: `source/${f.path}`, source: f.code });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), contractSource()],
  // local only: VITE_API_URL=/api sends calls through this proxy, so the live gateway's CORS list stays tight
  server: { proxy: { "/api": { target: "https://gpu-api.2-24-205-219.sslip.io", changeOrigin: true, rewrite: (p) => p.replace(/^\/api/, "") } } },
  preview: { proxy: { "/api": { target: "https://gpu-api.2-24-205-219.sslip.io", changeOrigin: true, rewrite: (p) => p.replace(/^\/api/, "") } } },
  build: {
    target: "es2022",
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        manualChunks: (id) => {
          // only the core of React shares a chunk with every page; wallet code stays behind /app
          if (/node_modules\/(react|react-dom|scheduler|react-router|react-router-dom)\//.test(id)) return "react";
        },
      },
    },
  },
});
