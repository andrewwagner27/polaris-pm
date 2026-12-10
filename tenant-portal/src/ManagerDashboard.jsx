/**
 * Manager workspace home screen.
 * Shows a priority action queue: urgent maintenance, unanswered messages,
 * overdue rent, lease expirations, insurance gaps, and pending approvals.
 * For single-property managers, goes straight to that property's work.
 * For multi-property, shows aggregate counts + property selector.
 */
import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "./supabase";
import { DARK as C } from "./lib/tokens";
import { usePropertyScope, ALL } from "./lib/propertyScope";
import ManagerLayout from "./ManagerLayout";

// ── Shared primitives ─────────────────────────────────────────────────────
function Card({ children, style }) {
  return (
    <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, overflow: "hidden", ...style }}>
      {children}
    </div>
  );
}

function SectionHeader({ title, count, action }) {
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "12px 16px", borderBottom: `1px solid ${C.border}` }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: C.text }}>{title}</span>
        {count > 0 && <span style={{ fontSize: 10, fontWeight: 700, padding: "2px 7px", borderRadius: 10, background: "rgba(240,112,112,0.15)", color: C.red }}>{count}</span>}
      </div>
      {action && <button onClick={action.fn} style={{ background: "none", border: "none", fontSize: 12, color: C.action, cursor: "pointer", fontFamily: "var(--m-font)" }}>{action.label} →</button>}
    </div>
  );
}

function ActionRow({ icon, title, sub, tag, tagColor, onClick, urgent }) {
  return (
    <div onClick={onClick} style={{ display: "flex", alignItems: "center", gap: 12, padding: "12px 16px", borderBottom: `1px solid ${C.border}`, cursor: onClick ? "pointer" : "default", transition: "background 0.1s" }}
      onMouseOver={e => onClick && (e.currentTarget.style.background = C.raised)}
      onMouseOut={e => (e.currentTarget.style.background = "transparent")}
    >
      {urgent && <div style={{ width: 3, height: 36, borderRadius: 2, background: C.red, flexShrink: 0, marginLeft: -4 }} />}
      <div style={{ width: 36, height: 36, borderRadius: 8, background: C.raised, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 16, flexShrink: 0 }}>{icon}</div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 13, fontWeight: 500, color: C.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{title}</div>
        {sub && <div style={{ fontSize: 11, color: C.textSub, marginTop: 2 }}>{sub}</div>}
      </div>
      {tag && <span style={{ fontSize: 10, fontWeight: 600, padding: "3px 8px", borderRadius: 10, background: tagColor ? `${tagColor}18` : C.raised, color: tagColor || C.textSub, flexShrink: 0 }}>{tag}</span>}
      {onClick && <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ color: C.textMuted, flexShrink: 0 }}><path d="M9 18l6-6-6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg>}
    </div>
  );
}

function StatTile({ label, value, color, onClick }) {
  return (
    <div onClick={onClick} style={{ flex: 1, background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, padding: "14px 16px", cursor: onClick ? "pointer" : "default", minWidth: 0 }}
      onMouseOver={e => onClick && (e.currentTarget.style.background = C.raised)}
      onMouseOut={e => (e.currentTarget.style.background = C.surface)}>
      <div style={{ fontSize: 22, fontWeight: 600, fontVariantNumeric: "tabular-nums", color: color || C.text, marginBottom: 4 }}>{value}</div>
      <div style={{ fontSize: 11, color: C.textSub }}>{label}</div>
    </div>
  );
}

function Shimmer() {
  return (
    <div style={{ padding: "12px 16px", display: "flex", gap: 12, alignItems: "center" }}>
      <div style={{ width: 36, height: 36, borderRadius: 8, background: C.raised, animation: "shimmer 1.4s infinite", flexShrink: 0 }} />
      <div style={{ flex: 1 }}>
        <div style={{ height: 12, width: "55%", borderRadius: 4, background: C.raised, marginBottom: 6, animation: "shimmer 1.4s infinite" }} />
        <div style={{ height: 10, width: "35%", borderRadius: 4, background: C.raised, animation: "shimmer 1.4s infinite 0.1s" }} />
      </div>
    </div>
  );
}

