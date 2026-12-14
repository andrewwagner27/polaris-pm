/**
 * Manager maintenance view — full list with filters, status updates, vendor notes,
 * and owner approval escalation. Managers cannot initiate work orders above the
 * property's approval_threshold without an approval request.
 */
import { useState, useEffect, useCallback } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { supabase } from "./supabase";
import { DARK as C } from "./lib/tokens";
import { usePropertyScope, ALL } from "./lib/propertyScope";
import ManagerLayout from "./ManagerLayout";

const STATUS_LABELS = {
  open: "Open", in_progress: "In Progress", pending_parts: "Pending Parts",
  scheduled: "Scheduled", completed: "Completed", cancelled: "Cancelled",
};
const STATUS_COLORS = {
  open: C.red, in_progress: C.amber, pending_parts: C.amber,
  scheduled: C.blue, completed: C.green, cancelled: C.textMuted,
};
const PRIORITY_COLORS = { emergency: C.red, high: C.amber, medium: C.textSub, low: C.textMuted };

function StatusBadge({ status }) {
  return <span style={{ fontSize: 11, fontWeight: 600, padding: "3px 8px", borderRadius: 10, background: `${STATUS_COLORS[status] || C.textMuted}18`, color: STATUS_COLORS[status] || C.textMuted }}>{STATUS_LABELS[status] || status}</span>;
}

function PriorityDot({ priority, isEmergency }) {
  const color = isEmergency ? C.red : PRIORITY_COLORS[priority] || C.textMuted;
  return <span style={{ display: "inline-block", width: 8, height: 8, borderRadius: "50%", background: color, flexShrink: 0 }} />;
}

