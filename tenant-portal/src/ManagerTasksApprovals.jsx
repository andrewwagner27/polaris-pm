/**
 * Tasks & Approvals — manager tasks and owner approval requests in one workspace.
 * Tabs: Approvals (owner sign-off) · Tasks (manager to-dos)
 */
import { useState, useEffect } from "react";
import { supabase } from "./supabase";
import { DARK as C } from "./lib/tokens";
import ManagerLayout from "./ManagerLayout";
import { usePropertyScope, ALL } from "./lib/propertyScope";

const KIND_LABELS = {
  maintenance_spend: "Maintenance Spend", lease_renewal: "Lease Renewal",
  lease_concession: "Lease Concession", payment_plan: "Payment Plan",
  fee_waiver: "Fee Waiver", other: "Other",
};
const STATUS_COLORS = {
  pending: C.amber, approved: C.green, declined: C.red,
  info_requested: C.blue, resolved: C.textMuted,
};

function Pill({ label, color }) {
  return <span style={{ fontSize: 10, fontWeight: 600, padding: "2px 8px", borderRadius: 10, background: `${color}18`, color }}>{label}</span>;
}

function TabBar({ tabs, active, onChange }) {
  return (
    <div style={{ display: "flex", gap: 2, background: C.raised, borderRadius: 8, padding: 3, border: `1px solid ${C.border}` }}>
      {tabs.map(t => (
        <button key={t.key} onClick={() => onChange(t.key)}
          style={{ background: active === t.key ? C.surface : "transparent", border: `1px solid ${active === t.key ? C.border : "transparent"}`, color: active === t.key ? C.text : C.textSub, borderRadius: 6, padding: "5px 16px", fontSize: 12, fontWeight: active === t.key ? 600 : 400, cursor: "pointer", fontFamily: "var(--m-font)", transition: "all 0.1s" }}>
          {t.label}{t.badge > 0 ? ` (${t.badge})` : ""}
        </button>
      ))}
    </div>
  );
}

function Field({ label, children }) {
  if (!children) return null;
  return (
    <div>
      <div style={{ fontSize: 10, color: C.textMuted, marginBottom: 2 }}>{label}</div>
      <div style={{ fontSize: 13, color: C.text }}>{children}</div>
    </div>
  );
}