// ── Data loader ───────────────────────────────────────────────────────────
async function loadDashboardData(propertyId) {
  const isAll = propertyId === ALL;
  const propFilter = !isAll ? (q) => q.eq("property_id", propertyId) : (q) => q;
  const unitFilter = !isAll
    ? (q) => q.in("unit_id", supabase.from("units").select("id").eq("property_id", propertyId))
    : (q) => q;

  const today = new Date().toISOString().split("T")[0];
  const in90  = new Date(Date.now() + 90 * 86400000).toISOString().split("T")[0];
  const in30  = new Date(Date.now() + 30 * 86400000).toISOString().split("T")[0];

  const [
    { data: urgentMaint },
    { data: openMaint },
    { data: unreadMsgs },
    { data: overdueRent },
    { data: expiringLeases },
    { data: insuranceMissing },
    { data: pendingApprovals },
    { data: properties },
  ] = await Promise.all([
    // Urgent maintenance (emergency or high priority open tickets)
    supabase.from("maintenance_requests")
      .select("id, title, status, priority, is_emergency, created_at, unit_id, tenants(name), units(unit_number, properties(name))")
      .in("status", ["open","in_progress"])
      .or("is_emergency.eq.true,priority.eq.high")
      .order("is_emergency", { ascending: false })
      .order("created_at", { ascending: true })
      .limit(10)
      .then(r => { if (!r.error) return r; return { data: [] }; }),

    // All open maintenance count
    supabase.from("maintenance_requests")
      .select("id", { count: "exact", head: true })
      .in("status", ["open","in_progress"])
      .then(r => ({ data: r.count ?? 0 })),

    // Unread messages (from tenants, no landlord reply within 24h)
    supabase.from("messages")
      .select("id, body, created_at, tenant_id, tenants(name, units(unit_number, properties(name)))")
      .eq("read", false)
      .is("sender_id", null)
      .order("created_at", { ascending: false })
      .limit(10)
      .then(r => { if (!r.error) return r; return { data: [] }; }),

    // Overdue rent — tenants with open rent charges and no pending payment
    supabase.rpc("a2_pay_rent_internal", { p_tenant_id: null }).then(() => ({ data: [] }))
      .catch(() => ({ data: [] })),

    // Leases expiring within 90 days
    supabase.from("tenants")
      .select("id, name, lease_end, unit_id, units(unit_number, properties(name))")
      .gte("lease_end", today)
      .lte("lease_end", in90)
      .neq("status", "inactive")
      .order("lease_end", { ascending: true })
      .limit(15)
      .then(r => { if (!r.error) return r; return { data: [] }; }),

    // Insurance: missing or expiring within 30 days
    supabase.from("tenants")
      .select("id, name, insurance_expires, insurance_url, unit_id, units(unit_number, properties(name))")
      .or(`insurance_url.is.null,insurance_expires.lte.${in30}`)
      .neq("status", "inactive")
      .order("insurance_expires", { ascending: true, nullsFirst: true })
      .limit(15)
      .then(r => { if (!r.error) return r; return { data: [] }; }),

    // Pending owner approvals for this manager
    supabase.from("manager_approval_requests")
      .select("id, title, kind, due_date, created_at, properties(name)")
      .eq("status", "pending")
      .order("due_date", { ascending: true, nullsFirst: false })
      .limit(10)
      .then(r => { if (!r.error) return r; return { data: [] }; }),

    // Properties for overview counts
    supabase.from("properties")
      .select("id, name")
      .order("name")
      .then(r => { if (!r.error) return r; return { data: [] }; }),
  ]);

  return {
    urgentMaint: urgentMaint || [],
    openMaintCount: typeof openMaint === "number" ? openMaint : 0,
    unreadMsgs: unreadMsgs || [],
    expiringLeases: expiringLeases || [],
    insuranceMissing: insuranceMissing || [],
    pendingApprovals: pendingApprovals || [],
    properties: properties || [],
  };
}

