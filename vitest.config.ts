import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    globalSetup: "tests/template.ts", // the shared seeded data dir, built once per run
    testTimeout: 60000,
    hookTimeout: 120000,
    pool: "forks",
    maxWorkers: 3, // leaves the Pi a core
  },
});