// ── Approvals tab ─────────────────────────────────────────────────────────
function ApprovalsTab({ onCountChange }) {
  const { selectedPropertyId, options } = usePropertyScope();
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [form, setForm] = useState({ kind: "maintenance_spend", title: "", description: "", recommendation: "", amount_cents: "", due_date: "", property_id: "" });
  const [filterStatus, setFilter] = useState("pending");
  const [expanded, setExpanded] = useState(null);
  const [responding, setResponding] = useState(null);
  const [responseText, setResponseText] = useState("");
  const [responseSaving, setResponseSaving] = useState(false);

  async function load() {
    const { data } = await supabase.from("manager_approval_requests")
      .select("id, title, kind, status, created_at, due_date, amount_cents, description, recommendation, resolution_note, manager_response, manager_responded_at, properties(name)")
      .order("created_at", { ascending: false });
    setItems(data || []);
    onCountChange?.((data || []).filter(i => i.status === "pending").length);
    setLoading(false);
  }

  useEffect(() => { void load(); }, []);

  async function submit(e) {
    e.preventDefault();
    setSubmitting(true);
    const { data: { user } } = await supabase.auth.getUser();
    const propId = selectedPropertyId !== ALL ? selectedPropertyId : form.property_id;
    const { error } = await supabase.from("manager_approval_requests").insert({
      submitted_by: user.id, property_id: propId, kind: form.kind, title: form.title,
      description: form.description || null, recommendation: form.recommendation || null,
      amount_cents: form.amount_cents ? Math.round(parseFloat(form.amount_cents) * 100) : null,
      due_date: form.due_date || null,
    });
    if (!error) {
      setShowForm(false);
      setForm({ kind: "maintenance_spend", title: "", description: "", recommendation: "", amount_cents: "", due_date: "", property_id: "" });
      await load();
    }
    setSubmitting(false);
  }

  async function submitResponse(id) {
    if (!responseText.trim()) return;
    setResponseSaving(true);
    await supabase.from("manager_approval_requests").update({
      manager_response: responseText.trim(), manager_responded_at: new Date().toISOString(),
    }).eq("id", id);
    setResponding(null); setResponseText(""); await load();
    setResponseSaving(false);
  }

  const filtered = filterStatus === "all" ? items : items.filter(i => i.status === filterStatus);
  const inp = (k) => ({ value: form[k], onChange: e => setForm(f => ({ ...f, [k]: e.target.value })) });
  const inputStyle = { width: "100%", background: C.raised, border: `1px solid ${C.borderStrong}`, borderRadius: 7, padding: "8px 10px", color: C.text, fontSize: 13, fontFamily: "var(--m-font)" };

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12, flexWrap: "wrap", gap: 8 }}>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {["pending","approved","declined","info_requested","all"].map(s => (
            <button key={s} onClick={() => setFilter(s)}
              style={{ background: filterStatus === s ? C.goldDim : C.raised, border: `1px solid ${filterStatus === s ? C.action : C.border}`, color: filterStatus === s ? C.action : C.textSub, borderRadius: 20, padding: "5px 14px", fontSize: 12, fontWeight: filterStatus === s ? 600 : 400, cursor: "pointer", fontFamily: "var(--m-font)" }}>
              {s === "all" ? "All" : s.replace(/_/g, " ")}
            </button>
          ))}
        </div>
        <button onClick={() => setShowForm(true)}
          style={{ background: C.action, color: C.onGold, border: "none", borderRadius: 8, padding: "8px 16px", fontSize: 13, fontWeight: 600, cursor: "pointer", fontFamily: "var(--m-font)" }}>
          + New Request
        </button>
      </div>

      {showForm && (
        <form onSubmit={submit} style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, padding: 16, marginBottom: 14 }}>
          <div style={{ fontSize: 14, fontWeight: 600, color: C.text, marginBottom: 12 }}>New Approval Request</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              <div>
                <label style={{ fontSize: 12, color: C.textSub, display: "block", marginBottom: 3 }}>Type</label>
                <select {...inp("kind")} style={inputStyle}>
                  {Object.entries(KIND_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </div>
              {selectedPropertyId === ALL && options.length > 1 && (
                <div>
                  <label style={{ fontSize: 12, color: C.textSub, display: "block", marginBottom: 3 }}>Property</label>
                  <select {...inp("property_id")} style={inputStyle} required>
                    <option value="">Select property…</option>
                    {options.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
                  </select>
                </div>
              )}
            </div>
            <div>
              <label style={{ fontSize: 12, color: C.textSub, display: "block", marginBottom: 3 }}>Title *</label>
              <input {...inp("title")} required placeholder="Brief description" style={inputStyle}/>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
              <div>
                <label style={{ fontSize: 12, color: C.textSub, display: "block", marginBottom: 3 }}>Amount ($)</label>
                <input {...inp("amount_cents")} type="number" min="0" step="0.01" placeholder="0.00" style={inputStyle}/>
              </div>
              <div>
                <label style={{ fontSize: 12, color: C.textSub, display: "block", marginBottom: 3 }}>Due date</label>
                <input {...inp("due_date")} type="date" style={inputStyle}/>
              </div>
            </div>
            <div>
              <label style={{ fontSize: 12, color: C.textSub, display: "block", marginBottom: 3 }}>Description</label>
              <textarea {...inp("description")} rows={3} placeholder="Situation and context…" style={{ ...inputStyle, resize: "vertical" }}/>
            </div>
            <div>
              <label style={{ fontSize: 12, color: C.textSub, display: "block", marginBottom: 3 }}>Your recommendation</label>
              <textarea {...inp("recommendation")} rows={2} placeholder="What you recommend and why…" style={{ ...inputStyle, resize: "vertical" }}/>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              <button type="submit" disabled={submitting}
                style={{ background: C.action, color: C.onGold, border: "none", borderRadius: 8, padding: "9px 18px", fontSize: 13, fontWeight: 600, cursor: "pointer", fontFamily: "var(--m-font)", opacity: submitting ? 0.7 : 1 }}>
                {submitting ? "Submitting…" : "Submit Request"}
              </button>
              <button type="button" onClick={() => setShowForm(false)}
                style={{ background: C.raised, border: `1px solid ${C.border}`, color: C.textSub, borderRadius: 8, padding: "9px 14px", fontSize: 13, cursor: "pointer", fontFamily: "var(--m-font)" }}>
                Cancel
              </button>
            </div>
          </div>
        </form>
      )}

      {loading ? (
        <div style={{ color: C.textSub, fontSize: 13, padding: 20 }}>Loading…</div>
      ) : filtered.length === 0 ? (
        <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, padding: 32, textAlign: "center", color: C.textSub, fontSize: 13 }}>
          No {filterStatus === "all" ? "" : filterStatus.replace(/_/g, " ") + " "}requests
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {filtered.map(item => {
            const sc = STATUS_COLORS[item.status] || C.textMuted;
            const isExp = expanded === item.id;
            return (
              <div key={item.id} style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, overflow: "hidden" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "13px 16px", cursor: "pointer" }}
                  onClick={() => setExpanded(isExp ? null : item.id)}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, color: C.text }}>{item.title}</div>
                    <div style={{ fontSize: 11, color: C.textSub, marginTop: 2 }}>
                      {[item.properties?.name, KIND_LABELS[item.kind] || item.kind, item.due_date && `Due ${new Date(item.due_date).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`].filter(Boolean).join(" · ")}
                    </div>
                  </div>
                  {item.amount_cents && <div style={{ fontSize: 13, fontWeight: 600, color: C.text, fontVariantNumeric: "tabular-nums" }}>${(item.amount_cents / 100).toLocaleString()}</div>}
                  <Pill label={item.status.replace(/_/g, " ")} color={sc}/>
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ color: C.textMuted, transform: isExp ? "rotate(90deg)" : "none", transition: "transform 0.15s" }}><path d="M9 18l6-6-6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/></svg>
                </div>
                {isExp && (
                  <div style={{ borderTop: `1px solid ${C.border}`, padding: "14px 16px", display: "flex", flexDirection: "column", gap: 10 }}>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                      <Field label="Description">{item.description}</Field>
                      <Field label="Recommendation">{item.recommendation}</Field>
                      <Field label="Resolution">{item.resolution_note}</Field>
                      <Field label="Submitted">{new Date(item.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}</Field>
                    </div>
                    {item.status === "info_requested" && (
                      responding === item.id ? (
                        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                          <textarea value={responseText} onChange={e => setResponseText(e.target.value)} rows={3} placeholder="Your response to the owner…"
                            style={{ background: C.raised, border: `1px solid ${C.borderStrong}`, borderRadius: 7, padding: "8px 10px", color: C.text, fontSize: 13, fontFamily: "var(--m-font)", resize: "vertical" }}/>
                          <div style={{ display: "flex", gap: 8 }}>
                            <button onClick={() => submitResponse(item.id)} disabled={responseSaving}
                              style={{ background: C.action, color: C.onGold, border: "none", borderRadius: 7, padding: "7px 14px", fontSize: 12, fontWeight: 600, cursor: "pointer", fontFamily: "var(--m-font)" }}>
                              {responseSaving ? "Sending…" : "Send Response"}
                            </button>
                            <button onClick={() => { setResponding(null); setResponseText(""); }}
                              style={{ background: C.raised, border: `1px solid ${C.border}`, color: C.textSub, borderRadius: 7, padding: "7px 12px", fontSize: 12, cursor: "pointer", fontFamily: "var(--m-font)" }}>Cancel</button>
                          </div>
                        </div>
                      ) : (
                        <button onClick={() => setResponding(item.id)}
                          style={{ background: C.goldDim, border: `1px solid ${C.action}30`, color: C.action, borderRadius: 7, padding: "7px 14px", fontSize: 12, fontWeight: 600, cursor: "pointer", fontFamily: "var(--m-font)", alignSelf: "flex-start" }}>
                          Respond to owner info request →
                        </button>
                      )
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ── Main ──────────────────────────────────────────────────────────────────
export default function ManagerTasksApprovals() {
  const [tab, setTab] = useState("approvals");
  const [pendingCount, setPendingCount] = useState(0);

  return (
    <ManagerLayout pendingApprovals={pendingCount}>
      <div style={{ padding: "20px 24px 80px", maxWidth: 860, margin: "0 auto" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 18, flexWrap: "wrap", gap: 10 }}>
          <h1 style={{ fontSize: "var(--m-fs-title)", fontWeight: 600, color: C.text, margin: 0 }}>Tasks & Approvals</h1>
          <TabBar
            tabs={[
              { key: "approvals", label: "Owner Approvals", badge: pendingCount },
              { key: "tasks",     label: "My Tasks",        badge: 0 },
            ]}
            active={tab}
            onChange={setTab}
          />
        </div>

        {tab === "approvals" && <ApprovalsTab onCountChange={setPendingCount}/>}
        {tab === "tasks" && (
          <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, padding: 32, textAlign: "center" }}>
            <div style={{ fontSize: 15, fontWeight: 600, color: C.text, marginBottom: 8 }}>Personal Task Tracking</div>
            <div style={{ fontSize: 13, color: C.textSub }}>Use the Owner Approvals tab to escalate decisions that require owner sign-off. Personal task tracking coming soon.</div>
          </div>
        )}
      </div>
    </ManagerLayout>
  );
}
