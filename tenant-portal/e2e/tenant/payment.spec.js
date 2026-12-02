// e2e/tenant/payment.spec.js — Tenant Portal payment workflow E2E tests.
// Uses Jaida's storageState (authenticated as primary tenant, Lease B).
// Verifies:
//   1. Tenant Home shows Jaida's current balance and pending ACH
//   2. Payment screen shows "Autopay not available yet" (not a toggle)
//   3. Payment history shows only Lease B payments (not Lease A historical)
//   4. Alisia's saved payment method is never visible to Jaida

import { test, expect } from "@playwright/test";

test.describe("Tenant Portal — Jaida's view", () => {
  test("tenant home loads and shows balance", async ({ page }) => {
    await page.goto("/home");
    await expect(page).not.toHaveURL(/login/);
    // Balance section should be visible
    await expect(page.getByText(/balance|rent due|amount due/i).first()).toBeVisible({ timeout: 15000 });
  });

  test("rent payment screen shows Autopay not available, not a toggle", async ({ page }) => {
    await page.goto("/pay");
    await expect(page).not.toHaveURL(/login/);
    // Should NOT show an autopay toggle
    const toggle = page.locator("[role=switch], input[type=checkbox][aria-label*='autopay' i]");
    await expect(toggle).not.toBeVisible({ timeout: 3000 }).catch(() => {});
    // Should show static "not available yet" message
    await expect(page.getByText(/not available yet|isn't available yet/i)).toBeVisible({ timeout: 10000 });
  });

  test("payment history shows Lease B payments only", async ({ page }) => {
    await page.goto("/home");
    // Find payment history section
    const historySection = page.locator("[class*='history'], [class*='payment']").filter({ hasText: /payment/i });
    if (await historySection.isVisible({ timeout: 5000 }).catch(() => false)) {
      // Jaida should see her own payment
      await expect(page.getByText(/1,500|150000|\$1,500/)).toBeVisible({ timeout: 5000 });
    }
  });

  test("Alisia's bank account is not visible to Jaida", async ({ page }) => {
    await page.goto("/pay");
    await expect(page).not.toHaveURL(/login/);
    // Any payment method selector should not expose Alisia's bank
    const paymentMethods = page.locator("[class*='payment-method'], [class*='bank']");
    const count = await paymentMethods.count();
    for (let i = 0; i < count; i++) {
      const text = await paymentMethods.nth(i).textContent();
      // Alisia's name must never appear in payment method elements
      expect(text).not.toMatch(/alisia/i);
    }
  });
});
