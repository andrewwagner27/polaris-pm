// src/lib/tenantFinancialCache.js
// Module-level stale-while-revalidate cache for tenant financial data.
//
// Problem solved: each tenant screen independently fetches balance and rent-due on mount,
// resetting to { state:"loading" } every time the user navigates. This causes the "balance
// unavailable" flicker Jaida reported. This cache serves the last known value immediately
// while a background refresh completes.
//
// Keys are tenant_id — prevents cross-tenant pollution on session switches.
// Every screen re-reads the server each time it opens, so a cached value only fills the moment until that
// answer arrives. Payment completion calls invalidate(), so a figure from before a payment is never shown.
//
// Race protection: each slot carries a version counter. Invalidation increments it.
// setCached* accepts an optional `version` argument and silently drops writes from
// fetches that were started before the most recent invalidation (stale-fetch guard).
// A failed read is never written to the cache, so it never evicts a last-known-good value. "No posted activity"
// and "not set up" are real answers from the server, not failures, and are kept like any other.

const TTL_MS = 30 * 60 * 1000;

let _balance = { tenantId: null, data: null, fetchedAt: 0, version: 0 };
let _rentDue  = { tenantId: null, data: null, fetchedAt: 0, version: 0 };
let _ledger   = { tenantId: null, data: null, fetchedAt: 0, version: 0 };

function fresh(entry, tenantId) {
  return entry.tenantId === tenantId && entry.data !== null && Date.now() - entry.fetchedAt < TTL_MS;
}

// Balance has shape { state: "available"|"unavailable", cents?, reason? }.
// A failed, loading or missing read must not overwrite a valid previous value.
function isUsableBalance(data) {
  return data != null && (data.state === "available"
    || (data.state === "unavailable" && (data.reason === "no_activity" || data.reason === "receivables_inactive")));
}

// RentDue from a2_pay_rent_internal; a valid row always has ledger_active set.
function isUsableRentDue(data) {
  return data != null && !data.unavailable && data.ledger_active !== undefined;
}

// Ledger has shape { mode: "ledger"|"legacy"|"error", balance, rows }.
function isUsableLedger(data) {
  return data != null && data.mode !== "error";
}

// ── Balance ──────────────────────────────────────────────────────────────────

export function getCachedBalance(tenantId) {
  return fresh(_balance, tenantId) ? _balance.data : null;
}

export function getBalanceVersion() {
  return _balance.version;
}

export function setCachedBalance(tenantId, data, version) {
  if (!isUsableBalance(data)) return;
  if (version !== undefined && version !== _balance.version) return; // stale fetch, discard
  _balance = { tenantId, data, fetchedAt: Date.now(), version: _balance.version };
}

// ── RentDue ──────────────────────────────────────────────────────────────────

export function getCachedRentDue(tenantId) {
  return fresh(_rentDue, tenantId) ? _rentDue.data : null;
}

export function getRentDueVersion() {
  return _rentDue.version;
}

export function setCachedRentDue(tenantId, data, version) {
  if (!isUsableRentDue(data)) return;
  if (version !== undefined && version !== _rentDue.version) return;
  _rentDue = { tenantId, data, fetchedAt: Date.now(), version: _rentDue.version };
}

// ── Ledger ───────────────────────────────────────────────────────────────────

export function getCachedLedger(tenantId) {
  return fresh(_ledger, tenantId) ? _ledger.data : null;
}

export function getLedgerVersion() {
  return _ledger.version;
}

export function setCachedLedger(tenantId, data, version) {
  if (!isUsableLedger(data)) return;
  if (version !== undefined && version !== _ledger.version) return;
  _ledger = { tenantId, data, fetchedAt: Date.now(), version: _ledger.version };
}

// ── Invalidation ─────────────────────────────────────────────────────────────

// Call after a payment succeeds, on logout, or on account changes.
// Incrementing version causes in-flight background fetches to discard their results.
//
// Version increments when:
//   - tenantId is null (clear all)
//   - the slot holds data for exactly this tenant
//   - the slot is currently empty (tenantId: null) — a prior invalidation may have
//     cleared it while a fetch was still in flight; we must still bump so that fetch
//     does not write back when it completes
export function invalidateTenantFinancials(tenantId) {
  if (tenantId == null || _balance.tenantId === tenantId || _balance.tenantId === null) {
    _balance = { tenantId: null, data: null, fetchedAt: 0, version: _balance.version + 1 };
  }
  if (tenantId == null || _rentDue.tenantId === tenantId || _rentDue.tenantId === null) {
    _rentDue = { tenantId: null, data: null, fetchedAt: 0, version: _rentDue.version + 1 };
  }
  if (tenantId == null || _ledger.tenantId === tenantId || _ledger.tenantId === null) {
    _ledger = { tenantId: null, data: null, fetchedAt: 0, version: _ledger.version + 1 };
  }
}
