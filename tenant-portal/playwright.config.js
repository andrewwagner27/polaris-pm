// playwright.config.js — QA E2E browser tests for Modus tenant portal.
// Runs against the local dev server (npm run dev).
// Auth state is reused via storageState files in e2e/fixtures/.
// Set E2E_BASE_URL to override the default local dev server URL.
//
// Environment variables (from .env.local or process.env):
//   VITE_SUPABASE_URL          — local Supabase API (default http://127.0.0.1:54321)
//   VITE_SUPABASE_ANON_KEY     — local Supabase anon key
//   E2E_LANDLORD_EMAIL         — landlord test account email
//   E2E_LANDLORD_PASSWORD      — landlord test account password
//   E2E_TENANT_EMAIL           — tenant test account email (Jaida)
//   E2E_TENANT_PASSWORD        — tenant test account password
//   E2E_TENANT2_EMAIL          — second tenant test account (Alisia)
//   E2E_TENANT2_PASSWORD       — second tenant test account password

import { defineConfig, devices } from "@playwright/test";

const BASE_URL = process.env.E2E_BASE_URL || "http://localhost:5173";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,  // sequential: auth state is shared between tests
  retries: process.env.CI ? 2 : 0,
  workers: 1,            // one browser at a time — avoids Supabase local rate limits
  reporter: [["list"], ["html", { open: "never", outputFolder: "e2e/results/html" }]],
  outputDir: "e2e/results/artifacts",

  use: {
    baseURL: BASE_URL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    // Supabase local instance — accept self-signed/local certs
    ignoreHTTPSErrors: true,
  },

  projects: [
    // Auth setup runs first, writes cookies to fixtures
    { name: "auth-setup", testMatch: /.*\.setup\.js/ },

    {
      name: "landlord-flows",
      testMatch: /landlord\/.*.spec.js/,
      dependencies: ["auth-setup"],
      use: {
        ...devices["Desktop Chrome"],
        storageState: "e2e/fixtures/landlord.json",
      },
    },
    {
      name: "tenant-flows",
      testMatch: /tenant\/.*.spec.js/,
      dependencies: ["auth-setup"],
      use: {
        ...devices["Desktop Chrome"],
        storageState: "e2e/fixtures/tenant-jaida.json",
      },
    },
    {
      name: "co-tenant-flows",
      testMatch: /co-tenant\/.*.spec.js/,
      dependencies: ["auth-setup"],
      use: {
        ...devices["Desktop Chrome"],
        storageState: "e2e/fixtures/tenant-alisia.json",
      },
    },
    {
      name: "manager-flows",
      testMatch: /manager\/.*.spec.js/,
      dependencies: ["auth-setup"],
      use: {
        ...devices["Desktop Chrome"],
        storageState: "e2e/fixtures/manager.json",
      },
    },
  ],

  // Start local dev server if not already running
  webServer: {
    command: "npm run dev",
    url: BASE_URL,
    reuseExistingServer: true,
    timeout: 30000,
  },
});
