#!/usr/bin/env node
// scripts/check-function-budget.js
// Counts the serverless functions that Vercel will deploy and fails if the
// count exceeds the Hobby plan limit (12) or approaches the warning threshold.
//
// Usage: node scripts/check-function-budget.js
// Add to CI/pre-deploy: "prebuild": "node scripts/check-function-budget.js"

import { readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const API_DIR = join(__dirname, "..", "api");

const HARD_LIMIT = 12;   // Vercel Hobby plan maximum
const WARN_AT    = 10;   // alert when this many are deployed

function isServerlessFunction(name) {
  // Vercel deploys every .js / .ts file in /api that is NOT inside a _lib/ or _middleware/ folder
  // and does not start with underscore.
  if (name.startsWith("_")) return false;
  if (!name.endsWith(".js") && !name.endsWith(".ts")) return false;
  return true;
}

const files = readdirSync(API_DIR).filter(isServerlessFunction);
const count = files.length;

console.log(`\nVercel serverless function budget check`);
console.log(`  Deployed functions : ${count}`);
console.log(`  Warning threshold  : ${WARN_AT}`);
console.log(`  Hard limit         : ${HARD_LIMIT} (Hobby plan)`);
console.log(`\n  Functions:`);
files.sort().forEach(f => console.log(`    api/${f}`));

if (count > HARD_LIMIT) {
  console.error(`\n  ERROR: ${count} functions exceed the Hobby plan limit of ${HARD_LIMIT}.`);
  console.error(`  Deployment WILL fail on Vercel. Consolidate before deploying.\n`);
  process.exit(1);
}

if (count >= WARN_AT) {
  console.warn(`\n  WARNING: ${count}/${HARD_LIMIT} functions used. Consider consolidating before adding more.\n`);
} else {
  console.log(`\n  OK: ${count}/${HARD_LIMIT} functions (${HARD_LIMIT - count} slots remaining).\n`);
}
