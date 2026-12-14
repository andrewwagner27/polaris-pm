/**
 * Rent — exception-focused view of tenant rent status.
 * Read-only: managers cannot modify financial records or waive balances.
 * Uses ledger data to identify overdue, partial, and upcoming rent.
 */
import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "./supabase";
import { DARK as C } from "./lib/tokens";
import ManagerLayout from "./ManagerLayout";

const fmt = (cents) => cents != null ? `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}` : "—";

function Pill({ label, color }) {
  return <span style={{ fontSize: 10, fontWeight: 600, padding: "2px 8px", borderRadius: 10, background: `${color}18`, color, flexShrink: 0 }}>{label}</span>;
}

function Row({ children, last }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "13px 16px", borderBottom: last ? "none" : `1px solid ${C.border}` }}>
      {children}
    </div>
  );
}

export default function ManagerRentView() {
  const navigate = useNavigate();
  const [tenants, setTenants] = useState([]);
  const [ledger, setLedger] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState("exceptions");

  useEffect(() => {
    Promise.all([
      supabase.from("tenants")
        .select("id, name, rent_due_day, autopay_enabled, status, units(unit_number, properties(name))")
        .neq("status", "inactive")
        .order("name"),
      supabase.from("tenant_ledger_entries")
        .select("tenant_id, type, amount_cents, description, entry_date, status")
        .in("type", ["rent_charge", "payment", "partial_payment", "late_fee"])
        .gte("entry_date", new Date(Date.now() - 90 * 86400000).toISOString().split("T")[0])
        .order("entry_date", { ascending: false }),
    ]).then(([{ data: t }, { data: l }]) => {
      setTenants(t || []);
      setLedger(l || []);
      setLoading(false);
    });
  }, []);

  // Compute per-tenant balance from ledger
  function tenantStatus(t) {
    const entries = ledger.filter(e => e.tenant_id === t.id);
    const charges = entries.filter(e => ["rent_charge","late_fee"].includes(e.type)).reduce((s, e) => s + (e.amount_cents || 0), 0);
    const payments = entries.filter(e => ["payment","partial_payment"].includes(e.type)).reduce((s, e) => s + (e.amount_cents || 0), 0);
    const balance = charges - payments;
    const today = new Date();
    const dueDay = t.rent_due_day || 1;
    const nextDue = new Date(today.getFullYear(), today.getMonth(), dueDay);
    if (nextDue < today) nextDue.setMonth(nextDue.getMonth() + 1);
    const daysUntilDue = Math.ceil((nextDue - today) / 86400000);

    if (balance > 0) {
      const isPartial = payments > 0 && charges > payments;
      return { label: isPartial ? "Partial" : "Outstanding", color: isPartial ? C.amber : C.red, balance };
    }
    if (daysUntilDue <= 7) return { label: `Due in ${daysUntilDue}d`, color: C.blue, balance: 0 };
    return { label: "Current", color: C.green, balance: 0 };
  }

  const enriched = tenants.map(t => ({ ...t, _status: tenantStatus(t) }));
  const exceptions = enriched.filter(t => ["Outstanding","Partial"].includes(t._status.label));
  const upcoming   = enriched.filter(t => t._status.label.startsWith("Due in"));
  const current    = enriched.filter(t => t._status.label === "Current");

  const display = filter === "exceptions" ? exceptions
    : filter === "upcoming" ? upcoming
    : filter === "current" ? current
    : enriched;

  return (
    <ManagerLayout>
      <div style={{ padding: "20px 24px 80px", maxWidth: 860, margin: "0 auto" }}>
        <h1 style={{ fontSize: "var(--m-fs-title)", fontWeight: 600, color: C.text, margin: "0 0 6px" }}>Rent</h1>
        <div style={{ background: "rgba(227,154,53,0.08)", border: `1px solid rgba(227,154,53,0.2)`, borderRadius: 7, padding: "8px 12px", fontSize: 12, color: C.amber, marginBottom: 14 }}>
          Read-only view. To adjust rent or waive balances, submit an Owner Approval Request.
        </div>

        {/* Summary row */}
        {!loading && (
          <div style={{ display: "flex", gap: 10, marginBottom: 16, flexWrap: "wrap" }}>
            {[
              { label: "Outstanding", count: exceptions.filter(t => t._status.label === "Outstanding").length, color: C.red, f: "exceptions" },
              { label: "Partial", count: exceptions.filter(t => t._status.label === "Partial").length, color: C.amber, f: "exceptions" },
              { label: "Due soon", count: upcoming.length, color: C.blue, f: "upcoming" },
              { label: "Current", count: current.length, color: C.green, f: "current" },
            ].map(s => (
              <div key={s.label} onClick={() => setFilter(s.f)}
                style={{ flex: 1, minWidth: 100, background: C.surface, border: `1px solid ${filter === s.f ? s.color + "50" : C.border}`, borderRadius: 10, padding: "12px 14px", cursor: "pointer", transition: "border-color 0.1s" }}>
                <div style={{ fontSize: 20, fontWeight: 600, color: s.count > 0 ? s.color : C.textMuted, fontVariantNumeric: "tabular-nums" }}>{s.count}</div>
                <div style={{ fontSize: 11, color: C.textSub, marginTop: 2 }}>{s.label}</div>
              </div>
            ))}
          </div>
        )}

        {/* Filter bar */}
        <div style={{ display: "flex", gap: 6, marginBottom: 14, flexWrap: "wrap" }}>
          {[
            { key: "exceptions", label: "Exceptions" },
            { key: "upcoming",   label: "Due soon" },
            { key: "current",    label: "Current" },
            { key: "all",        label: "All" },
          ].map(f => (
            <button key={f.key} onClick={() => setFilter(f.key)}
              style={{ background: filter === f.key ? C.goldDim : C.raised, border: `1px solid ${filter === f.key ? C.action : C.border}`, color: filter === f.key ? C.action : C.textSub, borderRadius: 20, padding: "5px 14px", fontSize: 12, fontWeight: filter === f.key ? 600 : 400, cursor: "pointer", fontFamily: "var(--m-font)" }}>
              {f.label}
            </button>
          ))}
        </div>

        {loading ? (
          <div style={{ color: C.textSub, fontSize: 13, padding: 20 }}>Loading…</div>
        ) : display.length === 0 ? (
          <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, padding: 32, textAlign: "center", color: C.textSub, fontSize: 13 }}>
            {filter === "exceptions" ? "No outstanding rent — all clear ✓" : "No tenants in this category"}
          </div>
        ) : (
          <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, overflow: "hidden" }}>
            {display.map((t, i) => (
              <Row key={t.id} last={i === display.length - 1}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 500, color: C.text }}>{t.name}</div>
                  <div style={{ fontSize: 11, color: C.textSub, marginTop: 2 }}>
                    {[t.units?.properties?.name, t.units?.unit_number && `Unit ${t.units.unit_number}`].filter(Boolean).join(" · ")}
                    {t.rent_due_day && ` · Due day ${t.rent_due_day}`}
                  </div>
                </div>
                {t._status.balance > 0 && (
                  <div style={{ fontSize: 13, fontWeight: 600, color: C.red, fontVariantNumeric: "tabular-nums" }}>{fmt(t._status.balance)}</div>
                )}
                <Pill label={t._status.label} color={t._status.color}/>
                <Pill label={t.autopay_enabled ? "Autopay" : "Manual"} color={t.autopay_enabled ? C.green : C.textMuted}/>
                <button onClick={() => navigate("/manager/inbox")}
                  style={{ background: "none", border: "none", color: C.action, fontSize: 12, cursor: "pointer", fontFamily: "var(--m-font)", padding: 0, whiteSpace: "nowrap" }}>
                  Message →
                </button>
              </Row>
            ))}
          </div>
        )}
      </div>
    </ManagerLayout>
  );
}
