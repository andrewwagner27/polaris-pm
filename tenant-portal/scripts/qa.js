#!/usr/bin/env node
// scripts/qa.js — Reusable QA runner.
//
// Runs the full regression suite (unit + E2E) against a local Supabase instance.
// Prerequisites:
//   - Supabase CLI installed and `supabase start` already running (or run with --start)
//   - .env.local with VITE_SUPABASE_URL=http://127.0.0.1:54321 (default)
//   - Stripe test-mode env vars if Stripe E2E is included
//
// Usage:
//   npm run qa               # unit tests + E2E against already-running local stack
//   npm run qa -- --seed     # (re)seed QA data first
//   npm run qa -- --no-e2e   # unit tests only
//   npm run qa -- --mobile   # include mobile viewport E2E project
//
// Exit code: 0 = all pass, 1 = any failure

/* global process */
import { execSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT  = join(dirname(fileURLToPath(import.meta.url)), "..");
const run   = (cmd, opts = {}) => spawnSync(cmd, { shell: true, stdio: "inherit", cwd: ROOT, ...opts });
const check = (cmd)            => spawnSync(cmd, { shell: true, stdio: "pipe",    cwd: ROOT });

// ── Parse flags ──────────────────────────────────────────────────────────────
const args    = process.argv.slice(2);
const seed    = args.includes("--seed");
const noE2E   = args.includes("--no-e2e");
const mobile  = args.includes("--mobile");
const verbose = args.includes("--verbose");

// ── ANSI helpers ─────────────────────────────────────────────────────────────
const G = "\x1b[32m✓\x1b[0m";
const R = "\x1b[31m✗\x1b[0m";
const H = "\x1b[1m";
const E = "\x1b[0m";
const sep = "─".repeat(60);

// ── Step runner ──────────────────────────────────────────────────────────────
let failures = 0;
function step(label, cmd, { required = true } = {}) {
  process.stdout.write(`\n${H}${label}${E}\n${sep}\n`);
  const r = run(cmd);
  if (r.status !== 0) {
    process.stderr.write(`${R}  ${label} FAILED (exit ${r.status})\n`);
    if (required) { failures++; }
    return false;
  }
  process.stdout.write(`${G}  ${label} passed\n`);
  return true;
}

// ── Env check ────────────────────────────────────────────────────────────────
process.stdout.write(`\n${H}Modus QA Runner${E}\n${sep}\n`);

// Local Supabase reachability
const sbReady = check("npx supabase status --output json 2>&1 | node -e \"process.stdin.resume();process.stdin.on('data',d=>{try{const j=JSON.parse(d);process.exit(j.DB_URL?0:1);}catch{process.exit(1);}})\"");
if (sbReady.status !== 0) {
  const portCheck = check(`node -e "require('net').createConnection(54321,'127.0.0.1').on('connect',()=>process.exit(0)).on('error',()=>process.exit(1))"`);
  if (portCheck.status !== 0) {
    process.stderr.write(`${R}  Local Supabase not reachable on 127.0.0.1:54321.\n`);
    process.stderr.write("     Run: npx supabase start\n");
    process.exit(1);
  }
  process.stdout.write(`${G}  Supabase local reachable on port 54321\n`);
} else {
  process.stdout.write(`${G}  Supabase local stack running\n`);
}

// VITE_SUPABASE_URL sanity
const sbUrl = process.env.VITE_SUPABASE_URL || "";
if (sbUrl && !sbUrl.includes("127.0.0.1") && !sbUrl.includes("localhost") && !sbUrl.includes(".test")) {
  process.stderr.write(`${R}  VITE_SUPABASE_URL looks like a production URL: ${sbUrl}\n`);
  process.stderr.write("     QA must run against the local Supabase instance. Aborting.\n");
  process.exit(1);
}

// STRIPE_SECRET_KEY: test-mode only
const stripeKey = process.env.STRIPE_SECRET_KEY || "";
if (stripeKey && !stripeKey.startsWith("sk_test_")) {
  process.stderr.write(`${R}  STRIPE_SECRET_KEY is not a test-mode key. QA must use sk_test_*. Aborting.\n`);
  process.exit(1);
}
process.stdout.write(`${G}  Env check passed${stripeKey ? " (Stripe test-mode configured)" : " (no Stripe key — Stripe E2E skipped)"}\n`);

// ── Vercel function budget ────────────────────────────────────────────────────
step("Vercel function budget check", "node scripts/check-function-budget.js");

// ── QA seed ──────────────────────────────────────────────────────────────────
if (seed) {
  step("QA data seed", "node e2e/seed-qa.js");
}

// ── Unit tests ───────────────────────────────────────────────────────────────
step("Unit tests (node --test)", "node --test \"tests/**/*.test.mjs\" 2>&1");

if (!noE2E) {
  // ── Auth fixture setup ──────────────────────────────────────────────────────
  // E2E auth setup runs first; Playwright then reuses the cookie files.
  // The dev server is started by playwright.config.js (reuseExistingServer: true).

  // Desktop E2E
  step("E2E — desktop (landlord + tenant flows)", "npx playwright test --project=auth-setup --project=landlord-flows --project=tenant-flows --project=co-tenant-flows", { required: false });

  if (mobile) {
    step("E2E — mobile viewports", "npx playwright test --project=auth-setup --config=playwright.mobile.config.js", { required: false });
  }
}

// ── Report ───────────────────────────────────────────────────────────────────
process.stdout.write(`\n${sep}\n`);
if (failures === 0) {
  process.stdout.write(`${G}  ${H}All QA checks passed.${E}\n\n`);
  process.exit(0);
} else {
  process.stderr.write(`${R}  ${H}${failures} required step(s) failed. See output above.${E}\n\n`);
  process.exit(1);
}
