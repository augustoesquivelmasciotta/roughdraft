import { defineConfig, devices } from "@playwright/test";

const appPort = Number(process.env.PLAYWRIGHT_APP_PORT ?? 4318);
const apiPort = Number(process.env.API_PORT ?? 4317);
const appUrl = `http://127.0.0.1:${appPort}`;

// Tests never open windows on the user's screen (the user's rule, 2026-12-20).
// A headed run is an explicit opt-in for local debugging only.
const headed = process.env.ROUGHDRAFT_E2E_HEADED === "1";
if (headed) {
  console.warn(
    "ROUGHDRAFT_E2E_HEADED=1: browsers open on screen (opt-in for local debugging only).",
  );
}

// Inside the Mac's queue for heavy commands a run has low priority, so its limits grow by the queue's own factor.
const slow = Number(process.env.HEAVY_TIME_FACTOR) || 1;

export default defineConfig({
  testDir: "./e2e",
  timeout: 30_000 * slow,
  workers: Number(process.env.HEAVY_JOBS) || undefined,
  expect: {
    timeout: 7_500 * slow,
  },
  fullyParallel: true,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL: appUrl,
    trace: "retain-on-failure",
    headless: !headed,
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], headless: !headed },
    },
  ],
  webServer: [
    {
      command: `API_PORT=${apiPort} ROUGHDRAFT_NO_OPEN=1 ROUGHDRAFT_ORCA=0 pnpm exec tsx e2e/start-api.ts`,
      port: apiPort,
      reuseExistingServer: !process.env.CI,
      stdout: "pipe",
      stderr: "pipe",
    },
    {
      command: `API_PORT=${apiPort} pnpm dev --host 127.0.0.1 --port ${appPort}`,
      url: appUrl,
      reuseExistingServer: !process.env.CI,
      stdout: "pipe",
      stderr: "pipe",
    },
  ],
});
