/**
 * Manager approval requests — submit decisions to the owner for review.
 * Covers maintenance spend, lease decisions, payment plans, fee waivers.
 */
import { useState, useEffect } from "react";
import { supabase } from "./supabase";
import { DARK as C } from "./lib/tokens";
import ManagerLayout from "./ManagerLayout";
import { usePropertyScope, ALL } from "./lib/propertyScope";

const KIND_LABELS = {
  maintenance_spend: "Maintenance Spend",
  lease_renewal: "Lease Renewal",
  lease_concession: "Lease Concession",
  payment_plan: "Payment Plan",
  fee_waiver: "Fee Waiver",
  other: "Other",
};
const STATUS_COLORS = { pending: C.amber, approved: C.green, declined: C.red, info_requested: C.blue, resolved: C.textMuted };

export default function ManagerApprovals() {
  const { selectedPropertyId, options } = usePropertyScope();
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [form, setForm] = useState({ kind: "maintenance_spend", title: "", description: "", recommendation: "", amount_cents: "", due_date: "", property_id: "" });
  const [filterStatus, setFilter] = useState("all");

  async function load() {
    const { data } = await supabase.from("manager_approval_requests")
      .select("id, title, kind, status, created_at, due_date, amount_cents, description, recommendation, resolution_note, properties(name)")
      .order("created_at", { ascending: false });
    setItems(data || []);
    setLoading(false);
  }

  useEffect(() => { void load(); }, []);

  async function submit(e) {
    e.preventDefault();
    setSubmitting(true);
    const { data: { user } } = await supabase.auth.getUser();
    const propId = selectedPropertyId !== ALL ? selectedPropertyId : form.property_id;
    const { error } = await supabase.from("manager_approval_requests").insert({
      submitted_by: user.id,
      property_id: propId,
      kind: form.kind,
      title: form.title,
      description: form.description || null,
      recommendation: form.recommendation || null,
      amount_cents: form.amount_cents ? Math.round(parseFloat(form.amount_cents) * 100) : null,
      due_date: form.due_date || null,
    });
    if (!error) { setShowForm(false); setForm({ kind: "maintenance_spend", title: "", description: "", recommendation: "", amount_cents: "", due_date: "", property_id: "" }); await load(); }
    setSubmitting(false);
  }

  const filtered = filterStatus === "all" ? items : items.filter(i => i.status === filterStatus);

  return (
    <ManagerLayout>
      <div style={{ padding: "20px 24px 80px", maxWidth: 760, margin: "0 auto" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 18 }}>
          <h1 style={{ fontSize: "var(--m-fs-title)", fontWeight: 600, color: C.text, margin: 0 }}>Owner Approvals</h1>
          <button onClick={() => setShowForm(true)}
            style={{ background: C.action, color: C.onGold, border: "none", borderRadius: 8, padding: "9px 16px", fontSize: 13, fontWeight: 600, cursor: "pointer", fontFamily: "var(--m-font)" }}>
            + New Request
          </button>
        </div>

        {/* Filter */}
        <div style={{ display: "flex", gap: 6, marginBottom: 16, flexWrap: "wrap" }}>
          {["all","pending","approved","declined","info_requested"].map(s => (
            <button key={s} onClick={() => setFilter(s)}
              style={{ background: filterStatus === s ? C.goldDim : C.raised, border: `1px solid ${filterStatus === s ? C.action : C.border}`, color: filterStatus === s ? C.action : C.textSub, borderRadius: 20, padding: "5px 14px", fontSize: 12, fontWeight: filterStatus === s ? 600 : 400, cursor: "pointer", fontFamily: "var(--m-font)" }}>
              {s === "all" ? "All" : s.replace(/_/g, " ")}
            </button>
          ))}
        </div>

        {/* New request form */}
        {showForm && (
          <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, padding: "16px", marginBottom: 16 }}>
            <div style={{ fontSize: 14, fontWeight: 600, color: C.text, marginBottom: 14 }}>Submit Approval Request</div>
            <form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                <div>
                  <label style={{ display: "block", fontSize: 12, color: C.textSub, marginBottom: 4 }}>Type</label>
                  <select value={form.kind} onChange={e => setForm(f => ({...f, kind: e.target.value}))} required
                    style={{ width: "100%", background: C.raised, border: `1px solid ${C.borderStrong}`, borderRadius: 7, padding: "8px 10px", color: C.text, fontSize: 13, fontFamily: "var(--m-font)" }}>
                    {Object.entries(KIND_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                </div>
                <div>
                  <label style={{ display: "block", fontSize: 12, color: C.textSub, marginBottom: 4 }}>Amount (optional)</label>
                  <input type="number" step="0.01" value={form.amount_cents} onChange={e => setForm(f => ({...f, amount_cents: e.target.value}))} placeholder="$0.00"
                    style={{ width: "100%", background: C.raised, border: `1px solid ${C.borderStrong}`, borderRadius: 7, padding: "8px 10px", color: C.text, fontSize: 13, fontFamily: "var(--m-font)" }}/>
                </div>
              </div>
              {selectedPropertyId === ALL && (
                <div>
                  <label style={{ display: "block", fontSize: 12, color: C.textSub, marginBottom: 4 }}>Property</label>
                  <select value={form.property_id} onChange={e => setForm(f => ({...f, property_id: e.target.value}))} required
                    style={{ width: "100%", background: C.raised, border: `1px solid ${C.borderStrong}`, borderRadius: 7, padding: "8px 10px", color: C.text, fontSize: 13, fontFamily: "var(--m-font)" }}>
                    <option value="">Select…</option>
                    {options.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
                  </select>
                </div>
              )}
              <div>
                <label style={{ display: "block", fontSize: 12, color: C.textSub, marginBottom: 4 }}>Title *</label>
                <input value={form.title} onChange={e => setForm(f => ({...f, title: e.target.value}))} required placeholder="Brief title of the request"
                  style={{ width: "100%", background: C.raised, border: `1px solid ${C.borderStrong}`, borderRadius: 7, padding: "8px 10px", color: C.text, fontSize: 13, fontFamily: "var(--m-font)" }}/>
              </div>
              <div>
                <label style={{ display: "block", fontSize: 12, color: C.textSub, marginBottom: 4 }}>Details</label>
                <textarea value={form.description} onChange={e => setForm(f => ({...f, description: e.target.value}))} rows={3}
                  placeholder="Context, background, what triggered this request"
                  style={{ width: "100%", background: C.raised, border: `1px solid ${C.borderStrong}`, borderRadius: 7, padding: "8px 10px", color: C.text, fontSize: 13, fontFamily: "var(--m-font)", resize: "vertical" }}/>
              </div>
              <div>
                <label style={{ display: "block", fontSize: 12, color: C.textSub, marginBottom: 4 }}>Your Recommendation</label>
                <textarea value={form.recommendation} onChange={e => setForm(f => ({...f, recommendation: e.target.value}))} rows={2}
                  placeholder="What do you recommend and why?"
                  style={{ width: "100%", background: C.raised, border: `1px solid ${C.borderStrong}`, borderRadius: 7, padding: "8px 10px", color: C.text, fontSize: 13, fontFamily: "var(--m-font)", resize: "vertical" }}/>
              </div>
              <div style={{ display: "flex", gap: 10 }}>
                <button type="submit" disabled={submitting}
                  style={{ background: C.action, color: C.onGold, border: "none", borderRadius: 8, padding: "9px 18px", fontSize: 13, fontWeight: 600, cursor: submitting ? "default" : "pointer", opacity: submitting ? 0.7 : 1, fontFamily: "var(--m-font)" }}>
                  {submitting ? "Submitting…" : "Submit Request"}
                </button>
                <button type="button" onClick={() => setShowForm(false)}
                  style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: 8, padding: "9px 18px", fontSize: 13, color: C.textSub, cursor: "pointer", fontFamily: "var(--m-font)" }}>
                  Cancel
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Request list */}
        {loading ? <div style={{ color: C.textSub, fontSize: 13 }}>Loading…</div> :
         filtered.length === 0 ? (
          <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, padding: 32, textAlign: "center", color: C.textSub, fontSize: 13 }}>
            No approval requests
          </div>
        ) : (
          <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, overflow: "hidden" }}>
            {filtered.map((item, i) => (
              <div key={item.id} style={{ padding: "14px 16px", borderBottom: i < filtered.length - 1 ? `1px solid ${C.border}` : "none" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 4 }}>
                  <div style={{ fontSize: 13, fontWeight: 500, color: C.text }}>{item.title}</div>
                  <span style={{ fontSize: 10, fontWeight: 600, padding: "2px 8px", borderRadius: 10, background: `${STATUS_COLORS[item.status] || C.textMuted}18`, color: STATUS_COLORS[item.status] || C.textMuted, flexShrink: 0, marginLeft: 8 }}>
                    {item.status.replace(/_/g, " ")}
                  </span>
                </div>
                <div style={{ fontSize: 11, color: C.textSub }}>
                  {item.properties?.name} · {KIND_LABELS[item.kind]} · {new Date(item.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                  {item.amount_cents && ` · $${(item.amount_cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`}
                </div>
                {item.resolution_note && (
                  <div style={{ marginTop: 6, fontSize: 12, color: C.textSub, background: C.raised, borderRadius: 6, padding: "6px 10px" }}>
                    Owner: {item.resolution_note}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </ManagerLayout>
  );
}
