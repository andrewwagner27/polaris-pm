// One place that empties every in-memory page cache when the signed-in user changes, so no screen can show the
// previous person's data. Token refreshes and tab focus (same user) keep the caches.
import { clearPageState } from "./pageState";
import { clearScopedCache } from "./propertyScope";
import { invalidateTenantFinancials } from "./tenantFinancialCache";

export function watchSessionOwner(client) {
  let owner;                                   // undefined until the first auth event
  return client.auth.onAuthStateChange((_event, session) => {
    const next = session?.user?.id ?? null;
    if (owner !== undefined && next !== owner) {
      clearPageState();
      clearScopedCache();
      invalidateTenantFinancials(null);
    }
    owner = next;
  });
}
