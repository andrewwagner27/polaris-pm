import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "./supabase";
import { TICKET_COLUMNS } from "./lib/maintenanceColumns";
import LandlordLayout from "./LandlordLayout";
import { paymentCents, isCollected } from "./lib/accounting";
import { fetchLandlordBalances, rentStanding, effectiveStanding, pendingByObligation, STANDING } from "./lib/tenantFinancials";
import { usePropertyScope, useScopedLoad, ALL, preloadScoped } from "./lib/propertyScope";
import { registerPreload } from "./lib/preload";
import { buildAttention } from "./lib/attention";
import { DARK as C } from "./lib/tokens";

// ─── Data loading ─────────────────────────────────────────────────────────────
registerPreload("landlord", ({ propertyId }) => preloadScoped("dashboard", loadDashboard, propertyId));
async function loadDashboard(propertyId) {
  const scoped = propertyId !== ALL;
  const q = {
    properties: supabase.from("properties").select("id, name, address, city, state"),
    units:      supabase.from("units").select("id, property_id, unit_number, rent_amount"),
    tenants:    supabase.from("tenants").select(`id, name, unit_id, lease_start, lease_end, lease_end_action, insurance_expires, invite_sent_at, user_id, archived, units${scoped ? "!inner" : ""}(unit_number, property_id)`),
    payments:   supabase.from("payments").select(`id, amount_cents, amount, status, category, paid_at, created_at, voided_at, unit_id, lease_id, tenant_id, tenants(name), units${scoped ? "!inner" : ""}(unit_number, property_id, properties(name))`).is("voided_at", null).gte("created_at", new Date(Date.now() - 62 * 864e5).toISOString()),
    tickets:    supabase.from("maintenance_requests").select(`${TICKET_COLUMNS}, units${scoped ? "!inner" : ""}(unit_number, property_id, properties(name))`).neq("status", "resolved").order("created_at", { ascending: false }),
    incidents:  supabase.from("incident_logs").select("id, category, status, created_at, property_id, details_json, properties(name), tenants(name)").neq("status", "resolved").order("created_at", { ascending: false }).limit(50),
    messages:   supabase.from("conversations").select("id, unread_landlord, updated_at").eq("unread_landlord", true).limit(99),
  };
  if (scoped) {
    q.properties = q.properties.eq("id", propertyId);
    q.units      = q.units.eq("property_id", propertyId);
    q.tenants    = q.tenants.eq("units.property_id", propertyId);
    q.payments   = q.payments.eq("units.property_id", propertyId);
    q.tickets    = q.tickets.eq("units.property_id", propertyId);
    q.incidents  = q.incidents.eq("property_id", propertyId);
  }
  const keys = Object.keys(q);
  const results = await Promise.all(keys.map((k) => q[k]));
  const out = {};
  keys.forEach((k, i) => { out[k] = results[i].data || []; out[`${k}Error`] = results[i].error?.message || null; });
  out.tenants = out.tenants.filter((t) => !t.archived);
  out.balances = await fetchLandlordBalances(supabase);
  return out;
}

