// e2e/auth.setup.js — creates auth sessions for E2E tests.
// Runs before all test projects; writes storageState files to e2e/fixtures/.
// Each role gets its own storageState so test suites are independent.
//
// Prerequisite: local Supabase must be running and seed data must be applied.
// See e2e/README.md for setup instructions.

import { test as setup, expect } from "@playwright/test";
import path from "path";

const BASE = process.env.E2E_BASE_URL || "http://localhost:5173";

const LANDLORD_EMAIL  = process.env.E2E_LANDLORD_EMAIL  || "landlord@modus.test";
const LANDLORD_PASS   = process.env.E2E_LANDLORD_PASSWORD || "MōdusTest123!";
const TENANT_EMAIL    = process.env.E2E_TENANT_EMAIL    || "jaida@modus.test";
const TENANT_PASS     = process.env.E2E_TENANT_PASSWORD || "MōdusTest123!";
const TENANT2_EMAIL   = process.env.E2E_TENANT2_EMAIL   || "alisia@modus.test";
const TENANT2_PASS    = process.env.E2E_TENANT2_PASSWORD || "MōdusTest123!";
const MANAGER_EMAIL   = process.env.E2E_MANAGER_EMAIL   || "manager@modus.test";
const MANAGER_PASS    = process.env.E2E_MANAGER_PASSWORD || "MōdusTest123!";

const FIXTURES = path.resolve("e2e/fixtures");

// Sign in via the app's own login page, save cookies to storageState.
async function signIn(page, email, password, landingPath, storageFile) {
  await page.goto(`${BASE}${landingPath}`);
  await expect(page.locator("input[type=email], input[name=email]")).toBeVisible({ timeout: 10000 });
  await page.locator("input[type=email], input[name=email]").fill(email);
  await page.locator("input[type=password], input[name=password]").fill(password);
  // Buttons use type=button with onClick; click the first non-utility button after the inputs
  await page.locator("button:not([aria-label]):not([type=submit])").filter({ hasNotText: /forgot|back|landlord|tenant/i }).first().click();
  // Wait until we're past the login page
  await expect(page).not.toHaveURL(/login/, { timeout: 10000 });
  await page.context().storageState({ path: storageFile });
}

setup("authenticate as landlord", async ({ page }) => {
  await signIn(page, LANDLORD_EMAIL, LANDLORD_PASS, "/landlord/login", `${FIXTURES}/landlord.json`);
});

setup("authenticate as Jaida (primary tenant)", async ({ page }) => {
  await signIn(page, TENANT_EMAIL, TENANT_PASS, "/login", `${FIXTURES}/tenant-jaida.json`);
});

setup("authenticate as Alisia (co-tenant)", async ({ page }) => {
  await signIn(page, TENANT2_EMAIL, TENANT2_PASS, "/login", `${FIXTURES}/tenant-alisia.json`);
});

setup("authenticate as manager", async ({ page }) => {
  await signIn(page, MANAGER_EMAIL, MANAGER_PASS, "/manager/login", `${FIXTURES}/manager.json`);
});
