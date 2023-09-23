import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // All test files share one Postgres database.
    singleThread: true,
    testTimeout: 15_000,
  },
});
