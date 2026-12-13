/**
 * Stub views for manager workspace sections that share the same pattern:
 * read-only data display scoped to assigned properties.
 * Each exports a default component ready for replacement with a full implementation.
 */
import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "./supabase";
import { DARK as C } from "./lib/tokens";
import { usePropertyScope, ALL } from "./lib/propertyScope";
import ManagerLayout from "./ManagerLayout";

// ── Shared components ─────────────────────────────────────────────────────
function PageShell({ title, children }) {
  return (
    <ManagerLayout>
      <div style={{ padding: "20px 24px 80px", maxWidth: 860, margin: "0 auto" }}>
        <h1 style={{ fontSize: "var(--m-fs-title)", fontWeight: 600, color: C.text, margin: "0 0 20px" }}>{title}</h1>
        {children}
      </div>
    </ManagerLayout>
  );
}

function DataTable({ columns, rows, onRow }) {
  if (!rows.length) return <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, padding: 32, textAlign: "center", color: C.textSub, fontSize: 13 }}>No records found</div>;
  return (
    <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, overflow: "hidden" }}>
      {rows.map((row, i) => (
        <div key={row._id || i} onClick={() => onRow?.(row)}
          style={{ display: "flex", alignItems: "center", gap: 12, padding: "13px 16px", borderBottom: i < rows.length - 1 ? `1px solid ${C.border}` : "none", cursor: onRow ? "pointer" : "default" }}
          onMouseOver={e => onRow && (e.currentTarget.style.background = C.raised)}
          onMouseOut={e => (e.currentTarget.style.background = "transparent")}>
          {columns.map(col => (
            <div key={col.key} style={{ flex: col.flex ?? 1, minWidth: 0, fontSize: 13, color: col.color ? col.color(row) : (col.sub ? C.textSub : C.text), fontWeight: col.bold ? 500 : 400, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {col.render ? col.render(row) : row[col.key] ?? "—"}
            </div>
          ))}
          {onRow && <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ color: C.textMuted, flexShrink: 0 }}><path d="M9 18l6-6-6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg>}
        </div>
      ))}
    </div>
  );
}

// ── Properties view ───────────────────────────────────────────────────────
export function ManagerProperties() {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    supabase.from("properties").select("id, name, address, city, state, zip, property_code, units(id)").order("name")
      .then(({ data }) => { setItems(data || []); setLoading(false); });
  }, []);
  return (
    <PageShell title="Properties">
      {loading ? <div style={{ color: C.textSub, fontSize: 13 }}>Loading…</div> : (
        <DataTable
          columns={[
            { key: "name", bold: true, flex: 2 },
            { key: "address", sub: true, render: r => [r.address, r.city, r.state].filter(Boolean).join(", ") },
            { key: "units_count", render: r => `${r.units?.length ?? 0} unit${r.units?.length !== 1 ? "s" : ""}`, flex: 0.5 },
            { key: "property_code", sub: true, flex: 0.6, render: r => r.property_code || "—" },
          ]}
          rows={items.map(r => ({ ...r, _id: r.id }))}
        />
      )}
    </PageShell>
  );
}

// ── Rent Follow-up view ───────────────────────────────────────────────────
export function ManagerRent() {
  const [tenants, setTenants] = useState([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    supabase.from("tenants")
      .select("id, name, lease_end, rent_due_day, autopay_enabled, units(unit_number, properties(name))")
      .neq("status", "inactive").order("name")
      .then(({ data }) => { setTenants(data || []); setLoading(false); });
  }, []);
  const navigate = useNavigate();
  return (
    <PageShell title="Rent Follow-up">
      <div style={{ background: "rgba(227,154,53,0.08)", border: `1px solid rgba(227,154,53,0.2)`, borderRadius: 8, padding: "10px 14px", fontSize: 12, color: C.amber, marginBottom: 16 }}>
        Rent collection and payment adjustments are owner-only. Use this view to track due dates and follow up with tenants, then escalate overdue accounts via an Approval Request.
      </div>
      {loading ? <div style={{ color: C.textSub, fontSize: 13 }}>Loading…</div> : (
        <DataTable
          columns={[
            { key: "name", bold: true },
            { key: "property", render: r => [r.units?.properties?.name, r.units?.unit_number && `Unit ${r.units.unit_number}`].filter(Boolean).join(" · "), sub: true },
            { key: "due_day", render: r => r.rent_due_day ? `Due day ${r.rent_due_day}` : "—", flex: 0.6 },
            { key: "autopay", render: r => r.autopay_enabled ? "Autopay" : "Manual", flex: 0.6, color: r => r.autopay_enabled ? C.green : C.amber },
          ]}
          rows={tenants.map(t => ({ ...t, _id: t.id }))}
          onRow={t => navigate("/manager/messages")}
        />
      )}
    </PageShell>
  );
}