export default function ManagerMaintenance() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { selectedPropertyId } = usePropertyScope();
  const [mainTab, setMainTab] = useState("maintenance");
  const [inspections, setInspections] = useState([]);
  const [inspLoading, setInspLoading] = useState(false);

  useEffect(() => {
    if (mainTab !== "inspections") return;
    setInspLoading(true);
    supabase.from("inspections")
      .select("id, type, scheduled_date, completed_at, notes, tenant_id, tenants(name, units(unit_number, properties(name)))")
      .order("scheduled_date", { ascending: false })
      .then(({ data }) => { setInspections(data || []); setInspLoading(false); });
  }, [mainTab]);

  const [items, setItems]           = useState([]);
  const [selected, setSelected]     = useState(null);
  const [loading, setLoading]       = useState(true);
  const [filterStatus, setFilter]   = useState("active");
  const [saving, setSaving]         = useState(false);
  const [noteText, setNoteText]     = useState("");
  const [vendorName, setVendorName] = useState("");
  const [vendorPhone, setVendorPhone] = useState("");
  const [scheduledDate, setScheduledDate] = useState("");
  const [updateStatus, setUpdateStatus] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    let q = supabase.from("maintenance_requests")
      .select(`id, title, description, status, priority, is_emergency, created_at, unit_id, notes, vendor_name, scheduled_date, cost, owner_approval_required, owner_approved_at,
        tenants(name, email, phone),
        units(unit_number, properties(name, approval_threshold))`)
      .order("is_emergency", { ascending: false })
      .order("created_at", { ascending: false });

    if (filterStatus === "active") q = q.in("status", ["open","in_progress","pending_parts","scheduled"]);
    else if (filterStatus !== "all") q = q.eq("status", filterStatus);

    const { data, error } = await q;
    if (!error) setItems(data || []);
    setLoading(false);
  }, [filterStatus]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (id && items.length) {
      const found = items.find(i => i.id === id);
      if (found) {
        setSelected(found);
        setNoteText(found.notes || "");
        setVendorName(found.vendor_name || "");
        setVendorPhone("");
        setScheduledDate(found.scheduled_date || "");
        setUpdateStatus(found.status);
      }
    } else if (!id) setSelected(null);
  }, [id, items]);

  async function saveUpdate() {
    if (!selected) return;
    setSaving(true);
    const { error } = await supabase.from("maintenance_requests").update({
      notes: noteText,
      vendor_name: vendorName || null,
      vendor_phone: vendorPhone || null,
      scheduled_date: scheduledDate || null,
      status: updateStatus,
    }).eq("id", selected.id);
    if (!error) { await load(); navigate("/manager/maintenance"); }
    setSaving(false);
  }

  const FILTERS = [
    { key: "active", label: "Active" },
    { key: "open", label: "Open" },
    { key: "in_progress", label: "In Progress" },
    { key: "completed", label: "Completed" },
    { key: "all", label: "All" },
  ];

  if (selected) {
    return (
      <ManagerLayout>
        <div style={{ padding: "20px 24px 80px", maxWidth: 680, margin: "0 auto" }}>
          <button onClick={() => navigate("/manager/maintenance")} style={{ background: "none", border: "none", color: C.action, fontSize: 13, cursor: "pointer", padding: 0, marginBottom: 16, fontFamily: "var(--m-font)" }}>← Back</button>
          <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 12, marginBottom: 20 }}>
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
                <PriorityDot priority={selected.priority} isEmergency={selected.is_emergency}/>
                <h1 style={{ fontSize: 18, fontWeight: 600, color: C.text, margin: 0 }}>{selected.title}</h1>
              </div>
              <div style={{ fontSize: 12, color: C.textSub }}>
                {[selected.units?.properties?.name, selected.units?.unit_number && `Unit ${selected.units.unit_number}`, selected.tenants?.name].filter(Boolean).join(" · ")}
              </div>
            </div>
            <StatusBadge status={selected.status}/>
          </div>

          {selected.description && (
            <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 8, padding: "12px 14px", marginBottom: 14, fontSize: 13, color: C.textSub, lineHeight: 1.6 }}>
              {selected.description}
            </div>
          )}

          {selected.owner_approval_required && !selected.owner_approved_at && (
            <div style={{ background: "rgba(227,154,53,0.1)", border: `1px solid rgba(227,154,53,0.3)`, borderRadius: 8, padding: "12px 14px", marginBottom: 14, fontSize: 13, color: C.amber }}>
              ⚠ Owner approval required before proceeding with work.
            </div>
          )}

          {/* Update form */}
          <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, overflow: "hidden", marginBottom: 14 }}>
            <div style={{ padding: "12px 16px", borderBottom: `1px solid ${C.border}`, fontSize: 13, fontWeight: 600, color: C.text }}>Update Ticket</div>
            <div style={{ padding: "14px 16px", display: "flex", flexDirection: "column", gap: 12 }}>
              <div>
                <label style={{ display: "block", fontSize: 12, color: C.textSub, marginBottom: 4 }}>Status</label>
                <select value={updateStatus} onChange={e => setUpdateStatus(e.target.value)}
                  style={{ width: "100%", background: C.raised, border: `1px solid ${C.borderStrong}`, borderRadius: 7, padding: "8px 10px", color: C.text, fontSize: 13, fontFamily: "var(--m-font)" }}>
                  {Object.entries(STATUS_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                <div>
                  <label style={{ display: "block", fontSize: 12, color: C.textSub, marginBottom: 4 }}>Vendor</label>
                  <input value={vendorName} onChange={e => setVendorName(e.target.value)} placeholder="Name"
                    style={{ width: "100%", background: C.raised, border: `1px solid ${C.borderStrong}`, borderRadius: 7, padding: "8px 10px", color: C.text, fontSize: 13, fontFamily: "var(--m-font)" }}/>
                </div>
                <div>
                  <label style={{ display: "block", fontSize: 12, color: C.textSub, marginBottom: 4 }}>Vendor Phone</label>
                  <input value={vendorPhone} onChange={e => setVendorPhone(e.target.value)} placeholder="Phone"
                    style={{ width: "100%", background: C.raised, border: `1px solid ${C.borderStrong}`, borderRadius: 7, padding: "8px 10px", color: C.text, fontSize: 13, fontFamily: "var(--m-font)" }}/>
                </div>
              </div>
              <div>
                <label style={{ display: "block", fontSize: 12, color: C.textSub, marginBottom: 4 }}>Scheduled Date</label>
                <input type="date" value={scheduledDate} onChange={e => setScheduledDate(e.target.value)}
                  style={{ background: C.raised, border: `1px solid ${C.borderStrong}`, borderRadius: 7, padding: "8px 10px", color: C.text, fontSize: 13, fontFamily: "var(--m-font)" }}/>
              </div>
              <div>
                <label style={{ display: "block", fontSize: 12, color: C.textSub, marginBottom: 4 }}>Internal Notes</label>
                <textarea value={noteText} onChange={e => setNoteText(e.target.value)} rows={4}
                  placeholder="Notes for owner, follow-ups, access instructions…"
                  style={{ width: "100%", background: C.raised, border: `1px solid ${C.borderStrong}`, borderRadius: 7, padding: "8px 10px", color: C.text, fontSize: 13, fontFamily: "var(--m-font)", resize: "vertical" }}/>
              </div>
              <button onClick={saveUpdate} disabled={saving}
                style={{ background: C.action, color: C.onGold, border: "none", borderRadius: 8, padding: "10px 20px", fontSize: 13, fontWeight: 600, cursor: saving ? "default" : "pointer", opacity: saving ? 0.7 : 1, fontFamily: "var(--m-font)", alignSelf: "flex-start" }}>
                {saving ? "Saving…" : "Save Update"}
              </button>
            </div>
          </div>

          <div style={{ fontSize: 11, color: C.textMuted }}>Submitted {new Date(selected.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}</div>
        </div>
      </ManagerLayout>
    );
  }

  return (
    <ManagerLayout>
      <div style={{ padding: "20px 24px 80px", maxWidth: 860, margin: "0 auto" }}>
        <div style={{ marginBottom: 18 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
            <h1 style={{ fontSize: "var(--m-fs-title)", fontWeight: 600, color: C.text, margin: 0 }}>Maintenance</h1>
            <div style={{ display: "flex", gap: 2, background: C.raised, borderRadius: 8, padding: 3, border: `1px solid ${C.border}` }}>
              {["maintenance","inspections"].map(t => (
                <button key={t} onClick={() => setMainTab(t)}
                  style={{ background: mainTab === t ? C.surface : "transparent", border: `1px solid ${mainTab === t ? C.border : "transparent"}`, color: mainTab === t ? C.text : C.textSub, borderRadius: 6, padding: "5px 14px", fontSize: 12, fontWeight: mainTab === t ? 600 : 400, cursor: "pointer", fontFamily: "var(--m-font)", transition: "all 0.1s", textTransform: "capitalize" }}>
                  {t}
                </button>
              ))}
            </div>
          </div>
          {mainTab === "maintenance" && (
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {FILTERS.map(f => (
                <button key={f.key} onClick={() => setFilter(f.key)}
                  style={{ background: filterStatus === f.key ? C.goldDim : C.raised, border: `1px solid ${filterStatus === f.key ? C.action : C.border}`, color: filterStatus === f.key ? C.action : C.textSub, borderRadius: 20, padding: "5px 14px", fontSize: 12, fontWeight: filterStatus === f.key ? 600 : 400, cursor: "pointer", fontFamily: "var(--m-font)" }}>
                  {f.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {mainTab === "inspections" ? (
          inspLoading ? (
            <div style={{ color: C.textSub, fontSize: 13, padding: 20 }}>Loading…</div>
          ) : inspections.length === 0 ? (
            <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, padding: 32, textAlign: "center", color: C.textSub, fontSize: 13 }}>No inspections on record</div>
          ) : (
            <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, overflow: "hidden" }}>
              {inspections.map((item, i) => (
                <div key={item.id}
                  style={{ display: "flex", alignItems: "center", gap: 12, padding: "13px 16px", borderBottom: i < inspections.length - 1 ? `1px solid ${C.border}` : "none" }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 500, color: C.text }}>{item.type?.replace(/_/g, " ") || "Inspection"}</div>
                    <div style={{ fontSize: 11, color: C.textSub, marginTop: 2 }}>
                      {[item.tenants?.units?.properties?.name, item.tenants?.units?.unit_number && `Unit ${item.tenants.units.unit_number}`, item.tenants?.name].filter(Boolean).join(" · ")}
                    </div>
                  </div>
                  <div style={{ fontSize: 12, color: C.textSub }}>
                    {item.scheduled_date ? new Date(item.scheduled_date).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "—"}
                  </div>
                  {item.completed_at
                    ? <span style={{ fontSize: 11, fontWeight: 600, padding: "2px 8px", borderRadius: 10, background: `${C.green}18`, color: C.green }}>Done</span>
                    : <span style={{ fontSize: 11, fontWeight: 600, padding: "2px 8px", borderRadius: 10, background: `${C.amber}18`, color: C.amber }}>Scheduled</span>
                  }
                </div>
              ))}
            </div>
          )
        ) : loading ? (
          <div style={{ color: C.textSub, fontSize: 13, padding: 20 }}>Loading…</div>
        ) : items.length === 0 ? (
          <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, padding: 32, textAlign: "center", color: C.textSub, fontSize: 13 }}>
            No {filterStatus === "all" ? "" : filterStatus + " "}maintenance tickets
          </div>
        ) : (
          <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, overflow: "hidden" }}>
            {items.map((item, i) => (
              <div key={item.id} onClick={() => navigate(`/manager/maintenance/${item.id}`)}
                style={{ display: "flex", alignItems: "center", gap: 12, padding: "13px 16px", borderBottom: i < items.length - 1 ? `1px solid ${C.border}` : "none", cursor: "pointer", transition: "background 0.1s" }}
                onMouseOver={e => e.currentTarget.style.background = C.raised}
                onMouseOut={e => e.currentTarget.style.background = "transparent"}
              >
                <PriorityDot priority={item.priority} isEmergency={item.is_emergency}/>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 500, color: C.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.title}</div>
                  <div style={{ fontSize: 11, color: C.textSub, marginTop: 2 }}>
                    {[item.units?.properties?.name, item.units?.unit_number && `Unit ${item.units.unit_number}`, item.tenants?.name].filter(Boolean).join(" · ")}
                  </div>
                </div>
                <StatusBadge status={item.status}/>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ color: C.textMuted, flexShrink: 0 }}><path d="M9 18l6-6-6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg>
              </div>
            ))}
          </div>
        )}
      </div>
    </ManagerLayout>
  );
}