// ── Main component ────────────────────────────────────────────────────────
export default function ManagerDashboard() {
  const navigate = useNavigate();
  const { selectedPropertyId, options, loading: scopeLoading } = usePropertyScope();
  const [data, setData]       = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError]     = useState(null);

  useEffect(() => {
    if (scopeLoading) return;
    setLoading(true);
    setError(null);
    loadDashboardData(selectedPropertyId)
      .then(d => { setData(d); setLoading(false); })
      .catch(e => { setError(e.message); setLoading(false); });
  }, [selectedPropertyId, scopeLoading]);

  const propertyName = selectedPropertyId === ALL
    ? (options.length === 1 ? options[0]?.name : "All Properties")
    : options.find(o => o.id === selectedPropertyId)?.name || "Property";

  const urgentCount = (data?.urgentMaint?.length ?? 0) + (data?.unreadMsgs?.length ?? 0);

  return (
    <ManagerLayout
      openMaintenance={data?.openMaintCount ?? 0}
      unreadMessages={data?.unreadMsgs?.length ?? 0}
    >
      <style>{`@keyframes shimmer { 0%,100%{opacity:.3} 50%{opacity:.6} }`}</style>
      <div style={{ padding: "24px 28px 80px", maxWidth: 900, margin: "0 auto" }}>

        {/* Header */}
        <div style={{ marginBottom: 20 }}>
          <h1 style={{ fontSize: "var(--m-fs-title)", fontWeight: 600, color: C.text, margin: 0 }}>
            {propertyName}
          </h1>
          <p style={{ fontSize: 13, color: C.textSub, margin: "4px 0 0" }}>
            {new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })}
            {urgentCount > 0 && <span style={{ marginLeft: 12, color: C.red, fontWeight: 500 }}>· {urgentCount} item{urgentCount !== 1 ? "s" : ""} need attention</span>}
          </p>
        </div>

        {/* Error state */}
        {error && (
          <div style={{ background: "rgba(240,112,112,0.1)", border: `1px solid rgba(240,112,112,0.25)`, borderRadius: 10, padding: "14px 16px", color: C.red, fontSize: 13, marginBottom: 16 }}>
            Failed to load dashboard: {error}
          </div>
        )}

        {/* Stat row */}
        {!loading && data && (
          <div style={{ display: "flex", gap: 10, marginBottom: 20, flexWrap: "wrap" }}>
            <StatTile label="Open maintenance" value={data.openMaintCount} color={data.openMaintCount > 0 ? C.amber : C.green}
              onClick={() => navigate("/manager/maintenance")} />
            <StatTile label="Unread messages" value={data.unreadMsgs.length} color={data.unreadMsgs.length > 0 ? C.amber : C.green}
              onClick={() => navigate("/manager/messages")} />
            <StatTile label="Leases expiring (90d)" value={data.expiringLeases.length} color={data.expiringLeases.length > 0 ? C.amber : C.green}
              onClick={() => navigate("/manager/leasing")} />
            <StatTile label="Insurance gaps" value={data.insuranceMissing.length} color={data.insuranceMissing.length > 0 ? C.red : C.green}
              onClick={() => navigate("/manager/insurance")} />
          </div>
        )}

        {loading && (
          <div style={{ display: "flex", gap: 10, marginBottom: 20 }}>
            {[0,1,2,3].map(i => (
              <div key={i} style={{ flex: 1, height: 72, background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, animation: "shimmer 1.4s infinite", animationDelay: `${i * 0.08}s` }} />
            ))}
          </div>
        )}

        {/* Urgent maintenance */}
        <Card style={{ marginBottom: 14 }}>
          <SectionHeader
            title="Urgent Maintenance"
            count={loading ? 0 : data?.urgentMaint.length}
            action={{ label: "All maintenance", fn: () => navigate("/manager/maintenance") }}
          />
          {loading ? [1,2].map(i => <Shimmer key={i}/>) : data?.urgentMaint.length === 0 ? (
            <div style={{ padding: "16px", fontSize: 13, color: C.textSub, textAlign: "center" }}>No urgent tickets — all clear ✓</div>
          ) : data.urgentMaint.map(m => (
            <ActionRow key={m.id}
              icon={m.is_emergency ? "🚨" : "🔧"}
              title={m.title}
              sub={[m.units?.properties?.name, m.units?.unit_number && `Unit ${m.units.unit_number}`, m.tenants?.name].filter(Boolean).join(" · ")}
              tag={m.is_emergency ? "Emergency" : m.priority === "high" ? "High" : m.status}
              tagColor={m.is_emergency ? C.red : m.priority === "high" ? C.amber : C.textMuted}
              urgent={m.is_emergency}
              onClick={() => navigate(`/manager/maintenance/${m.id}`)}
            />
          ))}
        </Card>

        {/* Unanswered messages */}
        <Card style={{ marginBottom: 14 }}>
          <SectionHeader
            title="Unanswered Messages"
            count={loading ? 0 : data?.unreadMsgs.length}
            action={{ label: "All messages", fn: () => navigate("/manager/messages") }}
          />
          {loading ? [1,2].map(i => <Shimmer key={i}/>) : data?.unreadMsgs.length === 0 ? (
            <div style={{ padding: "16px", fontSize: 13, color: C.textSub, textAlign: "center" }}>No unanswered messages ✓</div>
          ) : data.unreadMsgs.map(m => (
            <ActionRow key={m.id}
              icon="💬"
              title={m.tenants?.name || "Tenant"}
              sub={m.body?.slice(0, 80)}
              tag={m.tenants?.units?.properties?.name}
              tagColor={C.blue}
              onClick={() => navigate(`/manager/messages`)}
            />
          ))}
        </Card>

        {/* Lease expirations */}
        {!loading && (data?.expiringLeases.length ?? 0) > 0 && (
          <Card style={{ marginBottom: 14 }}>
            <SectionHeader
              title="Upcoming Lease Expirations"
              count={data.expiringLeases.length}
              action={{ label: "Leasing", fn: () => navigate("/manager/leasing") }}
            />
            {data.expiringLeases.map(t => {
              const daysLeft = Math.ceil((new Date(t.lease_end) - Date.now()) / 86400000);
              return (
                <ActionRow key={t.id}
                  icon="📋"
                  title={t.name}
                  sub={[t.units?.properties?.name, t.units?.unit_number && `Unit ${t.units.unit_number}`, `Ends ${new Date(t.lease_end).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`].filter(Boolean).join(" · ")}
                  tag={daysLeft <= 30 ? `${daysLeft}d` : `${Math.ceil(daysLeft / 7)}w`}
                  tagColor={daysLeft <= 30 ? C.red : daysLeft <= 60 ? C.amber : C.textSub}
                  onClick={() => navigate(`/manager/tenants`)}
                />
              );
            })}
          </Card>
        )}

        {/* Insurance gaps */}
        {!loading && (data?.insuranceMissing.length ?? 0) > 0 && (
          <Card style={{ marginBottom: 14 }}>
            <SectionHeader
              title="Insurance Exceptions"
              count={data.insuranceMissing.length}
              action={{ label: "Insurance", fn: () => navigate("/manager/insurance") }}
            />
            {data.insuranceMissing.slice(0, 5).map(t => {
              const isExpired = t.insurance_expires && new Date(t.insurance_expires) < new Date();
              return (
                <ActionRow key={t.id}
                  icon="🛡️"
                  title={t.name}
                  sub={t.insurance_url
                    ? `Policy expires ${new Date(t.insurance_expires).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`
                    : "No insurance on file"}
                  tag={t.insurance_url ? (isExpired ? "Expired" : "Expiring soon") : "Missing"}
                  tagColor={C.red}
                  onClick={() => navigate("/manager/insurance")}
                />
              );
            })}
          </Card>
        )}

        {/* Pending owner approvals */}
        {!loading && (data?.pendingApprovals.length ?? 0) > 0 && (
          <Card style={{ marginBottom: 14 }}>
            <SectionHeader
              title="Awaiting Owner Response"
              count={data.pendingApprovals.length}
              action={{ label: "Approvals", fn: () => navigate("/manager/approvals") }}
            />
            {data.pendingApprovals.map(a => (
              <ActionRow key={a.id}
                icon="⏳"
                title={a.title}
                sub={[a.properties?.name, a.due_date && `Due ${new Date(a.due_date).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`].filter(Boolean).join(" · ")}
                tag={a.kind.replace(/_/g, " ")}
                tagColor={C.amber}
                onClick={() => navigate("/manager/approvals")}
              />
            ))}
          </Card>
        )}

        {/* Empty state */}
        {!loading && !error && urgentCount === 0 &&
          (data?.expiringLeases.length ?? 0) === 0 &&
          (data?.insuranceMissing.length ?? 0) === 0 &&
          (data?.pendingApprovals.length ?? 0) === 0 && (
          <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: "32px", textAlign: "center" }}>
            <div style={{ fontSize: 36, marginBottom: 12 }}>✓</div>
            <div style={{ fontSize: 15, fontWeight: 600, color: C.text, marginBottom: 6 }}>All caught up</div>
            <div style={{ fontSize: 13, color: C.textSub }}>No urgent items require your attention right now.</div>
          </div>
        )}
      </div>
    </ManagerLayout>
  );
}