// ── Insurance view ────────────────────────────────────────────────────────
export function ManagerInsurance() {
  const [tenants, setTenants] = useState([]);
  const [loading, setLoading] = useState(true);
  const today = new Date();
  const in30 = new Date(Date.now() + 30 * 86400000);
  useEffect(() => {
    supabase.from("tenants")
      .select("id, name, insurance_url, insurance_expires, units(unit_number, properties(name))")
      .neq("status", "inactive").order("insurance_expires", { ascending: true, nullsFirst: true })
      .then(({ data }) => { setTenants(data || []); setLoading(false); });
  }, []);
  function insStatus(t) {
    if (!t.insurance_url) return { label: "Missing", color: C.red };
    if (!t.insurance_expires) return { label: "No expiry", color: C.amber };
    const exp = new Date(t.insurance_expires);
    if (exp < today) return { label: "Expired", color: C.red };
    if (exp < in30) return { label: "Expiring soon", color: C.amber };
    return { label: "Current", color: C.green };
  }
  return (
    <PageShell title="Insurance">
      {loading ? <div style={{ color: C.textSub, fontSize: 13 }}>Loading…</div> : (
        <DataTable
          columns={[
            { key: "name", bold: true },
            { key: "property", render: r => [r.units?.properties?.name, r.units?.unit_number && `Unit ${r.units.unit_number}`].filter(Boolean).join(" · "), sub: true },
            { key: "expires", render: r => r.insurance_expires ? new Date(r.insurance_expires).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "—", flex: 0.8 },
            { key: "status", render: r => { const s = insStatus(r); return <span style={{ fontSize: 11, fontWeight: 600, padding: "2px 8px", borderRadius: 10, background: `${s.color}18`, color: s.color }}>{s.label}</span>; }, flex: 0.6 },
          ]}
          rows={tenants.map(t => ({ ...t, _id: t.id }))}
        />
      )}
    </PageShell>
  );
}

// ── Leasing view — leasing_pipeline prospects for assigned properties ─────
const STAGE_LABELS = {
  vacancy: "Vacancy", inquiry: "Inquiry", showing_scheduled: "Showing Sched.",
  showing_completed: "Showing Done", application_received: "Application",
  screening: "Screening", approved: "Approved", lease_sent: "Lease Sent", move_in: "Move-In",
};
const STAGE_COLORS = {
  inquiry: "#6AAEF0", showing_scheduled: "#F0A430", showing_completed: "#A78BFA",
  application_received: "#C9A968", screening: "#F0A430", approved: "#72B02A",
  lease_sent: "#C9A968", move_in: "#72B02A",
};

export function ManagerLeasing() {
  const [prospects, setProspects] = useState([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    // RLS restricts leasing_pipeline to prospects in this manager's assigned properties.
    supabase
      .from("leasing_pipeline")
      .select("id, prospect_name, email, stage, showing_at, needs_review, created_at, units(unit_number, properties(name))")
      .order("created_at", { ascending: false })
      .then(({ data }) => { setProspects(data || []); setLoading(false); });
  }, []);
  return (
    <PageShell title="Leasing Pipeline">
      {loading ? <div style={{ color: C.textSub, fontSize: 13 }}>Loading…</div> : (
        <DataTable
          columns={[
            { key: "prospect_name", bold: true },
            { key: "property", render: r => [r.units?.properties?.name, r.units?.unit_number && `Unit ${r.units.unit_number}`].filter(Boolean).join(" · ") || "No unit mapped", sub: true },
            { key: "stage", render: r => (
              <span style={{ fontSize: 11, fontWeight: 600, padding: "2px 8px", borderRadius: 10,
                background: `${STAGE_COLORS[r.stage] || C.textMuted}18`, color: STAGE_COLORS[r.stage] || C.textMuted }}>
                {STAGE_LABELS[r.stage] || r.stage}
              </span>
            ), flex: 0.9 },
            { key: "review", render: r => r.needs_review
              ? <span style={{ fontSize: 11, fontWeight: 600, color: C.amber }}>Needs review</span>
              : null, flex: 0.7 },
            { key: "created_at", sub: true, flex: 0.7, render: r => new Date(r.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric" }) },
          ]}
          rows={prospects.map(p => ({ ...p, _id: p.id }))}
        />
      )}
    </PageShell>
  );
}

// ── Inspections view ──────────────────────────────────────────────────────
export function ManagerInspections() {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    supabase.from("inspections")
      .select("id, type, scheduled_date, completed_at, notes, tenant_id, tenants(name, units(unit_number, properties(name)))")
      .order("scheduled_date", { ascending: false })
      .then(({ data }) => { setItems(data || []); setLoading(false); });
  }, []);
  return (
    <PageShell title="Inspections">
      {loading ? <div style={{ color: C.textSub, fontSize: 13 }}>Loading…</div> : (
        <DataTable
          columns={[
            { key: "type", bold: true, render: r => r.type?.replace(/_/g, " ") || "Inspection" },
            { key: "tenant", render: r => r.tenants?.name || "—", sub: true },
            { key: "property", render: r => [r.tenants?.units?.properties?.name, r.tenants?.units?.unit_number && `Unit ${r.tenants.units.unit_number}`].filter(Boolean).join(" · "), sub: true },
            { key: "date", render: r => r.scheduled_date ? new Date(r.scheduled_date).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "—", flex: 0.7 },
            { key: "status", render: r => r.completed_at ? <span style={{ color: C.green, fontSize: 11 }}>Completed</span> : <span style={{ color: C.amber, fontSize: 11 }}>Scheduled</span>, flex: 0.6 },
          ]}
          rows={items.map(r => ({ ...r, _id: r.id }))}
        />
      )}
    </PageShell>
  );
}

// ── Tasks view ────────────────────────────────────────────────────────────
export function ManagerTasks() {
  const navigate = useNavigate();
  return (
    <PageShell title="Tasks">
      <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, padding: "24px", textAlign: "center" }}>
        <div style={{ fontSize: 15, fontWeight: 600, color: C.text, marginBottom: 8 }}>Task Management</div>
        <div style={{ fontSize: 13, color: C.textSub, marginBottom: 16 }}>Track follow-ups and to-dos across your assigned properties. Use Owner Approvals for decisions that require owner sign-off.</div>
        <button onClick={() => navigate("/manager/approvals")}
          style={{ background: C.action, color: C.onGold, border: "none", borderRadius: 8, padding: "9px 16px", fontSize: 13, fontWeight: 600, cursor: "pointer", fontFamily: "var(--m-font)" }}>
          View Approval Requests
        </button>
      </div>
    </PageShell>
  );
}
