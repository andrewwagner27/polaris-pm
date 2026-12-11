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
  const [responding, setResponding] = useState(null);
  const [responseText, setResponseText] = useState("");
  const [responseSaving, setResponseSaving] = useState(false);

  async function load() {
    const { data } = await supabase.from("manager_approval_requests")
      .select("id, title, kind, status, created_at, due_date, amount_cents, description, recommendation, resolution_note, manager_response, manager_responded_at, properties(name)")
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

  async function submitResponse(id) {
    if (!responseText.trim()) return;
    setResponseSaving(true);
    await supabase.from("manager_approval_requests").update({
      manager_response: responseText.trim(),
      manager_responded_at: new Date().toISOString(),
    }).eq("id", id);
    setResponding(null);
    setResponseText("");
    await load();
    setResponseSaving(false);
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
                    <span style={{ fontWeight: 600 }}>Owner:</span> {item.resolution_note}
                  </div>
                )}
                {item.manager_response && (
                  <div style={{ marginTop: 6, fontSize: 12, color: C.textSub, background: C.raised, borderRadius: 6, padding: "6px 10px", borderLeft: `3px solid ${C.action}` }}>
                    <span style={{ fontWeight: 600 }}>Your response:</span> {item.manager_response}
                  </div>
                )}
                {/* Manager can respond when owner has requested more info */}
                {item.status === "info_requested" && !item.manager_response && responding !== item.id && (
                  <button onClick={() => { setResponding(item.id); setResponseText(""); }}
                    style={{ marginTop: 8, background: "none", border: `1px solid ${C.blue}44`, borderRadius: 7, padding: "5px 12px", fontSize: 11, fontWeight: 600, color: C.blue, cursor: "pointer", fontFamily: "var(--m-font)" }}>
                    Provide Information
                  </button>
                )}
                {responding === item.id && (
                  <div style={{ marginTop: 10, background: C.raised, borderRadius: 8, padding: "12px 14px" }}>
                    <div style={{ fontSize: 12, fontWeight: 500, color: C.text, marginBottom: 8 }}>Add your response to the owner</div>
                    <textarea value={responseText} onChange={e => setResponseText(e.target.value)} rows={3}
                      placeholder="Provide the information the owner requested…"
                      style={{ width: "100%", background: C.surface, border: `1px solid ${C.borderStrong || "#3A414C"}`, borderRadius: 7, padding: "8px 10px", color: C.text, fontSize: 12, fontFamily: "var(--m-font)", resize: "vertical", boxSizing: "border-box" }}/>
                    <div style={{ marginTop: 8, display: "flex", gap: 8 }}>
                      <button onClick={() => submitResponse(item.id)} disabled={responseSaving || !responseText.trim()}
                        style={{ background: C.action, color: C.onGold, border: "none", borderRadius: 7, padding: "7px 14px", fontSize: 12, fontWeight: 600, cursor: (responseSaving || !responseText.trim()) ? "default" : "pointer", opacity: (responseSaving || !responseText.trim()) ? 0.7 : 1, fontFamily: "var(--m-font)" }}>
                        {responseSaving ? "Saving…" : "Submit Response"}
                      </button>
                      <button onClick={() => setResponding(null)}
                        style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: 7, padding: "7px 12px", fontSize: 12, color: C.textSub, cursor: "pointer", fontFamily: "var(--m-font)" }}>
                        Cancel
                      </button>
                    </div>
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