// ─── Rent collection aggregation ─────────────────────────────────────────────
// Isolates current-month rent only. "Processing" = pending ACH not yet settled.
// Gross amounts (before platform fee). Never double-counts co-tenant payments
// on the same lease — each payment row is counted once.
function computeRentCollection(payments, units, tenants, now) {
  const y = now.getFullYear(), mo = now.getMonth();

  // Scheduled = all occupied units' rent on file (gross)
  const occupiedUnitIds = new Set(tenants.filter((t) => t.unit_id).map((t) => t.unit_id));
  const scheduledCents = units
    .filter((u) => occupiedUnitIds.has(u.id))
    .reduce((s, u) => s + Math.round((Number(u.rent_amount) || 0) * 100), 0);

  const isCurrentMonth = (p) => {
    const d = new Date(p.paid_at || p.created_at);
    return d.getFullYear() === y && d.getMonth() === mo;
  };
  // Rent only: a late fee, utility or deposit payment is not rent collected (a deposit is a liability, not revenue).
  // Older records without a category are treated as rent, as before.
  const isRentCategory = (p) => {
    const cat = String(p.category || "").trim().toLowerCase();
    return cat === "" || cat === "rent";
  };

  let collectedCents = 0, processingCents = 0;
  for (const p of payments) {
    if (!isCurrentMonth(p) || !isRentCategory(p)) continue;
    if (isCollected(p))                            collectedCents  += paymentCents(p);
    else if (p.status === "pending" && !p.voided_at) processingCents += paymentCents(p);
  }

  const totalTracked = collectedCents + processingCents;
  const remaining    = Math.max(0, scheduledCents - totalTracked);
  // If overpaid, clamp bar visually but keep raw numbers accurate.
  const pct = scheduledCents > 0 ? Math.min(100, Math.round((totalTracked / scheduledCents) * 100)) : (totalTracked > 0 ? 100 : 0);
  const collectedPct  = scheduledCents > 0 ? Math.min(100, (collectedCents  / scheduledCents) * 100) : 0;
  const processingPct = scheduledCents > 0 ? Math.min(100 - collectedPct, (processingCents / scheduledCents) * 100) : 0;

  // Partial onboarding: units with no rent_amount or units occupied but rent = 0
  const partialOnboarding = units.filter((u) => occupiedUnitIds.has(u.id) && !(Number(u.rent_amount) > 0)).length;

  return { scheduledCents, collectedCents, processingCents, remaining, pct, collectedPct, processingPct, partialOnboarding, occupiedCount: occupiedUnitIds.size };
}

