// src/lib/tenantFinancialCache.js
// Module-level stale-while-revalidate cache for tenant financial data.
//
// Problem solved: each tenant screen independently fetches balance and rent-due on mount,
// resetting to { state:"loading" } every time the user navigates. This causes the "balance
// unavailable" flicker Jaida reported. This cache serves the last known value immediately
// while a background refresh completes.
//
// Keys are tenant_id — prevents cross-tenant pollution on session switches.
// TTL is intentionally short (90s) so stale data ages out quickly. Payment completion
// should call invalidate() to force an immediate refresh on the next read.

const TTL_MS = 90 * 1000;

let _balance = { tenantId: null, data: null, fetchedAt: 0 };
let _rentDue  = { tenantId: null, data: null, fetchedAt: 0 };
let _ledger   = { tenantId: null, data: null, fetchedAt: 0 };

function fresh(entry, tenantId) {
  return entry.tenantId === tenantId && entry.data !== null && Date.now() - entry.fetchedAt < TTL_MS;
}

export function getCachedBalance(tenantId) {
  return fresh(_balance, tenantId) ? _balance.data : null;
}

export function setCachedBalance(tenantId, data) {
  _balance = { tenantId, data, fetchedAt: Date.now() };
}

export function getCachedRentDue(tenantId) {
  return fresh(_rentDue, tenantId) ? _rentDue.data : null;
}

export function setCachedRentDue(tenantId, data) {
  _rentDue = { tenantId, data, fetchedAt: Date.now() };
}

export function getCachedLedger(tenantId) {
  return fresh(_ledger, tenantId) ? _ledger.data : null;
}

export function setCachedLedger(tenantId, data) {
  _ledger = { tenantId, data, fetchedAt: Date.now() };
}

// Call after a payment succeeds to force fresh data on next page load.
export function invalidateTenantFinancials(tenantId) {
  if (tenantId == null || _balance.tenantId === tenantId) _balance = { tenantId: null, data: null, fetchedAt: 0 };
  if (tenantId == null || _rentDue.tenantId  === tenantId) _rentDue  = { tenantId: null, data: null, fetchedAt: 0 };
  if (tenantId == null || _ledger.tenantId   === tenantId) _ledger   = { tenantId: null, data: null, fetchedAt: 0 };
}
