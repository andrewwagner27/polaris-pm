import { useState, useEffect } from "react";
import { maintenanceTenantIds } from "./lib/leaseScope";
import { supabase, sessionUser } from "./supabase";
import { TICKET_COLUMNS } from "./lib/maintenanceColumns";
import { buildTenantProfile } from "./tenantProfile";
import { invalidateTenantFinancials } from "./lib/tenantFinancialCache";

const CACHE_KEY = "modus_tenant_cache";
const CACHE_TTL = 30 * 60 * 1000; // every screen refreshes it in the background as it opens

// The signed-in user, remembered between screens so they don't each wait for it again before showing anything.
let lastUser = null;

// Lets the background loading start as soon as the tenant is identified, before the rest of the profile has arrived.
// Always tied to the signed-in person, so one person's id is never used for the next.
let known = null;      // { userId, tenantId }
let waiting = [];
function announceTenant(userId, tenantId) {
  known = { userId, tenantId };
  waiting = waiting.filter((w) => { if (w.userId !== userId) return true; w.resolve(tenantId); return false; });
}
export async function whenTenantKnown() {
  const { user } = await sessionUser();
  if (!user) return null;
  const cached = readCache();
  if (cached?.userId === user.id && cached.data?.id) return cached.data.id;
  if (known?.userId === user.id) return known.tenantId;
  return new Promise((resolve) => waiting.push({ userId: user.id, resolve }));
}

function readCache() {
  try {
    const raw = sessionStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const { ts, userId, data } = JSON.parse(raw);
    if (Date.now() - ts > CACHE_TTL) { sessionStorage.removeItem(CACHE_KEY); return null; }
    return userId ? { userId, data } : null;
  } catch { return null; }
}

function writeCache(userId, data) {
  try { sessionStorage.setItem(CACHE_KEY, JSON.stringify({ ts: Date.now(), userId, data })); } catch {}
}

export function clearTenantCache() {
  lastUser = null;
  known = null;
  try { sessionStorage.removeItem(CACHE_KEY); } catch {}
  // Also clear the module-level financial data cache so a new session starts fresh.
  invalidateTenantFinancials(null);
}

export function useTenant() {
  const [cached] = useState(readCache);
  const [tenant, setTenant]   = useState(cached?.data ?? null);
  const [loading, setLoading] = useState(!cached);
  const [error, setError]     = useState(null);
  const [user, setUser]       = useState(() => (cached && lastUser?.id === cached.userId ? lastUser : null));

  useEffect(() => {
    let mounted = true;
    let shownFor = cached?.userId ?? null;   // whose data this screen is showing

    async function fetchTenantData() {
      try {
        const { user: authUser, error: authError } = await sessionUser();
        // A failed lookup (network, outage) is an error, not "signed out": screens must not show empty
        // lists or stay on "Loading…" as if the tenant simply had nothing.
        if (authError && !authUser) throw new Error("We couldn't load your account. Check your connection and refresh.");
        if (!mounted) return;
        if (!authUser) { setLoading(false); return; }
        if (shownFor && shownFor !== authUser.id) { clearTenantCache(); setTenant(null); setLoading(true); }
        lastUser = authUser;
        shownFor = authUser.id;
        setUser(authUser);

        // Fetch tenant + profile in parallel
        const [{ data: tenantData, error: tenantError }, { data: profileData }] = await Promise.all([
          supabase.from("tenants").select("*").eq("user_id", authUser.id).maybeSingle(),
          supabase.from("profiles").select("role").eq("id", authUser.id).maybeSingle(),
        ]);

        if (tenantError) throw new Error("We couldn't load your account. Check your connection and refresh.");

        if (mounted && tenantData?.id) announceTenant(authUser.id, tenantData.id);

        const role     = profileData?.role || "tenant";
        const tenantId = tenantData?.id || authUser.id;

        // Fetch unit + all tenant-scoped data in parallel
        const [unitResult, paymentsResult, maintenanceResult, chargesResult] = await Promise.all([
          tenantData?.unit_id
            ? Promise.all([supabase.from("units").select("*").eq("id", tenantData.unit_id).maybeSingle(), supabase.rpc("my_building")])
              .then(([unit, building]) => ({ ...unit, data: unit.data && { ...unit.data, properties: building?.data?.[0] || null } }))
            : Promise.resolve({ data: null }),
          supabase.from("payments").select("*").eq("tenant_id", tenantId).order("paid_at", { ascending: false }).limit(6),
          maintenanceTenantIds(supabase, tenantData?.id).then((ids) => supabase.from("maintenance_requests").select(TICKET_COLUMNS).in("tenant_id", ids.length ? ids : [tenantId]).order("created_at", { ascending: false }).limit(5)),
          supabase.from("recurring_charges").select("*").eq("tenant_id", tenantId).order("created_at", { ascending: false }),
        ]);

        if (!mounted) return;

        const result = buildTenantProfile({
          authUser,
          tenantData,
          unitData:         unitResult.data,
          role,
          payments:         paymentsResult.data,
          maintenance:      maintenanceResult.data,
          recurringCharges: chargesResult.data,
        });

        writeCache(authUser.id, result);
        setTenant(result);
      } catch (err) {
        console.error("useTenant error:", err);
        if (mounted) setError(err.message);
      } finally {
        if (mounted) setLoading(false);
      }
    }

    // If we had a cache hit, refresh in background without showing spinner
    fetchTenantData();

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      // Only a different person (or a changed account) invalidates what is on screen. A token refresh, tab focus or the
      // event fired when each screen subscribes is the same person: clearing then made every screen start blank.
      if (session) {
        if ((shownFor && session.user.id !== shownFor) || event === "USER_UPDATED") setTimeout(fetchTenantData, 0);
      }
      // Session ended without signOut() (expired/revoked token): drop the cached profile so the next
      // person to sign in on this tab never sees it.
      else if (event === "SIGNED_OUT") { clearTenantCache(); shownFor = null; if (mounted) setTenant(null); }
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, []);

  return { tenant, user, loading, error };
}

export async function getCurrentUser() {
  const { data: { user } } = await supabase.auth.getUser();
  return user;
}

export async function signOut() {
  clearTenantCache();
  await supabase.auth.signOut();
  window.location.href = "/";
}
