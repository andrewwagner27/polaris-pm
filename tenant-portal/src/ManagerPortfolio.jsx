/**
 * Portfolio — properties, tenants, and insurance in one workspace.
 * Tabs: Properties · Tenants · Insurance
 */
import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "./supabase";
import { DARK as C } from "./lib/tokens";
import ManagerLayout from "./ManagerLayout";

function Pill({ label, color }) {
  return <span style={{ fontSize: 10, fontWeight: 600, padding: "2px 8px", borderRadius: 10, background: `${color}18`, color }}>{label}</span>;
}

function TabBar({ tabs, active, onChange }) {
  return (
    <div style={{ display: "flex", gap: 2, background: C.raised, borderRadius: 8, padding: 3, border: `1px solid ${C.border}`, alignSelf: "flex-start" }}>
      {tabs.map(t => (
        <button key={t.key} onClick={() => onChange(t.key)}
          style={{ background: active === t.key ? C.surface : "transparent", border: `1px solid ${active === t.key ? C.border : "transparent"}`, color: active === t.key ? C.text : C.textSub, borderRadius: 6, padding: "5px 16px", fontSize: 12, fontWeight: active === t.key ? 600 : 400, cursor: "pointer", fontFamily: "var(--m-font)", transition: "all 0.1s" }}>
          {t.label}{t.count > 0 ? ` (${t.count})` : ""}
        </button>
      ))}
    </div>
  );
}

function Row({ children, onClick, last }) {
  return (
    <div onClick={onClick}
      style={{ display: "flex", alignItems: "center", gap: 12, padding: "13px 16px", borderBottom: last ? "none" : `1px solid ${C.border}`, cursor: onClick ? "pointer" : "default", transition: "background 0.1s" }}
      onMouseOver={e => onClick && (e.currentTarget.style.background = C.raised)}
      onMouseOut={e => (e.currentTarget.style.background = "transparent")}>
      {children}
      {onClick && <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ color: C.textMuted, flexShrink: 0 }}><path d="M9 18l6-6-6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg>}
    </div>
  );
}

function Empty({ msg }) {
  return <div style={{ padding: 32, textAlign: "center", color: C.textSub, fontSize: 13 }}>{msg}</div>;
}

// ── Properties tab ────────────────────────────────────────────────────────
function PropertiesTab() {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    supabase.from("properties")
      .select("id, name, address, city, state, property_code, units(id, tenants(id, status))")
      .order("name")
      .then(({ data }) => { setItems(data || []); setLoading(false); });
  }, []);
  if (loading) return <div style={{ padding: 20, color: C.textSub, fontSize: 13 }}>Loading…</div>;
  if (!items.length) return <Empty msg="No properties"/>;
  return (
    <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, overflow: "hidden" }}>
      {items.map((p, i) => {
        const units = p.units || [];
        const occupied = units.filter(u => u.tenants?.some(t => t.status === "active")).length;
        return (
          <Row key={p.id} last={i === items.length - 1}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: C.text }}>{p.name}</div>
              <div style={{ fontSize: 11, color: C.textSub, marginTop: 2 }}>
                {[p.address, p.city, p.state].filter(Boolean).join(", ")}
              </div>
            </div>
            <div style={{ fontSize: 12, color: C.textSub, whiteSpace: "nowrap" }}>
              {occupied}/{units.length} occupied
            </div>
            {p.property_code && <Pill label={p.property_code} color={C.textMuted}/>}
          </Row>
        );
      })}
    </div>
  );
}

