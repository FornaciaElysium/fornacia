import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Each test opens its own in-memory Postgres (PGlite); on a busy machine that alone can pass
    // vitest's 5 s default, which made the suite fail at random.
    testTimeout: 30_000,
  },
});
