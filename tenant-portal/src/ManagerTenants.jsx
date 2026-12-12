/**
 * Manager tenant roster — read-only overview of assigned property tenants.
 * Shows lease status, rent day, autopay, insurance, and emergency contacts.
 * Managers cannot edit financial fields, rent amounts, or security deposits.
 */
import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { supabase } from "./supabase";
import { DARK as C } from "./lib/tokens";
import { usePropertyScope, ALL } from "./lib/propertyScope";
import ManagerLayout from "./ManagerLayout";

function StatusPill({ status }) {
  const color = status === "active" ? C.green : status === "inactive" ? C.textMuted : C.amber;
  return <span style={{ fontSize: 10, fontWeight: 600, padding: "2px 8px", borderRadius: 10, background: `${color}18`, color }}>{status}</span>;
}

function InfoRow({ label, value }) {
  if (!value) return null;
  return (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", padding: "5px 0", borderBottom: `1px solid ${C.border}` }}>
      <span style={{ fontSize: 11, color: C.textSub }}>{label}</span>
      <span style={{ fontSize: 12, color: C.text, textAlign: "right", maxWidth: "60%" }}>{value}</span>
    </div>
  );
}

export default function ManagerTenants() {
  const { selectedPropertyId } = usePropertyScope();
  const navigate = useNavigate();
  const [tenants, setTenants] = useState([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState(null);
  const [search, setSearch]   = useState("");

  useEffect(() => {
    setLoading(true);
    supabase.from("tenants")
      .select(`id, name, email, phone, status, lease_start, lease_end, rent_due_day, autopay_enabled, insurance_url, insurance_expires, notes, emergency_contact_name, emergency_contact_phone,
        units(unit_number, properties(name))`)
      .neq("status", "inactive")
      .order("name")
      .then(({ data }) => {
        setTenants(data || []);
        setLoading(false);
      });
  }, [selectedPropertyId]);

  const filtered = tenants.filter(t =>
    !search || t.name?.toLowerCase().includes(search.toLowerCase()) ||
    t.email?.toLowerCase().includes(search.toLowerCase()) ||
    t.units?.unit_number?.toLowerCase().includes(search.toLowerCase())
  );

  const today = new Date();
  function leaseStatus(t) {
    if (!t.lease_end) return null;
    const end = new Date(t.lease_end);
    const days = Math.ceil((end - today) / 86400000);
    if (days < 0) return { label: "Expired", color: C.red };
    if (days <= 30) return { label: `${days}d left`, color: C.red };
    if (days <= 90) return { label: `${days}d left`, color: C.amber };
    return null;
  }

  if (selected) {
    const ls = leaseStatus(selected);
    return (
      <ManagerLayout>
        <div style={{ padding: "20px 24px 80px", maxWidth: 600, margin: "0 auto" }}>
          <button onClick={() => setSelected(null)} style={{ background: "none", border: "none", color: C.action, fontSize: 13, cursor: "pointer", padding: 0, marginBottom: 16, fontFamily: "var(--m-font)" }}>← Back</button>
          <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 20 }}>
            <div style={{ width: 48, height: 48, borderRadius: "50%", background: "rgba(106,174,240,0.15)", border: "1px solid rgba(106,174,240,0.25)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 18, fontWeight: 600, color: C.blue }}>
              {selected.name?.split(" ").map(w => w[0]).join("").slice(0, 2).toUpperCase()}
            </div>
            <div>
              <h1 style={{ fontSize: 18, fontWeight: 600, color: C.text, margin: 0 }}>{selected.name}</h1>
              <div style={{ fontSize: 12, color: C.textSub, marginTop: 2 }}>
                {[selected.units?.properties?.name, selected.units?.unit_number && `Unit ${selected.units.unit_number}`].filter(Boolean).join(" · ")}
              </div>
            </div>
            <StatusPill status={selected.status}/>
          </div>

          <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, padding: "14px 16px", marginBottom: 14 }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: C.textMuted, letterSpacing: "0.1em", marginBottom: 10 }}>CONTACT</div>
            <InfoRow label="Email" value={selected.email}/>
            <InfoRow label="Phone" value={selected.phone}/>
            <InfoRow label="Emergency contact" value={selected.emergency_contact_name}/>
            <InfoRow label="Emergency phone" value={selected.emergency_contact_phone}/>
          </div>

          <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, padding: "14px 16px", marginBottom: 14 }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: C.textMuted, letterSpacing: "0.1em", marginBottom: 10 }}>LEASE</div>
            <InfoRow label="Start" value={selected.lease_start && new Date(selected.lease_start).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}/>
            <InfoRow label="End" value={selected.lease_end && (
              <span style={{ color: ls?.color || C.text }}>
                {new Date(selected.lease_end).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}
                {ls && ` (${ls.label})`}
              </span>
            )}/>
            <InfoRow label="Rent due day" value={selected.rent_due_day ? `Day ${selected.rent_due_day}` : null}/>
            <InfoRow label="Autopay" value={selected.autopay_enabled ? "✓ Enabled" : "Not enrolled"}/>
          </div>

          <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, padding: "14px 16px", marginBottom: 14 }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: C.textMuted, letterSpacing: "0.1em", marginBottom: 10 }}>INSURANCE</div>
            {selected.insurance_url ? (
              <>
                <InfoRow label="Policy on file" value="Yes"/>
                <InfoRow label="Expires" value={selected.insurance_expires && new Date(selected.insurance_expires).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}/>
                <a href={selected.insurance_url} target="_blank" rel="noopener noreferrer" style={{ display: "inline-block", marginTop: 8, fontSize: 12, color: C.action }}>View policy →</a>
              </>
            ) : (
              <div style={{ fontSize: 12, color: C.red }}>No insurance on file</div>
            )}
          </div>

          {selected.notes && (
            <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, padding: "14px 16px", marginBottom: 14 }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: C.textMuted, letterSpacing: "0.1em", marginBottom: 8 }}>NOTES</div>
              <div style={{ fontSize: 13, color: C.textSub, lineHeight: 1.6 }}>{selected.notes}</div>
            </div>
          )}

          <div style={{ display: "flex", gap: 10 }}>
            <button onClick={() => navigate("/manager/messages")}
              style={{ background: C.raised, border: `1px solid ${C.border}`, borderRadius: 8, padding: "9px 16px", fontSize: 13, color: C.action, cursor: "pointer", fontFamily: "var(--m-font)", fontWeight: 500 }}>
              Send Message
            </button>
            <button onClick={() => navigate("/manager/maintenance")}
              style={{ background: C.raised, border: `1px solid ${C.border}`, borderRadius: 8, padding: "9px 16px", fontSize: 13, color: C.action, cursor: "pointer", fontFamily: "var(--m-font)", fontWeight: 500 }}>
              Maintenance
            </button>
          </div>
        </div>
      </ManagerLayout>
    );
  }

  return (
    <ManagerLayout>
      <div style={{ padding: "20px 24px 80px", maxWidth: 860, margin: "0 auto" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 18, gap: 12 }}>
          <h1 style={{ fontSize: "var(--m-fs-title)", fontWeight: 600, color: C.text, margin: 0 }}>Tenants</h1>
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search…"
            style={{ background: C.raised, border: `1px solid ${C.borderStrong}`, borderRadius: 8, padding: "8px 12px", color: C.text, fontSize: 13, fontFamily: "var(--m-font)", width: 200 }}/>
        </div>

        {loading ? (
          <div style={{ color: C.textSub, fontSize: 13, padding: 20 }}>Loading…</div>
        ) : filtered.length === 0 ? (
          <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, padding: 32, textAlign: "center", color: C.textSub, fontSize: 13 }}>
            No tenants found
          </div>
        ) : (
          <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, overflow: "hidden" }}>
            {filtered.map((t, i) => {
              const ls = leaseStatus(t);
              return (
                <div key={t.id} onClick={() => setSelected(t)}
                  style={{ display: "flex", alignItems: "center", gap: 12, padding: "13px 16px", borderBottom: i < filtered.length - 1 ? `1px solid ${C.border}` : "none", cursor: "pointer", transition: "background 0.1s" }}
                  onMouseOver={e => e.currentTarget.style.background = C.raised}
                  onMouseOut={e => e.currentTarget.style.background = "transparent"}>
                  <div style={{ width: 36, height: 36, borderRadius: "50%", background: "rgba(106,174,240,0.15)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 13, fontWeight: 600, color: C.blue, flexShrink: 0 }}>
                    {t.name?.split(" ").map(w => w[0]).join("").slice(0, 2).toUpperCase()}
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 500, color: C.text }}>{t.name}</div>
                    <div style={{ fontSize: 11, color: C.textSub }}>
                      {[t.units?.properties?.name, t.units?.unit_number && `Unit ${t.units.unit_number}`].filter(Boolean).join(" · ")}
                    </div>
                  </div>
                  {ls && <span style={{ fontSize: 10, fontWeight: 600, padding: "2px 8px", borderRadius: 10, background: `${ls.color}18`, color: ls.color, flexShrink: 0 }}>{ls.label}</span>}
                  {!t.insurance_url && <span style={{ fontSize: 10, fontWeight: 600, padding: "2px 8px", borderRadius: 10, background: `${C.red}18`, color: C.red, flexShrink: 0 }}>No ins.</span>}
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ color: C.textMuted, flexShrink: 0 }}><path d="M9 18l6-6-6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </ManagerLayout>
  );
}