// ── Tenants tab ───────────────────────────────────────────────────────────
function TenantsTab() {
  const navigate = useNavigate();
  const [tenants, setTenants] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState(null);
  const today = new Date();

  useEffect(() => {
    supabase.from("tenants")
      .select("id, name, email, phone, status, lease_start, lease_end, rent_due_day, autopay_enabled, insurance_url, insurance_expires, notes, emergency_contact_name, emergency_contact_phone, units(unit_number, properties(name))")
      .neq("status", "inactive")
      .order("name")
      .then(({ data }) => { setTenants(data || []); setLoading(false); });
  }, []);

  function leaseTag(t) {
    if (!t.lease_end) return null;
    const days = Math.ceil((new Date(t.lease_end) - today) / 86400000);
    if (days < 0) return { label: "Expired", color: C.red };
    if (days <= 30) return { label: `${days}d left`, color: C.red };
    if (days <= 90) return { label: `${days}d left`, color: C.amber };
    return null;
  }

  const filtered = tenants.filter(t =>
    !search || [t.name, t.email, t.units?.unit_number].some(v => v?.toLowerCase().includes(search.toLowerCase()))
  );

  if (selected) {
    const lt = leaseTag(selected);
    return (
      <div>
        <button onClick={() => setSelected(null)} style={{ background: "none", border: "none", color: C.action, fontSize: 13, cursor: "pointer", padding: "0 0 14px", fontFamily: "var(--m-font)" }}>← Back to Tenants</button>
        <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, overflow: "hidden" }}>
          <div style={{ padding: "16px 20px", borderBottom: `1px solid ${C.border}`, display: "flex", alignItems: "center", gap: 12 }}>
            <div style={{ width: 44, height: 44, borderRadius: "50%", background: "rgba(106,174,240,0.15)", border: "1px solid rgba(106,174,240,0.25)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 16, fontWeight: 600, color: C.blue }}>
              {selected.name?.split(" ").map(w => w[0]).join("").slice(0,2).toUpperCase()}
            </div>
            <div>
              <div style={{ fontSize: 15, fontWeight: 600, color: C.text }}>{selected.name}</div>
              <div style={{ fontSize: 12, color: C.textSub }}>
                {[selected.units?.properties?.name, selected.units?.unit_number && `Unit ${selected.units.unit_number}`].filter(Boolean).join(" · ")}
              </div>
            </div>
            {lt && <Pill label={lt.label} color={lt.color}/>}
          </div>
          <div style={{ padding: "14px 20px", display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            {[
              ["Email", selected.email], ["Phone", selected.phone],
              ["Lease start", selected.lease_start ? new Date(selected.lease_start).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : null],
              ["Lease end", selected.lease_end ? new Date(selected.lease_end).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : null],
              ["Rent due", selected.rent_due_day ? `Day ${selected.rent_due_day}` : null],
              ["Autopay", selected.autopay_enabled ? "Enabled" : "Manual"],
              ["Emergency contact", selected.emergency_contact_name],
              ["Emergency phone", selected.emergency_contact_phone],
            ].filter(([, v]) => v).map(([label, value]) => (
              <div key={label}>
                <div style={{ fontSize: 10, color: C.textMuted, marginBottom: 2 }}>{label}</div>
                <div style={{ fontSize: 13, color: C.text }}>{value}</div>
              </div>
            ))}
          </div>
          {selected.notes && (
            <div style={{ padding: "12px 20px", borderTop: `1px solid ${C.border}` }}>
              <div style={{ fontSize: 10, color: C.textMuted, marginBottom: 4 }}>Notes</div>
              <div style={{ fontSize: 13, color: C.textSub }}>{selected.notes}</div>
            </div>
          )}
          <div style={{ padding: "12px 20px", borderTop: `1px solid ${C.border}` }}>
            <button onClick={() => navigate("/manager/inbox")}
              style={{ background: C.goldDim, border: `1px solid ${C.action}30`, color: C.action, borderRadius: 7, padding: "7px 14px", fontSize: 12, fontWeight: 600, cursor: "pointer", fontFamily: "var(--m-font)" }}>
              Message this tenant →
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (loading) return <div style={{ padding: 20, color: C.textSub, fontSize: 13 }}>Loading…</div>;
  return (
    <div>
      <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search by name, email, unit…"
        style={{ width: "100%", background: C.raised, border: `1px solid ${C.border}`, borderRadius: 7, padding: "8px 12px", fontSize: 13, color: C.text, fontFamily: "var(--m-font)", outline: "none", marginBottom: 12 }}
      />
      {!filtered.length ? <Empty msg="No tenants found"/> : (
        <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, overflow: "hidden" }}>
          {filtered.map((t, i) => {
            const lt = leaseTag(t);
            return (
              <Row key={t.id} last={i === filtered.length - 1} onClick={() => setSelected(t)}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 500, color: C.text }}>{t.name}</div>
                  <div style={{ fontSize: 11, color: C.textSub, marginTop: 2 }}>
                    {[t.units?.properties?.name, t.units?.unit_number && `Unit ${t.units.unit_number}`].filter(Boolean).join(" · ")}
                  </div>
                </div>
                {lt && <Pill label={lt.label} color={lt.color}/>}
                <Pill label={t.autopay_enabled ? "Autopay" : "Manual"} color={t.autopay_enabled ? C.green : C.amber}/>
              </Row>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ── Insurance tab ─────────────────────────────────────────────────────────
function InsuranceTab() {
  const [tenants, setTenants] = useState([]);
  const [loading, setLoading] = useState(true);
  const today = new Date();
  const in30 = new Date(Date.now() + 30 * 86400000);

  useEffect(() => {
    supabase.from("tenants")
      .select("id, name, insurance_url, insurance_expires, units(unit_number, properties(name))")
      .neq("status", "inactive")
      .order("insurance_expires", { ascending: true, nullsFirst: true })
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

  if (loading) return <div style={{ padding: 20, color: C.textSub, fontSize: 13 }}>Loading…</div>;
  if (!tenants.length) return <Empty msg="No tenants"/>;

  const exceptions = tenants.filter(t => insStatus(t).label !== "Current");
  const current = tenants.filter(t => insStatus(t).label === "Current");

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      {exceptions.length > 0 && (
        <div>
          <div style={{ fontSize: 12, fontWeight: 600, color: C.red, marginBottom: 8, display: "flex", alignItems: "center", gap: 6 }}>
            <span style={{ display: "inline-block", width: 6, height: 6, borderRadius: "50%", background: C.red }}/>
            Exceptions ({exceptions.length})
          </div>
          <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, overflow: "hidden" }}>
            {exceptions.map((t, i) => {
              const s = insStatus(t);
              return (
                <Row key={t.id} last={i === exceptions.length - 1}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 500, color: C.text }}>{t.name}</div>
                    <div style={{ fontSize: 11, color: C.textSub, marginTop: 2 }}>
                      {[t.units?.properties?.name, t.units?.unit_number && `Unit ${t.units.unit_number}`].filter(Boolean).join(" · ")}
                    </div>
                  </div>
                  <div style={{ fontSize: 11, color: C.textSub }}>
                    {t.insurance_url ? (t.insurance_expires ? new Date(t.insurance_expires).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "No expiry on file") : "No document on file"}
                  </div>
                  <Pill label={s.label} color={s.color}/>
                </Row>
              );
            })}
          </div>
        </div>
      )}
      {current.length > 0 && (
        <div>
          <div style={{ fontSize: 12, fontWeight: 600, color: C.textMuted, marginBottom: 8 }}>Current ({current.length})</div>
          <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, overflow: "hidden" }}>
            {current.map((t, i) => (
              <Row key={t.id} last={i === current.length - 1}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13, color: C.text }}>{t.name}</div>
                  <div style={{ fontSize: 11, color: C.textSub }}>
                    {[t.units?.properties?.name, t.units?.unit_number && `Unit ${t.units.unit_number}`].filter(Boolean).join(" · ")}
                  </div>
                </div>
                <div style={{ fontSize: 11, color: C.textSub }}>
                  Expires {new Date(t.insurance_expires).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                </div>
                <Pill label="Current" color={C.green}/>
              </Row>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ── Main ──────────────────────────────────────────────────────────────────
export default function ManagerPortfolio() {
  const [tab, setTab] = useState("properties");
  const [counts, setCounts] = useState({ properties: 0, tenants: 0, insurance: 0 });

  useEffect(() => {
    Promise.all([
      supabase.from("properties").select("id", { count: "exact", head: true }),
      supabase.from("tenants").select("id", { count: "exact", head: true }).neq("status", "inactive"),
      supabase.from("tenants").select("id", { count: "exact", head: true }).neq("status", "inactive")
        .or(`insurance_url.is.null,insurance_expires.lte.${new Date(Date.now() + 30 * 86400000).toISOString().split("T")[0]}`),
    ]).then(([p, t, ins]) => {
      setCounts({ properties: p.count || 0, tenants: t.count || 0, insurance: ins.count || 0 });
    });
  }, []);

  return (
    <ManagerLayout>
      <div style={{ padding: "20px 24px 80px", maxWidth: 920, margin: "0 auto" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 18, flexWrap: "wrap", gap: 10 }}>
          <h1 style={{ fontSize: "var(--m-fs-title)", fontWeight: 600, color: C.text, margin: 0 }}>Portfolio</h1>
          <TabBar
            tabs={[
              { key: "properties", label: "Properties", count: 0 },
              { key: "tenants", label: "Tenants", count: 0 },
              { key: "insurance", label: "Insurance", count: counts.insurance },
            ]}
            active={tab}
            onChange={setTab}
          />
        </div>
        {tab === "properties" && <PropertiesTab/>}
        {tab === "tenants"    && <TenantsTab/>}
        {tab === "insurance"  && <InsuranceTab/>}
      </div>
    </ManagerLayout>
  );
}
