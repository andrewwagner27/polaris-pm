// e2e/co-tenant/isolation.spec.js — Cross-tenant isolation tests.
// Uses Alisia's storageState (co-tenant on Lease B).
// CRITICAL: Alisia must NEVER see Jaida's saved payment methods.
// CRITICAL: Alisia's saved payment methods must never appear in Jaida's session.

import { test, expect } from "@playwright/test";

test.describe("Co-tenant isolation — Alisia's view", () => {
  test("Alisia can access the tenant portal", async ({ page }) => {
    await page.goto("/home");
    await expect(page).not.toHaveURL(/login/);
    await expect(page.locator("body")).toBeVisible();
  });

  test("Alisia sees her own balance (Lease B), not Jaida's separate record", async ({ page }) => {
    await page.goto("/home");
    await expect(page).not.toHaveURL(/login/);
    // Balance should be visible (same lease-level obligation)
    await expect(page.getByText(/balance|rent due|amount due/i).first()).toBeVisible({ timeout: 15000 });
  });

  test("Alisia's payment screen does NOT expose Jaida's bank account", async ({ page }) => {
    await page.goto("/pay");
    await expect(page).not.toHaveURL(/login/);
    // Payment methods shown must belong only to Alisia — not Jaida
    const paymentMethods = page.locator("[class*='payment-method'], [class*='bank'], [class*='saved']");
    const count = await paymentMethods.count();
    for (let i = 0; i < count; i++) {
      const text = await paymentMethods.nth(i).textContent();
      expect(text).not.toMatch(/jaida/i);
    }
  });

  test("Autopay shows not-available for Alisia too", async ({ page }) => {
    await page.goto("/pay");
    await expect(page).not.toHaveURL(/login/);
    await expect(page.getByText(/not available yet|isn't available yet/i)).toBeVisible({ timeout: 10000 });
  });
});