// ─── Recent activity feed ──────────────────────────────────────────────────────
function buildRecentActivity(payments, tickets) {
  const events = [];

  for (const p of payments) {
    const loc = [p.units?.properties?.name, p.units?.unit_number && `Unit ${p.units.unit_number}`].filter(Boolean).join(" · ");
    const name = p.tenants?.name || "";
    const cents = paymentCents(p);
    const amt  = cents ? `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : null;
    const st   = String(p.status || "").toLowerCase();
    if (st === "paid") {
      events.push({ id: `pay-${p.id}`, at: p.paid_at || p.created_at, label: `Payment received${name ? ` · ${name}` : ""}`, loc, badge: amt, badgeTone: "green", to: "/landlord/financials" });
    } else if (st === "pending") {
      events.push({ id: `pnd-${p.id}`, at: p.created_at, label: `Payment processing${name ? ` · ${name}` : ""}`, loc, badge: amt, badgeTone: "gold", to: "/landlord/financials" });
    } else if (st === "failed" || st === "returned") {
      events.push({ id: `fai-${p.id}`, at: p.created_at, label: `Payment failed${name ? ` · ${name}` : ""}`, loc, badge: amt, badgeTone: "red", to: "/landlord/financials" });
    }
  }

  for (const t of tickets) {
    const loc = [t.units?.properties?.name, t.units?.unit_number && `Unit ${t.units.unit_number}`].filter(Boolean).join(" · ");
    const urgent = t.is_emergency || t.priority === "urgent";
    events.push({ id: `tkt-${t.id}`, at: t.created_at, label: `${urgent ? "Urgent: " : ""}${t.title || "Maintenance request"}`, loc, badge: t.status === "resolved" ? "Resolved" : urgent ? "Urgent" : "Open", badgeTone: urgent ? "red" : "muted", to: `/landlord/maintenance/${t.id}` });
  }

  return events
    .sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")))
    .slice(0, 5);
}

// ─── Formatting helpers ───────────────────────────────────────────────────────
const usd = (cents) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function relativeTime(isoStr) {
  if (!isoStr) return "";
  const diff = Date.now() - new Date(isoStr).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1)  return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24)  return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7)  return `${days}d ago`;
  return new Date(isoStr).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

// ─── UI atoms ─────────────────────────────────────────────────────────────────
function Skeleton({ w = "100%", h = 16, radius = 4, style: extra }) {
  return <div aria-hidden="true" style={{ width: w, height: h, borderRadius: radius, background: "rgba(255,255,255,0.05)", ...extra }}/>;
}

function Divider() {
  return <div style={{ height: 1, background: C.border, margin: "0" }}/>;
}

// ─── Rent Collection card ─────────────────────────────────────────────────────
function RentCollectionCard({ data, loading, now }) {
  const monthLabel = now.toLocaleDateString("en-US", { month: "long", year: "numeric" });
  const { scheduledCents, collectedCents, processingCents, remaining, pct, collectedPct, processingPct, partialOnboarding } = data;

  // High-contrast label: white inside the green/gold region, dark text on the gray track
  const labelInFilled = pct >= 50;

  return (
    <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, overflow: "hidden", marginBottom: 16 }}>
      {/* Card header */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "16px 20px 14px", borderBottom: `1px solid ${C.border}` }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: C.textSub, letterSpacing: "0.08em", textTransform: "uppercase" }}>Rent Collection</span>
        <span style={{ fontSize: 12, color: C.textMuted }}>{monthLabel}</span>
      </div>

      <div style={{ padding: "20px 20px 0" }}>
        {/* Hero figure */}
        <div style={{ marginBottom: 18 }}>
          <div style={{ fontSize: 11, fontWeight: 600, color: C.textMuted, letterSpacing: "0.1em", textTransform: "uppercase", marginBottom: 4 }}>Scheduled Rent</div>
          {loading
            ? <Skeleton h={36} w={180} radius={6}/>
            : <div style={{ fontFamily: "var(--m-font)", fontSize: "var(--m-fs-title)", fontWeight: 600, color: C.text, fontVariantNumeric: "tabular-nums", lineHeight: 1.1 }}>
                {scheduledCents > 0 ? usd(scheduledCents) : <span style={{ color: C.textMuted }}>$0.00</span>}
              </div>}
        </div>

        {/* Segmented progress bar */}
        {loading
          ? <Skeleton h={28} radius={6} style={{ marginBottom: 16 }}/>
          : (
            <div style={{ position: "relative", height: 28, borderRadius: 6, background: C.raised, overflow: "hidden", marginBottom: 16, display: "flex" }} role="img"
              aria-label={`${pct}% of rent collected or processing`}>
              {/* Collected segment */}
              {collectedPct > 0 && (
                <div style={{ width: `${collectedPct}%`, background: "#5DBB63", transition: "width 0.4s ease", flexShrink: 0 }}/>
              )}
              {/* Processing segment */}
              {processingPct > 0 && (
                <div style={{ width: `${processingPct}%`, background: C.action, transition: "width 0.4s ease", flexShrink: 0 }}/>
              )}
              {/* Single centered percentage label */}
              <div style={{
                position: "absolute", inset: 0,
                display: "flex", alignItems: "center", justifyContent: "center",
                fontSize: 12, fontWeight: 600, letterSpacing: "0.04em",
                color: labelInFilled ? "#0B0D10" : C.textSub,
                fontVariantNumeric: "tabular-nums",
                pointerEvents: "none",
              }}>
                {pct}%
              </div>
            </div>
          )}

        {/* Three-column breakdown */}
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 1, margin: "0 -20px", borderTop: `1px solid ${C.border}` }}>
          {[
            { label: "Collected",             value: collectedCents,  tone: "#5DBB63" },
            { label: "Processing",            value: processingCents, tone: C.action  },
            { label: "Remaining Rental Income", value: remaining,     tone: C.textSub },
          ].map((col, i) => (
            <div key={i} style={{ padding: "14px 20px", borderRight: i < 2 ? `1px solid ${C.border}` : "none" }}>
              <div style={{ fontSize: 11, color: C.textMuted, marginBottom: 5, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{col.label}</div>
              {loading
                ? <Skeleton h={18} w="80%"/>
                : <div style={{ fontSize: 15, fontWeight: 600, color: col.tone, fontVariantNumeric: "tabular-nums" }}>{usd(col.value)}</div>}
            </div>
          ))}
        </div>
      </div>

      {/* Partial onboarding notice */}
      {!loading && partialOnboarding > 0 && (
        <div style={{ padding: "10px 20px", borderTop: `1px solid ${C.border}`, fontSize: 12, color: C.textMuted }}>
          {partialOnboarding} occupied unit{partialOnboarding > 1 ? "s" : ""} without rent on file — scheduled total may be understated.
        </div>
      )}
    </div>
  );
}

// ─── KPI strip ─────────────────────────────────────────────────────────────────
function KPIStrip({ kpis, loading, navigate }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 10, marginBottom: 16 }}>
      {kpis.map((k) => (
        <button key={k.id} type="button" onClick={() => navigate(k.to)}
          style={{ display: "block", textAlign: "left", background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: "14px 16px", cursor: "pointer", font: "inherit", color: "inherit", width: "100%" }}
          onMouseOver={(e) => { e.currentTarget.style.borderColor = C.action; e.currentTarget.style.background = C.raised; }}
          onMouseOut={(e)  => { e.currentTarget.style.borderColor = C.border;  e.currentTarget.style.background = C.surface; }}>
          <div style={{ fontSize: 11, fontWeight: 600, color: C.textMuted, letterSpacing: "0.08em", textTransform: "uppercase", marginBottom: 6 }}>{k.label}</div>
          {loading
            ? <Skeleton h={22} w="60%" radius={4} style={{ marginBottom: 6 }}/>
            : <div style={{ fontSize: 20, fontWeight: 600, color: k.tone || C.text, fontVariantNumeric: "tabular-nums", lineHeight: 1.15, marginBottom: 4 }}>{k.value}</div>}
          <div style={{ fontSize: 12, color: C.textMuted, lineHeight: 1.4 }}>{k.sub}</div>
        </button>
      ))}
    </div>
  );
}

// ─── Action Center ─────────────────────────────────────────────────────────────
const KIND_LABEL = {
  maintenance: "Maintenance",
  quote:       "Maintenance",
  approval:    "Approval",
  incident:    "Owner Action",
  lease:       "Lease",
  finance:     "Finance",
};
const KIND_COLOR = {
  maintenance: C.red,
  quote:       C.amber,
  approval:    C.amber,
  incident:    C.amber,
  lease:       C.textSub,
  finance:     C.red,
};
const SEV_COLOR = [C.red, C.amber, C.textSub];

function ActionCenter({ attention, loading, navigate }) {
  const urgent    = attention.filter((a) => a.severity === 0);
  const decisions = attention.filter((a) => a.severity === 1);
  const followUps = attention.filter((a) => a.severity === 2);

  if (loading && !attention.length) {
    return (
      <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, overflow: "hidden", marginBottom: 16 }}>
        <div style={{ padding: "16px 20px 14px", borderBottom: `1px solid ${C.border}` }}>
          <span style={{ fontSize: 13, fontWeight: 600, color: C.textSub, letterSpacing: "0.08em", textTransform: "uppercase" }}>Action Center</span>
        </div>
        <div style={{ padding: 20 }}><Skeleton h={16} w="60%"/></div>
      </div>
    );
  }

  if (!attention.length) {
    return (
      <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, marginBottom: 16 }}>
        <div style={{ padding: "16px 20px 14px", borderBottom: `1px solid ${C.border}` }}>
          <span style={{ fontSize: 13, fontWeight: 600, color: C.textSub, letterSpacing: "0.08em", textTransform: "uppercase" }}>Action Center</span>
        </div>
        <div style={{ padding: "14px 20px", display: "flex", alignItems: "center", gap: 10, fontSize: 13, color: C.textMuted }}>
          <span style={{ color: C.green, fontSize: 15 }} aria-hidden="true">✓</span>
          You're all caught up.
        </div>
      </div>
    );
  }

  const groups = [
    { label: "Urgent",      items: urgent,    dot: C.red  },
    { label: "Needs action", items: decisions, dot: C.amber },
    { label: "Follow up",   items: followUps, dot: C.textSub },
  ].filter((g) => g.items.length > 0);

  return (
    <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, overflow: "hidden", marginBottom: 16 }}>
      <div style={{ padding: "16px 20px 14px", borderBottom: `1px solid ${C.border}`, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: C.textSub, letterSpacing: "0.08em", textTransform: "uppercase" }}>Action Center</span>
        <span style={{ fontSize: 12, color: C.textMuted }}>{attention.length} item{attention.length !== 1 ? "s" : ""}</span>
      </div>
      {groups.map((g, gi) => (
        <div key={g.label}>
          {gi > 0 && <Divider/>}
          <div style={{ padding: "10px 20px 4px", fontSize: 10, fontWeight: 600, color: C.textMuted, letterSpacing: "0.12em", textTransform: "uppercase", display: "flex", alignItems: "center", gap: 7 }}>
            <span style={{ width: 6, height: 6, borderRadius: "50%", background: g.dot, flexShrink: 0 }} aria-hidden="true"/>
            {g.label}
          </div>
          {g.items.map((a) => (
            <div key={a.id} style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) auto", gap: "8px 16px", padding: "10px 20px", borderTop: `1px solid ${C.border}`, alignItems: "center" }}>
              <div>
                <div style={{ fontSize: 13, fontWeight: 500, color: C.text, lineHeight: 1.4 }}>{a.title}</div>
                {a.detail && <div style={{ fontSize: 12, color: C.textMuted, marginTop: 2 }}>{a.detail}</div>}
              </div>
              <button type="button" onClick={() => navigate(a.action.to)}
                style={{ background: "transparent", border: `1px solid ${C.border}`, color: C.textSub, fontSize: 12, fontWeight: 500, padding: "5px 12px", borderRadius: 6, cursor: "pointer", fontFamily: "var(--m-font)", whiteSpace: "nowrap", minHeight: 32 }}
                onMouseOver={(e) => { e.currentTarget.style.color = C.text; e.currentTarget.style.borderColor = "#3A414C"; }}
                onMouseOut={(e)  => { e.currentTarget.style.color = C.textSub; e.currentTarget.style.borderColor = C.border; }}>
                {a.action.label}
              </button>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

// ─── Recent Activity ──────────────────────────────────────────────────────────
const BADGE_STYLES = {
  green: { background: "rgba(93,187,99,0.13)",  color: "#5DBB63"  },
  gold:  { background: "rgba(201,169,104,0.13)", color: C.action  },
  red:   { background: "rgba(240,112,112,0.13)", color: C.red     },
  muted: { background: "rgba(92,98,112,0.13)",   color: C.textSub },
};

function RecentActivity({ events, loading, navigate }) {
  return (
    <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, overflow: "hidden", marginBottom: 16 }}>
      <div style={{ padding: "16px 20px 14px", borderBottom: `1px solid ${C.border}`, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: C.textSub, letterSpacing: "0.08em", textTransform: "uppercase" }}>Recent Activity</span>
      </div>
      {loading && !events.length && (
        <div style={{ padding: 20 }}>
          {[80, 60, 70].map((w, i) => <Skeleton key={i} h={14} w={`${w}%`} style={{ marginBottom: i < 2 ? 12 : 0 }}/>)}
        </div>
      )}
      {!loading && events.length === 0 && (
        <div style={{ padding: "14px 20px", fontSize: 13, color: C.textMuted }}>No recent activity.</div>
      )}
      {events.map((ev, i) => {
        const badge = BADGE_STYLES[ev.badgeTone] || BADGE_STYLES.muted;
        return (
          <button key={ev.id} type="button" onClick={() => navigate(ev.to)}
            style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) auto", alignItems: "center", gap: "6px 12px", width: "100%", padding: "11px 20px", borderTop: i === 0 ? "none" : `1px solid ${C.border}`, background: "transparent", border: "none", borderTopColor: C.border, borderTopStyle: i === 0 ? "none" : "solid", borderTopWidth: 1, font: "inherit", cursor: "pointer", textAlign: "left" }}
            onMouseOver={(e) => { e.currentTarget.style.background = C.raised; }}
            onMouseOut={(e)  => { e.currentTarget.style.background = "transparent"; }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 13, fontWeight: 500, color: C.text, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{ev.label}</div>
              <div style={{ fontSize: 11, color: C.textMuted, marginTop: 2 }}>
                {ev.loc && <span>{ev.loc} · </span>}
                <span>{relativeTime(ev.at)}</span>
              </div>
            </div>
            {ev.badge && (
              <span style={{ fontSize: 11, fontWeight: 600, padding: "3px 8px", borderRadius: 5, whiteSpace: "nowrap", ...badge }}>{ev.badge}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────
export default function LandlordDashboard() {
  const navigate = useNavigate();
  const { selectedPropertyId, isAll } = usePropertyScope();
  const { data, loading, error, reload } = useScopedLoad("dashboard", loadDashboard);

  const now = new Date();
  const monthLabel = now.toLocaleDateString("en-US", { month: "long", year: "numeric" });

  const d = data || { properties: [], units: [], tenants: [], payments: [], tickets: [], incidents: [], messages: [], balances: { mode: "loading", byTenant: new Map(), coTenantIds: new Set(), leaseByTenant: new Map() } };

  // ── Rent Collection ──
  const rentData = computeRentCollection(d.payments, d.units, d.tenants, now);

  // ── Portfolio Health KPIs ──
  const occupied = new Set(d.tenants.filter((t) => t.unit_id).map((t) => t.unit_id));
  const totalUnits   = d.units.length;
  const occupiedCount= d.units.filter((u) => occupied.has(u.id)).length;
  const vacantCount  = totalUnits - occupiedCount;

  // Delinquent count from the ledger (never inferred from payment records).
  const _pendingByLease = pendingByObligation(d.payments);
  const delinquentCount = d.balances?.mode === "ledger"
    ? d.tenants.filter((t) => !t.archived && effectiveStanding(t, d.balances, { today: now, pendingByLease: _pendingByLease }).status === "owes").length
    : null;
  const occupancyPct = totalUnits > 0 ? Math.round((occupiedCount / totalUnits) * 100) : null;

  const activeMaint  = d.tickets.length;
  const urgentMaint  = d.tickets.filter((t) => t.is_emergency || t.priority === "urgent").length;

  const leasesSoon60 = d.tenants.filter((t) => {
    if (!t.lease_end) return false;
    const days = (new Date(`${t.lease_end}T12:00:00`) - now) / 864e5;
    return days >= 0 && days <= 60;
  }).length;

  const kpis = [
    {
      id: "occ",
      label: "Occupancy",
      value: loading && !data ? "—" : occupancyPct != null ? `${occupancyPct}%` : "—",
      sub: loading && !data ? " " : vacantCount > 0 ? `${vacantCount} vacant of ${totalUnits}` : `${occupiedCount} of ${totalUnits} units`,
      tone: occupancyPct === 100 ? C.green : occupancyPct != null && occupancyPct < 80 ? C.red : C.text,
      to: "/landlord/properties",
    },
    {
      id: "maint",
      label: "Open Maintenance",
      value: loading && !data ? "—" : String(activeMaint),
      sub: loading && !data ? " " : urgentMaint > 0 ? `${urgentMaint} urgent` : activeMaint > 0 ? "No urgent tickets" : "All clear",
      tone: urgentMaint > 0 ? C.red : C.text,
      to: "/landlord/maintenance",
    },
    {
      id: "lease",
      label: "Leases Expiring",
      value: loading && !data ? "—" : String(leasesSoon60),
      sub: "Within 60 days",
      tone: leasesSoon60 > 0 ? C.amber : C.text,
      to: "/landlord/tenants",
    },
  ];

  // ── Action Center ──
  const pendingByLease = pendingByObligation(d.payments);
  const attention = loading && !data ? [] : buildAttention({
    tickets: d.tickets, incidents: d.incidents, tenants: d.tenants,
    balances: d.balances, pendingByLease, leaseByTenant: d.balances?.leaseByTenant, now,
  });

  // ── Recent Activity ──
  const recentActivity = buildRecentActivity(d.payments, d.tickets);

  // ── Unread messages badge for layout ──
  const unreadMessages = d.messages?.length || 0;

  return (
    <LandlordLayout openMaintenance={activeMaint} unreadMessages={unreadMessages}>
      <style>{`
        @media (max-width: 600px) {
          .dash-kpi-grid { grid-template-columns: 1fr 1fr !important; }
          .dash-kpi-grid > :last-child { grid-column: 1 / -1; }
          .dash-breakdown-grid { grid-template-columns: 1fr !important; }
          .dash-breakdown-grid > * { border-right: none !important; border-top: 1px solid ${C.border}; }
        }
        @media (max-width: 400px) {
          .dash-kpi-grid { grid-template-columns: 1fr !important; }
          .dash-kpi-grid > :last-child { grid-column: unset; }
        }
      `}</style>

      <div className="m-page" style={{ color: C.text }}>

        {/* A. Portfolio Header */}
        <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", flexWrap: "wrap", gap: 8, marginBottom: 20 }}>
          <h1 style={{ fontFamily: "var(--m-font)", fontSize: "var(--m-fs-title)", fontWeight: 600, margin: 0, color: C.text }}>Portfolio Overview</h1>
          <span style={{ fontSize: 13, color: C.textMuted }}>{monthLabel}</span>
        </div>

        {/* Error banner */}
        {error && (
          <div role="alert" style={{ background: "rgba(240,112,112,0.1)", border: "1px solid rgba(240,112,112,0.3)", borderRadius: 10, padding: "12px 16px", marginBottom: 16, fontSize: 13, color: C.red, display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            Dashboard couldn't load: {error}
            <button type="button" onClick={reload} style={{ background: "transparent", border: `1px solid rgba(240,112,112,0.4)`, color: C.red, fontSize: 12, padding: "4px 12px", borderRadius: 6, cursor: "pointer", fontFamily: "var(--m-font)" }}>Retry</button>
          </div>
        )}

        {/* B. Rent Collection */}
        <RentCollectionCard data={rentData} loading={loading && !data} now={now}/>

        {/* C. Portfolio Health KPI strip */}
        <div className="dash-kpi-grid" style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 10, marginBottom: 16 }}>
          {kpis.map((k) => (
            <button key={k.id} type="button" onClick={() => navigate(k.to)}
              style={{ display: "block", textAlign: "left", background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: "14px 16px", cursor: "pointer", font: "inherit", color: "inherit", width: "100%" }}
              onMouseOver={(e) => { e.currentTarget.style.borderColor = C.action; e.currentTarget.style.background = C.raised; }}
              onMouseOut={(e)  => { e.currentTarget.style.borderColor = C.border;  e.currentTarget.style.background = C.surface; }}>
              <div style={{ fontSize: 11, fontWeight: 600, color: C.textMuted, letterSpacing: "0.08em", textTransform: "uppercase", marginBottom: 5 }}>{k.label}</div>
              {loading && !data
                ? <Skeleton h={22} w="50%" radius={4} style={{ marginBottom: 5 }}/>
                : <div style={{ fontSize: 22, fontWeight: 600, color: k.tone, fontVariantNumeric: "tabular-nums", lineHeight: 1.15, marginBottom: 4 }}>{k.value}</div>}
              <div style={{ fontSize: 12, color: C.textMuted }}>{k.sub}</div>
            </button>
          ))}
        </div>

        {/* D. Action Center */}
        <ActionCenter attention={attention} loading={loading && !data} navigate={navigate}/>

        {/* E. Recent Activity */}
        <RecentActivity events={recentActivity} loading={loading && !data} navigate={navigate}/>

      </div>
    </LandlordLayout>
  );
}
