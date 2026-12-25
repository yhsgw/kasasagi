import { availableParallelism } from "node:os";
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "test/e2e",
  outputDir: "/tmp/test-results",
  timeout: 30_000,
  expect: { timeout: 7_000 },
  workers: Math.min(3, availableParallelism()),
  fullyParallel: true,
  forbidOnly: true,
  reporter: "list",
  use: {
    actionTimeout: 5_000,
    viewport: { width: 1400, height: 900 },
    locale: "ja-JP",
    screenshot: "only-on-failure",
  },
});
