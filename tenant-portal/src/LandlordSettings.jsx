import React, { useState, useEffect, useCallback, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { supabase } from "./supabase";
import { clearScopedCache } from "./lib/propertyScope";
import SmsOverview from "./SmsOverview";
import PayoutStatus from "./PayoutStatus";
import { usePageState, usePageLoading } from "./lib/pageState";
import LandlordLayout from "./LandlordLayout";
import { functionErrorMessage } from "./lib/functionError";
import { PrimaryBtn } from "./ui/Button";
import { BANK_PAYMENT_TIME } from "./lib/paymentTiming";
import { C, themeMode, setLandlordTheme } from "./lib/landlordTheme";


const TRADE_CATEGORIES = [
  { id: "plumbing",   label: "Plumbing",   icon: "🚿" },
  { id: "electrical", label: "Electrical", icon: "⚡" },
  { id: "hvac",       label: "HVAC",       icon: "🌡️" },
  { id: "appliance",  label: "Appliance",  icon: "🍳" },
  { id: "pest",       label: "Pest",       icon: "🐛" },
  { id: "general",    label: "General",    icon: "🔧" },
  { id: "other",      label: "Other",      icon: "📋" },
];

const SETTING_SECTIONS = [
  { id: "profile",       label: "Profile" },
  { id: "vendors",       label: "Vendors" },
  { id: "messaging",     label: "Texts & alerts" },
  { id: "team",          label: "Team & Access" },
  { id: "integrations",  label: "Integrations" },
  { id: "showmojo",      label: "ShowMojo" },
  { id: "billing",       label: "Billing & Plan" },
];

function FieldLabel({ children }) {
  return <label style={{ fontSize:12, fontWeight: 600, color: C.textSub, display: "block", marginBottom: 5 }}>{children}</label>;
}

function Input({ value, onChange, placeholder, type = "text", label, readOnly = false, autoComplete }) {
  const [focused, setFocused] = useState(false);
  return (
    <input type={type} value={value} onChange={onChange} placeholder={placeholder} aria-label={label} readOnly={readOnly} autoComplete={autoComplete}
      onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
      style={{ width: "100%", padding: "10px 12px", fontSize: 13, border: `1px solid ${focused ? C.gold : C.border}`, borderRadius: 7, background: C.raised, color: C.text, outline: "none", boxSizing: "border-box", fontFamily: "var(--m-font)", boxShadow: focused ? "0 0 0 3px rgba(201,169,110,0.08)" : "none", transition: "border-color 0.15s" }}
    />
  );
}

function Select({ value, onChange, children }) {
  return (
    <select value={value} onChange={onChange} style={{ width: "100%", padding: "10px 12px", fontSize: 13, border: `1px solid ${C.border}`, borderRadius: 7, background: C.raised, color: C.text, outline: "none", boxSizing: "border-box", fontFamily: "var(--m-font)", cursor: "pointer" }}>
      {children}
    </select>
  );
}


function GhostBtn({ children, onClick, small, danger }) {
  const borderColor = danger ? "rgba(224,85,85,0.3)" : C.border;
  const textColor   = danger ? C.red : C.textSub;
  return (
    <button className="m-touch-min" onClick={onClick} style={{ background: danger ? "rgba(224,85,85,0.08)" : "transparent", border: `1px solid ${borderColor}`, color: textColor, fontSize: small ? 11 : 13, fontWeight: 500, padding: small ? "6px 12px" : "8px 16px", borderRadius: 7, cursor: "pointer", fontFamily: "var(--m-font)", transition: "all 0.15s" }}
      onMouseOver={e => !danger && (e.currentTarget.style.color = C.text)}
      onMouseOut={e => !danger && (e.currentTarget.style.color = textColor)}
    >{children}</button>
  );
}

function Card({ children }) {
  return <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, overflow: "hidden", marginBottom: 12 }}>{children}</div>;
}

function CardHeader({ title, sub, action }) {
  return (
    <div className="set-row" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "16px 20px", borderBottom: `1px solid ${C.border}` }}>
      <div>
        <div style={{ fontSize: 14, fontWeight: 600, color: C.text }}>{title}</div>
        {sub && <div style={{ fontSize: 12, color: C.textSub, marginTop: 2 }}>{sub}</div>}
      </div>
      {action}
    </div>
  );
}

// ── Vendor Modal ──────────────────────────────────────────────────────────
function VendorModal({ vendor, properties, onClose, onSaved }) {
  const isEdit = !!vendor;
  const [form, setForm] = useState({
    name:        vendor?.name        || "",
    phone:       vendor?.phone       || "",
    email:       vendor?.email       || "",
    category:    vendor?.category    || "",
    property_id: vendor?.property_id || "",
    notes:       vendor?.notes       || "",
  });
  const [saving, setSaving] = useState(false);
  const [error, setError]   = useState("");
  const update = (k, v) => setForm(f => ({ ...f, [k]: v }));

  async function save() {
    if (!form.name.trim())    { setError("Vendor name is required."); return; }
    if (!form.property_id)    { setError("Please select a property."); return; }
    if (!form.category)       { setError("Please select a trade category."); return; }
    setSaving(true); setError("");

    if (isEdit) {
      const { error: err } = await supabase.from("vendors").update(form).eq("id", vendor.id);
      if (err) { setError(err.message); setSaving(false); return; }
    } else {
      const { error: err } = await supabase.from("vendors").insert({ ...form, active: true });
      if (err) { setError(err.message); setSaving(false); return; }
    }
    setSaving(false);
    onSaved();
  }

  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.75)", zIndex: 200, display: "flex", alignItems: "center", justifyContent: "center" }} onClick={onClose}>
      <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, width: "min(480px, calc(100vw - 24px))", maxHeight: "90vh", overflowY: "auto" }} onClick={e => e.stopPropagation()}>
        <div style={{ padding: "18px 22px 14px", borderBottom: `1px solid ${C.border}`, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div style={{ fontSize: 15, fontWeight: 600, color: C.text }}>{isEdit ? "Edit vendor" : "Add vendor"}</div>
          <button onClick={onClose} style={{ background: "none", border: "none", fontSize: 16, cursor: "pointer", color: C.textSub }}>✕</button>
        </div>
        <div style={{ padding: "20px 22px" }}>
          {error && <div style={{ background: "rgba(224,85,85,0.1)", color: C.red, fontSize: 12, padding: "10px 12px", borderRadius: 7, marginBottom: 16, border: `1px solid rgba(224,85,85,0.2)` }}>{error}</div>}

          <div style={{ marginBottom: 14 }}><FieldLabel>Vendor / company name *</FieldLabel><Input label="Vendor / company name *" value={form.name} onChange={e => update("name", e.target.value)} placeholder="e.g. Mike's Plumbing" /></div>
          <div className="set-fields" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 14 }}>
            <div><FieldLabel>Phone</FieldLabel><Input label="Phone" value={form.phone} onChange={e => update("phone", e.target.value)} placeholder="(614) 555-0101" /></div>
            <div><FieldLabel>Email</FieldLabel><Input label="Email" type="email" value={form.email} onChange={e => update("email", e.target.value)} placeholder="mike@plumbing.com" /></div>
          </div>
          <div style={{ marginBottom: 14 }}>
            <FieldLabel>Property *</FieldLabel>
            <Select value={form.property_id} onChange={e => update("property_id", e.target.value)}>
              <option value="">Select property…</option>
              {properties.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </div>
          <div style={{ marginBottom: 14 }}>
            <FieldLabel>Trade category *</FieldLabel>
            <Select value={form.category} onChange={e => update("category", e.target.value)}>
              <option value="">Select category…</option>
              {TRADE_CATEGORIES.map(c => <option key={c.id} value={c.id}>{c.icon} {c.label}</option>)}
            </Select>
          </div>
          <div style={{ marginBottom: 20 }}>
            <FieldLabel>Notes</FieldLabel>
            <textarea value={form.notes} onChange={e => update("notes", e.target.value)} placeholder="Reliable, good pricing, available weekends…" rows={3}
              style={{ width: "100%", padding: "10px 12px", fontSize: 13, border: `1px solid ${C.border}`, borderRadius: 7, background: C.raised, color: C.text, outline: "none", resize: "none", fontFamily: "var(--m-font)", lineHeight: 1.5, boxSizing: "border-box" }} />
          </div>
        </div>
        <div style={{ padding: "14px 22px", borderTop: `1px solid ${C.border}`, display: "flex", gap: 10, justifyContent: "flex-end" }}>
          <GhostBtn onClick={onClose}>Cancel</GhostBtn>
          <PrimaryBtn onClick={save} disabled={saving}>{saving ? "Saving…" : isEdit ? "Save changes" : "Add vendor"}</PrimaryBtn>
        </div>
      </div>
    </div>
  );
}

// ── Vendors Section ───────────────────────────────────────────────────────
function VendorsSection() {
  const [vendors, setVendors]       = usePageState("l.vendors.vendors", []);
  const [properties, setProperties] = usePageState("l.vendors.properties", []);
  const [loading, setLoading]       = usePageLoading("l.vendors");
  const [showModal, setShowModal]   = useState(false);
  const [editVendor, setEditVendor] = useState(null);
  const [filter, setFilter]         = useState("all");
  const [propFilter, setPropFilter] = useState("all");

  useEffect(() => { fetchAll(); }, []);

  async function fetchAll() {
    setLoading(true);
    const [{ data: v }, { data: p }] = await Promise.all([
      supabase.from("vendors").select("*, properties(name)").order("name"),
      supabase.from("properties").select("id, name"),
    ]);
    setVendors(v || []);
    setProperties(p || []);
    setLoading(false);
  }

  async function toggleActive(vendor) {
    await supabase.from("vendors").update({ active: !vendor.active }).eq("id", vendor.id);
    fetchAll();
  }

  async function deleteVendor(id) {
    if (!confirm("Delete this vendor? This cannot be undone.")) return;
    await supabase.from("vendors").delete().eq("id", id);
    fetchAll();
  }

  const filtered = vendors.filter(v => {
    const matchCat  = filter === "all" || v.category === filter;
    const matchProp = propFilter === "all" || v.property_id === propFilter;
    return matchCat && matchProp;
  });

  const activeCnt   = vendors.filter(v => v.active).length;
  const inactiveCnt = vendors.filter(v => !v.active).length;

  return (
    <>
      <div className="set-row" style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", marginBottom: 16 }}>
        <div>
          <div style={{ fontSize: 14, fontWeight: 600, color: C.text, marginBottom: 2 }}>Vendor directory</div>
          <div style={{ fontSize: 12, color: C.textSub }}>{activeCnt} active vendor{activeCnt !== 1 ? "s" : ""} across {properties.length} properties</div>
        </div>
        <PrimaryBtn onClick={() => { setEditVendor(null); setShowModal(true); }}>+ Add vendor</PrimaryBtn>
      </div>

      {/* Filters */}
      <div style={{ display: "flex", gap: 8, marginBottom: 16, flexWrap: "wrap", alignItems: "center" }}>
        <select value={propFilter} onChange={e => setPropFilter(e.target.value)} style={{ padding: "6px 12px", border: `1px solid ${C.border}`, borderRadius: 7, fontSize: 12, background: C.surface, color: C.textSub, outline: "none", fontFamily: "var(--m-font)", cursor: "pointer" }}>
          <option value="all">All properties</option>
          {properties.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <select value={filter} onChange={e => setFilter(e.target.value)} style={{ padding: "6px 12px", border: `1px solid ${C.border}`, borderRadius: 7, fontSize: 12, background: C.surface, color: C.textSub, outline: "none", fontFamily: "var(--m-font)", cursor: "pointer" }}>
          <option value="all">All trades</option>
          {TRADE_CATEGORIES.map(c => <option key={c.id} value={c.id}>{c.icon} {c.label}</option>)}
        </select>
      </div>

      {loading && (
        <>
          <style>{`@keyframes m-shimmer{0%{opacity:.25}50%{opacity:.5}100%{opacity:.25}}`}</style>
          {[1,2,3].map(i=>(
            <div key={i} style={{ display:"flex",alignItems:"center",gap:12,padding:"12px 16px",borderBottom:`1px solid ${C.border}`,animation:`m-shimmer 1.5s ease-in-out infinite`,animationDelay:`${i*.08}s` }}>
              <div style={{ width:36,height:36,borderRadius:"50%",background:C.raised,flexShrink:0 }}/>
              <div style={{ flex:1 }}>
                <div style={{ height:13,width:"40%",borderRadius:4,background:C.raised,marginBottom:6 }}/>
                <div style={{ height:11,width:"25%",borderRadius:4,background:C.raised }}/>
              </div>
            </div>
          ))}
        </>
      )}

      {!loading && filtered.length === 0 && (
        <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, padding: 32, textAlign: "center" }}>
          <div style={{ fontSize: 28, marginBottom: 12 }}>🔧</div>
          <div style={{ fontSize: 14, fontWeight: 600, color: C.text, marginBottom: 6 }}>No vendors yet</div>
          <div style={{ fontSize: 13, color: C.textSub, marginBottom: 16 }}>Add your go-to contractors for each trade and property.</div>
          <PrimaryBtn onClick={() => { setEditVendor(null); setShowModal(true); }}>+ Add first vendor</PrimaryBtn>
        </div>
      )}

      {!loading && filtered.length > 0 && (
        <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 10, overflow: "hidden" }}>
          {filtered.map((v, i) => {
            const cat  = TRADE_CATEGORIES.find(c => c.id === v.category);
            return (
              <div key={v.id} className="set-row" style={{ display: "flex", alignItems: "center", gap: 14, padding: "14px 18px", borderBottom: i < filtered.length - 1 ? `1px solid ${C.border}` : "none", opacity: v.active ? 1 : 0.5 }}>
                <div style={{ width: 40, height: 40, borderRadius: 9, background: `${C.gold}18`, border: `1px solid ${C.goldDim}`, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 18, flexShrink: 0 }}>
                  {cat?.icon || "🔧"}
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 2 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, color: C.text }}>{v.name}</div>
                    {!v.active && <span style={{ fontSize: 11, fontWeight: 600, padding: "2px 6px", borderRadius: 4, background: "rgba(92,98,112,0.2)", color: C.textMuted }}>Inactive</span>}
                  </div>
                  <div style={{ fontSize: 11, color: C.textSub, display: "flex", gap: 12, flexWrap: "wrap" }}>
                    <span>{cat?.label || v.category}</span>
                    {v.properties?.name && <span>· {v.properties.name}</span>}
                    {v.phone && <span>· {v.phone}</span>}
                  </div>
                  {v.notes && <div style={{ fontSize: 11, color: C.textMuted, marginTop: 3, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{v.notes}</div>}
                </div>
                <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                  <GhostBtn small onClick={() => { setEditVendor(v); setShowModal(true); }}>Edit</GhostBtn>
                  <GhostBtn small onClick={() => toggleActive(v)}>{v.active ? "Deactivate" : "Activate"}</GhostBtn>
                  <GhostBtn small danger onClick={() => deleteVendor(v.id)}>Delete</GhostBtn>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {showModal && (
        <VendorModal
          vendor={editVendor}
          properties={properties}
          onClose={() => { setShowModal(false); setEditVendor(null); }}
          onSaved={() => { setShowModal(false); setEditVendor(null); fetchAll(); }}
        />
      )}
    </>
  );
}

// ── Team & Access Panel ───────────────────────────────────────────────────
function TeamAccessPanel() {
  const [invitations, setInvitations]   = usePageState("l.team.invitations", []);
  const [assignments, setAssignments]   = usePageState("l.team.assignments", []);
  const [properties, setProperties]     = usePageState("l.team.properties", []);
  const [loading, setLoading]           = usePageLoading("l.team");
  const [showInviteForm, setShowInvite] = useState(false);
  const [inviteEmail, setInviteEmail]   = useState("");
  const [inviting, setInviting]         = useState(false);
  const [inviteErr, setInviteErr]       = useState(null);
  const [copiedId, setCopiedId]         = useState(null);
  const [assigning, setAssigning]       = useState(null);
  const [assignPropId, setAssignPropId] = useState("");
  const [saving, setSaving]             = useState(false);
  const borderStrong = C.borderStrong;

  async function load() {
    const [{ data: inv }, { data: asgn }, { data: props }] = await Promise.all([
      supabase.from("manager_invitations").select("id, email, status, expires_at, created_at, token, accepted_by").order("created_at", { ascending: false }),
      supabase.from("manager_property_assignments").select("id, manager_user_id, property_id, assigned_at, properties(name)").order("assigned_at", { ascending: false }),
      supabase.from("properties").select("id, name").order("name"),
    ]);
    setInvitations(inv || []);
    setAssignments(asgn || []);
    setProperties(props || []);
    setLoading(false);
  }

  React.useEffect(() => { void load(); }, []);

  async function sendInvite(e) {
    e.preventDefault();
    setInviting(true);
    setInviteErr(null);
    const email = inviteEmail.trim().toLowerCase();
    const { data: { user } } = await supabase.auth.getUser();
    const { error } = await supabase.from("manager_invitations").insert({ invited_by: user.id, email });
    if (error) { setInviteErr(error.message); }
    else { setInviteEmail(""); setShowInvite(false); await load(); }
    setInviting(false);
  }

  async function revokeInvitation(id) {
    await supabase.from("manager_invitations").update({ status: "revoked" }).eq("id", id);
    await load();
  }

  async function addAssignment() {
    if (!assigning || !assignPropId) return;
    setSaving(true);
    const { data: { user } } = await supabase.auth.getUser();
    await supabase.from("manager_property_assignments").upsert({
      manager_user_id: assigning.managerId,
      property_id: assignPropId,
      assigned_by: user.id,
    }, { onConflict: "manager_user_id,property_id", ignoreDuplicates: true });
    setAssigning(null);
    setAssignPropId("");
    await load();
    setSaving(false);
  }

  async function removeAssignment(id) {
    await supabase.from("manager_property_assignments").delete().eq("id", id);
    await load();
  }

  async function revokeManagerAccess(managerId) {
    // Calls a SECURITY DEFINER function that resets the manager's profile role,
    // removes all property assignments, and revokes accepted invitations atomically.
    const { error } = await supabase.rpc("revoke_manager_role", { p_manager_user_id: managerId });
    if (error) { alert(`Failed to revoke access: ${error.message}`); return; }
    await load();
  }

  // Group assignments by manager; also seed entries for accepted managers with no assignments yet.
  const byManager = {};
  for (const inv of invitations) {
    if (inv.status === "accepted" && inv.accepted_by) {
      if (!byManager[inv.accepted_by]) byManager[inv.accepted_by] = { managerId: inv.accepted_by, email: inv.email, properties: [] };
    }
  }
  for (const a of assignments) {
    if (!byManager[a.manager_user_id]) byManager[a.manager_user_id] = { managerId: a.manager_user_id, email: null, properties: [] };
    byManager[a.manager_user_id].properties.push(a);
  }

  const statusColor = { pending: C.amber, accepted: C.green, expired: C.textMuted, revoked: C.red };
  // Only invitations that can still be used. Revoked, accepted and expired ones stay in the database as history.
  const pendingInvites = invitations.filter((inv) => inv.status === "pending" && new Date(inv.expires_at) > new Date());

  return (
    <>
      {/* Owner card */}
      <Card style={{ marginBottom: 14 }}>
        <CardHeader title="Team & Access" sub="Invite property managers — assign properties, revoke access"/>
        <div className="set-row" style={{ display: "flex", alignItems: "center", gap: 14, padding: "14px 20px" }}>
          <div style={{ width: 36, height: 36, borderRadius: "50%", background: `${C.gold}22`, border: `1px solid ${C.gold}44`, color: C.gold, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 600 }}>AW</div>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 13, fontWeight: 600, color: C.text }}>Andrew Wagner</div>
            <div style={{ fontSize: 11, color: C.textSub }}>andrewwagner27@gmail.com</div>
          </div>
          <span style={{ fontSize: 11, fontWeight: 600, padding: "3px 8px", borderRadius: 5, background: `${C.gold}18`, color: C.gold }}>Owner</span>
        </div>
      </Card>

      {/* Invitations */}
      <Card style={{ marginBottom: 14 }}>
        <CardHeader title="Pending Invitations" action={<PrimaryBtn onClick={() => setShowInvite(v => !v)}>+ Invite Manager</PrimaryBtn>}/>

        {showInviteForm && (
          <div style={{ padding: "14px 20px", borderBottom: `1px solid ${C.border}` }}>
            <form onSubmit={sendInvite} className="set-row" style={{ display: "flex", gap: 10, alignItems: "flex-end" }}>
              <div style={{ flex: 1 }}>
                <label style={{ display: "block", fontSize: 12, color: C.textSub, marginBottom: 4 }}>Manager's email address</label>
                <input type="email" value={inviteEmail} onChange={e => setInviteEmail(e.target.value)} required placeholder="manager@example.com"
                  style={{ width: "100%", background: C.raised, border: `1px solid ${borderStrong}`, borderRadius: 7, padding: "8px 12px", color: C.text, fontSize: 13, fontFamily: "var(--m-font)" }}/>
              </div>
              <button type="submit" disabled={inviting}
                style={{ background: C.primary, color: C.onPrimary, border: "none", borderRadius: 8, padding: "9px 18px", fontSize: 13, fontWeight: 600, cursor: inviting ? "default" : "pointer", opacity: inviting ? 0.7 : 1, fontFamily: "var(--m-font)", whiteSpace: "nowrap" }}>
                {inviting ? "Sending…" : "Send Invite"}
              </button>
              <button type="button" onClick={() => setShowInvite(false)}
                style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: 8, padding: "9px 14px", fontSize: 13, color: C.textSub, cursor: "pointer", fontFamily: "var(--m-font)" }}>Cancel</button>
            </form>
            {inviteErr && <div style={{ marginTop: 8, fontSize: 12, color: C.red }}>{inviteErr}</div>}
            <div style={{ marginTop: 8, fontSize: 11, color: C.textMuted }}>The manager will receive a login link at that address. They'll be assigned a 'manager' role and can only see properties you assign them.</div>
          </div>
        )}

        {loading ? (
          <div className="m-late" style={{ padding: "16px 20px", fontSize: 13, color: C.textSub }}>Loading…</div>
        ) : pendingInvites.length === 0 ? (
          <div style={{ padding: "16px 20px", fontSize: 13, color: C.textSub }}>No pending invitations.</div>
        ) : pendingInvites.map((inv, i) => (
          <div key={inv.id} className="set-row" style={{ display: "flex", alignItems: "center", gap: 12, padding: "12px 20px", borderBottom: i < pendingInvites.length - 1 ? `1px solid ${C.border}` : "none" }}>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 13, color: C.text }}>{inv.email}</div>
              <div style={{ fontSize: 11, color: C.textSub }}>Sent {new Date(inv.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric" })} · Expires {new Date(inv.expires_at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</div>
            </div>
            <span style={{ fontSize: 11, fontWeight: 600, padding: "2px 8px", borderRadius: 10, background: `${statusColor[inv.status] || C.textMuted}18`, color: statusColor[inv.status] || C.textMuted }}>
              {inv.status}
            </span>
            {inv.status === "pending" && (
              <>
                <button
                  onClick={() => {
                    const url = `${window.location.origin}/accept-invite?token=${inv.token}`;
                    navigator.clipboard.writeText(url).then(() => {
                      setCopiedId(inv.id);
                      setTimeout(() => setCopiedId(null), 2000);
                    });
                  }}
                  style={{ background: "none", border: "none", fontSize: 11, color: C.blue, cursor: "pointer", fontFamily: "var(--m-font)", padding: "4px 8px" }}>
                  {copiedId === inv.id ? "Copied!" : "Copy link"}
                </button>
                <button onClick={() => revokeInvitation(inv.id)} style={{ background: "none", border: "none", fontSize: 11, color: C.red, cursor: "pointer", fontFamily: "var(--m-font)", padding: "4px 8px" }}>Revoke</button>
              </>
            )}
          </div>
        ))}
      </Card>

      {/* Active managers & property assignments */}
      <Card>
        <CardHeader title="Managers & Assignments" sub="Assign or remove property access for each manager"/>
        {loading ? (
          <div className="m-late" style={{ padding: "16px 20px", fontSize: 13, color: C.textSub }}>Loading…</div>
        ) : Object.keys(byManager).length === 0 ? (
          <div style={{ padding: "16px 20px", fontSize: 13, color: C.textSub }}>No active managers yet. Invite one above, then assign properties here once they accept.</div>
        ) : Object.values(byManager).map(mgr => (
          <div key={mgr.managerId} style={{ borderBottom: `1px solid ${C.border}` }}>
            <div className="set-row" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "12px 20px 8px" }}>
              <div style={{ fontSize: 13, fontWeight: 500, color: C.text }}>{mgr.email || `Manager ${mgr.managerId.slice(0, 8)}…`}</div>
              <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                <button onClick={() => { setAssigning({ managerId: mgr.managerId }); setAssignPropId(""); }}
                  style={{ background: "none", border: "none", fontSize: 12, color: C.action, cursor: "pointer", fontFamily: "var(--m-font)" }}>+ Assign Property</button>
                <button onClick={() => { if (window.confirm(`Revoke all access for ${mgr.email || mgr.managerId.slice(0,8)}? This removes their manager role and all property assignments.`)) revokeManagerAccess(mgr.managerId); }}
                  style={{ background: "none", border: "none", fontSize: 12, color: C.red, cursor: "pointer", fontFamily: "var(--m-font)" }}>Revoke Access</button>
              </div>
            </div>
            {assigning?.managerId === mgr.managerId && (
              <div style={{ padding: "0 20px 10px", display: "flex", gap: 8 }}>
                <select value={assignPropId} onChange={e => setAssignPropId(e.target.value)}
                  style={{ flex: 1, background: C.raised, border: `1px solid ${borderStrong}`, borderRadius: 7, padding: "7px 10px", color: C.text, fontSize: 13, fontFamily: "var(--m-font)" }}>
                  <option value="">Select property…</option>
                  {properties.filter(p => !mgr.properties.some(a => a.property_id === p.id)).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
                <button onClick={addAssignment} disabled={!assignPropId || saving}
                  style={{ background: C.primary, color: C.onPrimary, border: "none", borderRadius: 7, padding: "7px 14px", fontSize: 13, fontWeight: 600, cursor: !assignPropId || saving ? "default" : "pointer", opacity: !assignPropId || saving ? 0.6 : 1, fontFamily: "var(--m-font)" }}>Add</button>
                <button onClick={() => setAssigning(null)} style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: 7, padding: "7px 12px", fontSize: 13, color: C.textSub, cursor: "pointer", fontFamily: "var(--m-font)" }}>Cancel</button>
              </div>
            )}
            <div style={{ padding: "0 20px 10px", display: "flex", flexWrap: "wrap", gap: 6 }}>
              {mgr.properties.map(a => (
                <span key={a.id} style={{ display: "inline-flex", alignItems: "center", gap: 6, background: C.raised, border: `1px solid ${C.border}`, borderRadius: 20, padding: "4px 10px 4px 12px", fontSize: 12, color: C.text }}>
                  {a.properties?.name || a.property_id}
                  <button onClick={() => removeAssignment(a.id)} style={{ background: "none", border: "none", color: C.red, cursor: "pointer", fontSize: 14, padding: 0, lineHeight: 1, fontFamily: "var(--m-font)" }}>×</button>
                </span>
              ))}
              {mgr.properties.length === 0 && <span style={{ fontSize: 12, color: C.textMuted }}>No properties assigned</span>}
            </div>
          </div>
        ))}
      </Card>
    </>
  );
}

// ── Owner approval resolution panel ──────────────────────────────────────
function OwnerApprovalsPanel() {
  const [items, setItems]         = usePageState("l.approvals.items", []);
  const [loading, setLoading]     = usePageLoading("l.approvals");
  const [resolving, setResolving] = useState(null); // { id, decision: '' }
  const [noteText, setNoteText]   = useState("");
  const [saving, setSaving]       = useState(false);
  const [filterStatus, setFilter] = useState("pending");

  const KIND_LABELS = {
    maintenance_spend: "Maintenance Spend",
    lease_renewal: "Lease Renewal",
    lease_concession: "Lease Concession",
    payment_plan: "Payment Plan",
    fee_waiver: "Fee Waiver",
    other: "Other",
  };
  const STATUS_COLORS = { pending: C.amber, approved: C.green, declined: C.red, info_requested: C.blue, resolved: C.textMuted };

  async function load() {
    const { data } = await supabase.from("manager_approval_requests")
      .select("id, title, kind, status, created_at, due_date, amount_cents, description, recommendation, resolution_note, resolved_at, manager_response, manager_responded_at, properties(name)")
      .order("created_at", { ascending: false });
    setItems(data || []);
    setLoading(false);
  }

  React.useEffect(() => { void load(); }, []);

  async function resolve(id, decision, note) {
    setSaving(true);
    const { data: { user } } = await supabase.auth.getUser();
    // The status-transition guard trigger validates the transition and auto-stamps
    // resolved_by/resolved_at. The audit trigger inserts into manager_audit_log
    // atomically, so no separate insert is needed here.
    await supabase.from("manager_approval_requests").update({
      status: decision,
      resolution_note: note || null,
    }).eq("id", id);
    setResolving(null);
    setNoteText("");
    await load();
    setSaving(false);
  }

  const filtered = filterStatus === "all" ? items : items.filter(i => i.status === filterStatus);

  return (
    <Card style={{ marginTop: 14 }}>
      <CardHeader title="Approval Requests" sub="Manager requests waiting for your decision"/>

      {/* Filter tabs */}
      <div style={{ display: "flex", gap: 6, padding: "10px 20px", flexWrap: "wrap" }}>
        {["pending","all","approved","declined","info_requested","resolved"].map(s => (
          <button key={s} onClick={() => setFilter(s)}
            style={{ background: filterStatus === s ? C.goldDim : "none", border: `1px solid ${filterStatus === s ? C.action : C.border}`, color: filterStatus === s ? C.action : C.textSub, borderRadius: 20, padding: "4px 12px", fontSize: 11, fontWeight: filterStatus === s ? 600 : 400, cursor: "pointer", fontFamily: "var(--m-font)" }}>
            {s === "all" ? "All" : s.replace(/_/g, " ")}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="m-late" style={{ padding: "16px 20px", fontSize: 13, color: C.textSub }}>Loading…</div>
      ) : filtered.length === 0 ? (
        <div style={{ padding: "16px 20px", fontSize: 13, color: C.textSub }}>No {filterStatus === "all" ? "" : filterStatus} requests.</div>
      ) : filtered.map((item, i) => (
        <div key={item.id} style={{ borderTop: `1px solid ${C.border}`, padding: "14px 20px" }}>
          <div className="set-row" style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10 }}>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 13, fontWeight: 500, color: C.text }}>{item.title}</div>
              <div style={{ fontSize: 11, color: C.textSub, marginTop: 2 }}>
                {item.properties?.name} · {KIND_LABELS[item.kind] || item.kind}
                {item.amount_cents ? ` · $${(item.amount_cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}` : ""}
                {" · "}{new Date(item.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
              </div>
              {item.description && <div style={{ marginTop: 6, fontSize: 12, color: C.textSub, lineHeight: 1.5 }}>{item.description}</div>}
              {item.recommendation && <div style={{ marginTop: 4, fontSize: 12, color: C.textMuted, fontStyle: "italic" }}>Manager recommends: {item.recommendation}</div>}
              {item.resolution_note && <div style={{ marginTop: 6, fontSize: 12, color: C.textSub, background: C.raised, borderRadius: 6, padding: "6px 10px" }}>Resolution note: {item.resolution_note}</div>}
              {item.manager_response && <div style={{ marginTop: 6, fontSize: 12, color: C.textSub, background: C.raised, borderRadius: 6, padding: "6px 10px", borderLeft: `3px solid ${C.action}` }}><span style={{ fontWeight: 600 }}>Manager response:</span> {item.manager_response}</div>}
            </div>
            <span style={{ fontSize: 11, fontWeight: 600, padding: "2px 8px", borderRadius: 10, background: `${STATUS_COLORS[item.status] || C.textMuted}18`, color: STATUS_COLORS[item.status] || C.textMuted, flexShrink: 0 }}>
              {item.status.replace(/_/g, " ")}
            </span>
          </div>

          {/* Action buttons — pending, or info_requested after manager has responded */}
          {(item.status === "pending" || (item.status === "info_requested" && item.manager_response)) && resolving?.id !== item.id && (
            <div style={{ marginTop: 10, display: "flex", gap: 8, flexWrap: "wrap" }}>
              {[
                { label: "Approve", decision: "approved", color: C.green },
                { label: "Decline", decision: "declined", color: C.red },
                ...(item.status === "pending" ? [{ label: "Need more info", decision: "info_requested", color: C.blue }] : []),
              ].map(({ label, decision, color }) => (
                <button key={decision}
                  onClick={() => { setResolving({ id: item.id, decision }); setNoteText(""); }}
                  style={{ background: "none", border: `1px solid ${color}44`, borderRadius: 7, padding: "5px 12px", fontSize: 11, fontWeight: 600, color, cursor: "pointer", fontFamily: "var(--m-font)" }}>
                  {label}
                </button>
              ))}
            </div>
          )}

          {/* Resolution form */}
          {resolving?.id === item.id && (
            <div style={{ marginTop: 10, background: C.raised, borderRadius: 8, padding: "12px 14px" }}>
              <div style={{ fontSize: 12, fontWeight: 500, color: C.text, marginBottom: 8 }}>
                {resolving.decision === "approved" ? "✓ Approve" : resolving.decision === "declined" ? "✗ Decline" : "ℹ Request more info"} — add a note (optional)
              </div>
              <textarea value={noteText} onChange={e => setNoteText(e.target.value)} rows={2}
                placeholder="Note to the manager…"
                style={{ width: "100%", background: C.surface, border: `1px solid ${C.borderStrong}`, borderRadius: 7, padding: "8px 10px", color: C.text, fontSize: 12, fontFamily: "var(--m-font)", resize: "vertical", boxSizing: "border-box" }}/>
              <div style={{ marginTop: 8, display: "flex", gap: 8 }}>
                <button onClick={() => resolve(item.id, resolving.decision, noteText)} disabled={saving}
                  style={{ background: C.primary, color: C.onPrimary, border: "none", borderRadius: 7, padding: "7px 14px", fontSize: 12, fontWeight: 600, cursor: saving ? "default" : "pointer", opacity: saving ? 0.7 : 1, fontFamily: "var(--m-font)" }}>
                  {saving ? "Saving…" : "Confirm"}
                </button>
                <button onClick={() => setResolving(null)}
                  style={{ background: "none", border: `1px solid ${C.border}`, borderRadius: 7, padding: "7px 12px", fontSize: 12, color: C.textSub, cursor: "pointer", fontFamily: "var(--m-font)" }}>
                  Cancel
                </button>
              </div>
            </div>
          )}

          {/* Resolved item — mark resolved */}
          {(item.status === "approved" || item.status === "declined" || item.status === "info_requested") && (
            <div style={{ marginTop: 8 }}>
              <button onClick={() => resolve(item.id, "resolved", null)}
                style={{ background: "none", border: "none", fontSize: 11, color: C.textMuted, cursor: "pointer", fontFamily: "var(--m-font)", padding: "4px 0" }}>
                Mark resolved
              </button>
            </div>
          )}
        </div>
      ))}
    </Card>
  );
}

// ── Main ──────────────────────────────────────────────────────────────────
export default function LandlordSettings() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [activeSection, setActiveSection] = useState(searchParams.get("section")==="messaging"?"messaging":"profile");
  const [profile, setProfile]             = useState(null);   // null until the saved details have been read
  const [profileMsg, setProfileMsg]       = useState({ text: "", ok: false });
  const [savingProfile, setSavingProfile] = useState(false);
  const [pwForm,  setPwForm]              = useState({ current: "", newPw: "", confirm: "" });
  const [pwMsg,   setPwMsg]               = useState({ text: "", ok: false });

  // Stripe Connect state
  const [stripeOnboarded,    setStripeOnboarded]    = useState(false);
  const [stripeAccountId,    setStripeAccountId]    = useState(null);
  const [stripeLoading,      setStripeLoading]      = useState(false);
  const [stripeStatusMsg,    setStripeStatusMsg]    = useState("");
  const [landlordId,         setLandlordId]         = useState(null);

  // Live integration status (fetched from /api/integrations-status)
  const [integStatus, setIntegStatus] = useState({ twilio: false, resend: true, stripe: false, plaid: false, quickbooks: false });

  // ShowMojo integration state — key lives in Supabase secret, never in the browser
  const [smConnected, setSmConnected] = useState(false);
  const [smVerifying, setSmVerifying] = useState(false);
  const [smKeyConfigured, setSmKeyConfigured] = useState(false);
  const SUPABASE_PROJECT_REF = (typeof import.meta !== "undefined" && import.meta.env?.VITE_SUPABASE_URL)
    ? new URL(import.meta.env.VITE_SUPABASE_URL).hostname.split(".")[0]
    : "your-project-ref";
  const smWebhookUrl = `https://${SUPABASE_PROJECT_REF}.supabase.co/functions/v1/showmojo-webhook`;

  // Issue 10: verify connection status by calling the server-side liveness probe
  const verifySmConnection = useCallback(async () => {
    setSmVerifying(true);
    try {
      const { data, error } = await supabase.functions.invoke("showmojo-verify", {
        method: "POST",
      });
      setSmConnected(!error && data?.connected === true);
    } catch {
      setSmConnected(false);
    }
    setSmVerifying(false);
  }, []);

  useEffect(() => {
    // Check if the SHOWMOJO_API_KEY secret is configured by calling the verify endpoint.
    // The key is stored server-side only — never read back to the client.
    async function checkSmKey() {
      setSmVerifying(true);
      try {
        const { data, error } = await supabase.functions.invoke("showmojo-verify", {
          method: "POST",
        });
        const connected = !error && data?.connected === true;
        setSmConnected(connected);
        // If the endpoint returned a real response (not "API key not configured"),
        // the secret exists in the environment.
        setSmKeyConfigured(connected || (data && data.error !== "API key not configured"));
      } catch {
        setSmConnected(false);
      }
      setSmVerifying(false);
    }
    checkSmKey().catch(() => {});
  }, []);

  // Load landlord Stripe status + integration status on mount
  useEffect(() => {
    async function loadStripeStatus() {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;
      const { data } = await supabase
        .from("landlords")
        .select("id, name, email, phone, stripe_account_id, stripe_onboarded")
        .eq("auth_user_id", user.id)
        .single();
      if (!data) setProfileMsg({ text: "Your details couldn't be loaded. Refresh the page to try again.", ok: false });
      if (data) {
        setProfile({ name: data.name || "", email: data.email || user.email || "", phone: data.phone || "" });
        setLandlordId(data.id);
        setStripeAccountId(data.stripe_account_id);
        setStripeOnboarded(data.stripe_onboarded || false);
      }
    }
    async function loadIntegStatus() {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session) return;
        const res = await fetch("/api/integrations-status", {
          headers: { Authorization: `Bearer ${session.access_token}` },
        });
        if (res.ok) setIntegStatus(await res.json());
      } catch { /* non-fatal */ }
    }
    loadStripeStatus();
    loadIntegStatus();
  }, []);

  // Handle Stripe redirect back after onboarding — verify directly with Stripe
  useEffect(() => {
    const stripeParam = searchParams.get("stripe");
    if (!stripeParam) return;
    setActiveSection("integrations");

    if (stripeParam === "success") {
      // Verify with Stripe directly and update Supabase
      async function verifyAndMark() {
        const { data: { user } } = await supabase.auth.getUser();
        if (!user) return;
        const { data: landlord } = await supabase
          .from("landlords")
          .select("id, stripe_account_id")
          .eq("auth_user_id", user.id)
          .single();
        if (!landlord?.stripe_account_id) return;

        // Call edge function to verify + mark onboarded
        const { data, error } = await supabase.functions.invoke("stripe-connect-verify", {
          body: { landlord_id: landlord.id, stripe_account_id: landlord.stripe_account_id },
        });

        if (!error && data?.onboarded) {
          setStripeOnboarded(true);
          setStripeAccountId(landlord.stripe_account_id);
          setLandlordId(landlord.id);
          setStripeStatusMsg("✓ Bank account connected! Payments will route to your account.");
        } else {
          setStripeStatusMsg("Stripe account created but verification pending — check back shortly.");
        }
      }
      verifyAndMark();
    } else if (stripeParam === "refresh") {
      setStripeStatusMsg("Onboarding session expired — please try again.");
    }
  }, [searchParams]);

  async function handleStripeConnect() {
    if (!landlordId) { setStripeStatusMsg("Landlord profile not found."); return; }
    setStripeLoading(true);
    setStripeStatusMsg("");
    try {
      const { data, error } = await supabase.functions.invoke("stripe-connect-onboard", {
        body: {
          landlord_id: landlordId,
          return_url:  `${window.location.origin}/landlord/settings?stripe=success`,
          refresh_url: `${window.location.origin}/landlord/settings?stripe=refresh`,
        },
      });
      if (error) throw Object.assign(new Error(await functionErrorMessage(error)), { _raw: error });
      if (data?.error) throw new Error(data.error);
      window.location.href = data.onboarding_url;
    } catch (err) {
      setStripeStatusMsg(err.message || "Failed to start onboarding.");
      setStripeLoading(false);
    }
  }

  async function saveProfile() {
    setSavingProfile(true); setProfileMsg({ text: "", ok: false });
    const { data, error } = await supabase.rpc("save_my_owner_profile", { p_name: profile.name, p_phone: profile.phone });
    setSavingProfile(false);
    const row = Array.isArray(data) ? data[0] : data;
    if (error || !row) { setProfileMsg({ text: error?.code === "22023" ? error.message : "Your details weren't saved. Please try again.", ok: false }); return; }
    setProfile({ name: row.name || "", email: row.email || "", phone: row.phone || "" });
    setProfileMsg({ text: "✓ Saved", ok: true });
  }

  async function updatePassword() {
    setPwMsg({ text: "", ok: false });
    if (!pwForm.current) { setPwMsg({ text: "Enter your current password.", ok: false }); return; }
    if (pwForm.newPw.length < 8) { setPwMsg({ text: "New password must be at least 8 characters.", ok: false }); return; }
    if (pwForm.newPw !== pwForm.confirm) { setPwMsg({ text: "New passwords do not match.", ok: false }); return; }
    // An unlocked phone or computer must not be enough to take over the account (F-23).
    const { data: { user } } = await supabase.auth.getUser();
    const { error: wrong } = user?.email ? await supabase.auth.signInWithPassword({ email: user.email, password: pwForm.current }) : { error: { status: 0 } };
    if (wrong) { setPwMsg({ text: wrong.status === 400 ? "Your current password isn't right." : "Your current password couldn't be checked. Please try again.", ok: false }); return; }
    const { error } = await supabase.auth.updateUser({ password: pwForm.newPw });
    if (error) { setPwMsg({ text: error.message, ok: false }); return; }
    setPwMsg({ text: "\u2713 Password updated successfully.", ok: true });
    setPwForm({ current: "", newPw: "", confirm: "" });
  }

  return (
    <LandlordLayout openMaintenance={0} unreadMessages={0}>
      <style>{`
        
        *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
        body { background: ${C.bg}; }
        .m-setting-nav-item:hover { background: ${C.raised} !important; color: ${C.text} !important; }
        ::-webkit-scrollbar { width: 4px; } ::-webkit-scrollbar-thumb { background: ${C.border}; border-radius: 2px; }
        .set-cols { display: grid; grid-template-columns: 200px minmax(0, 1fr); gap: 20px; }
        .set-nav { display: flex; flex-direction: column; gap: 2px; }
        .set-out { margin-top: 16px; }
        /* Phones: the sections sit in rows above the content, fields stack, and rows with buttons wrap. */
        @media (max-width: 767px) {
          .set-cols { grid-template-columns: minmax(0, 1fr); gap: 16px; }
          .set-nav { flex-direction: row; flex-wrap: wrap; gap: 4px; }
          .set-nav > * { min-height: 44px; display: flex; align-items: center; }
          .set-out { margin-top: 0; }
          .set-fields { grid-template-columns: minmax(0, 1fr) !important; }
          .set-row { flex-wrap: wrap; row-gap: 10px; }
          .set-row > * { min-width: 0; }
          .set-row > [style*="flex: 1"] { flex-basis: 150px !important; }   /* the name keeps room; the buttons move below */
          .set-cols code, .set-cols pre { overflow-wrap: anywhere; }
        }
      `}</style>

      <div className="l-page" style={{ background: C.bg, minHeight: "100vh", color: C.text, fontFamily: "var(--m-font)" }}>

        <div style={{ marginBottom: 28 }}>
          <div style={{ fontFamily: "var(--m-font)", fontSize:"var(--m-fs-title)", fontWeight: 600, color: C.text }}>Settings</div>
          <div style={{ fontSize: 13, color: C.textSub, marginTop: 3 }}>Manage your account, texts and alerts, and integrations</div>
        </div>

        <div className="set-cols">

          {/* Nav */}
          <div className="set-nav">
            {SETTING_SECTIONS.map(section => (
              <button type="button" key={section.id} className="m-setting-nav-item" aria-current={activeSection === section.id ? "true" : undefined}
                style={{ border: "none", textAlign: "left", fontFamily: "var(--m-font)", padding: "9px 14px", borderRadius: 7, fontSize: 13, fontWeight: activeSection === section.id ? 500 : 400, color: activeSection === section.id ? C.gold : C.textSub, background: activeSection === section.id ? `rgba(201,169,110,0.07)` : "transparent", borderLeft: `2px solid ${activeSection === section.id ? C.gold : "transparent"}`, cursor: "pointer", transition: "all 0.12s" }}
                onClick={() => setActiveSection(section.id)}
              >{section.label}</button>
            ))}
            <button type="button" className="set-out" style={{ border: "none", background: "none", textAlign: "left", fontFamily: "var(--m-font)", padding: "9px 14px", borderRadius: 7, fontSize: 13, color: C.red, cursor: "pointer", borderLeft: "2px solid transparent" }}
              onClick={async () => { clearScopedCache(); await supabase.auth.signOut(); navigate("/login"); }}>Sign out</button>
          </div>

          {/* Content */}
          <div>

            {activeSection === "profile" && (
              <>
                <Card>
                  <CardHeader title="Personal information" sub="Your name and contact details" />
                  <div style={{ padding: "20px" }}>
                    {profileMsg.text && <div role="status" style={{ fontSize: 13, fontWeight: 500, color: profileMsg.ok ? C.green : C.red, marginBottom: 14 }}>{profileMsg.text}</div>}
                    <div className="set-fields" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14, marginBottom: 14 }}>
                      <div><FieldLabel>Name</FieldLabel><Input label="Name" autoComplete="name" value={profile?.name || ""} onChange={e => setProfile(p => ({...p, name: e.target.value}))} /></div>
                      <div><FieldLabel>Phone</FieldLabel><Input label="Phone" type="tel" autoComplete="tel" value={profile?.phone || ""} onChange={e => setProfile(p => ({...p, phone: e.target.value}))} /></div>
                    </div>
                    <div style={{ marginBottom: 20 }}>
                      <FieldLabel>Email</FieldLabel><Input label="Email" type="email" readOnly value={profile?.email || ""} />
                      <div style={{ fontSize: 12, color: C.textSub, marginTop: 6 }}>Rent payouts are matched to this e-mail, so it can't be changed here.</div>
                    </div>
                    <PrimaryBtn onClick={saveProfile} disabled={!profile || savingProfile}>{savingProfile ? "Saving…" : "Save changes"}</PrimaryBtn>
                  </div>
                </Card>
                <Card>
                  <CardHeader title="Appearance" sub="Colours for your portal on this device. Tenants don't see this."/>
                  <div role="group" aria-label="Appearance" style={{ padding: 20, display: "flex", gap: 10 }}>
                    {[["light", "Light"], ["dark", "Dark"]].map(([mode, label]) => (
                      <button key={mode} type="button" aria-pressed={themeMode === mode} onClick={() => setLandlordTheme(mode)}
                        style={{ minHeight: 44, padding: "0 20px", borderRadius: 10, border: `1px solid ${themeMode === mode ? C.primary : C.borderStrong}`, background: themeMode === mode ? C.raised : "transparent", color: C.text, fontSize: 13, fontWeight: themeMode === mode ? 600 : 500, fontFamily: "var(--m-font)", cursor: "pointer" }}>
                        {label}
                      </button>
                    ))}
                  </div>
                </Card>
                <Card>
                  <CardHeader title="Password" sub="Change your login password" />
                  <div style={{ padding: "20px" }}>
                    {pwMsg.text && (
                      <div style={{ background: pwMsg.ok ? "rgba(114,176,42,0.1)" : "rgba(224,85,85,0.1)", color: pwMsg.ok ? C.green : C.red, fontSize: 12, padding: "10px 14px", borderRadius: 7, marginBottom: 14, border: `1px solid ${pwMsg.ok ? "rgba(114,176,42,0.2)" : "rgba(224,85,85,0.2)"}` }}>
                        {pwMsg.text}
                      </div>
                    )}
                    <div className="set-fields" style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 14, marginBottom: 20 }}>
                      <div><FieldLabel>Current password</FieldLabel><Input label="Current password" autoComplete="current-password" type="password" placeholder="••••••••" value={pwForm.current} onChange={e => setPwForm(f => ({...f, current: e.target.value}))} /></div>
                      <div><FieldLabel>New password</FieldLabel><Input label="New password" autoComplete="new-password" type="password" placeholder="••••••••" value={pwForm.newPw} onChange={e => setPwForm(f => ({...f, newPw: e.target.value}))} /></div>
                      <div><FieldLabel>Confirm new password</FieldLabel><Input label="Confirm new password" autoComplete="new-password" type="password" placeholder="••••••••" value={pwForm.confirm} onChange={e => setPwForm(f => ({...f, confirm: e.target.value}))} /></div>
                    </div>
                    <PrimaryBtn onClick={updatePassword}>Update password</PrimaryBtn>
                  </div>
                </Card>
              </>
            )}

            {activeSection === "vendors" && <VendorsSection />}

            {activeSection === "messaging" && <SmsOverview />}
            {activeSection === "team" && (
              <>
                <TeamAccessPanel/>
                <OwnerApprovalsPanel/>
              </>
            )}

            {activeSection === "integrations" && (
              <>
                {/* Stripe Connect — live */}
                <Card>
                  <CardHeader title="Stripe — Rent collection & payouts" sub="Connect your bank account to receive tenant payments automatically" />
                  <div style={{ padding: "20px" }}>
                    {stripeStatusMsg && (
                      <div style={{ background: stripeStatusMsg.startsWith("✓") ? "rgba(114,176,42,0.1)" : "rgba(224,85,85,0.1)", color: stripeStatusMsg.startsWith("✓") ? C.green : C.red, fontSize: 12, padding: "10px 14px", borderRadius: 7, marginBottom: 16, border: `1px solid ${stripeStatusMsg.startsWith("✓") ? "rgba(114,176,42,0.2)" : "rgba(224,85,85,0.2)"}` }}>
                        {stripeStatusMsg}
                      </div>
                    )}

                    <div className="set-row" style={{ display: "flex", alignItems: "center", gap: 16, marginBottom: 18 }}>
                      {/* Stripe logo placeholder */}
                      <div style={{ width: 48, height: 48, borderRadius: 10, background: "rgba(74,154,232,0.1)", border: `1px solid rgba(74,154,232,0.25)`, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                        <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
                          <rect x="2" y="5" width="20" height="14" rx="3" stroke={C.blue} strokeWidth="1.6"/>
                          <path d="M2 10h20" stroke={C.blue} strokeWidth="1.6"/>
                        </svg>
                      </div>
                      <div>
                        <div style={{ fontSize: 13, fontWeight: 600, color: C.text, marginBottom: 3 }}>
                          {stripeOnboarded ? "Bank account connected" : "Bank account not connected"}
                        </div>
                        <div style={{ fontSize: 12, color: C.textSub }}>
                          {stripeOnboarded
                            ? `Tenant payments route to your account automatically. Modus retains 5% platform fee.`
                            : "Connect your bank account so tenant rent payments are deposited directly to you."}
                        </div>
                        {stripeAccountId && (
                          <div style={{ fontSize: 11, color: C.textMuted, marginTop: 4 }}>
                            Account: {stripeAccountId}
                          </div>
                        )}
                      </div>
                    </div>

                    {stripeOnboarded ? (
                      <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                        <span style={{ fontSize: 12, fontWeight: 600, padding: "5px 12px", borderRadius: 20, background: "rgba(114,176,42,0.12)", color: C.green }}>● Connected</span>
                        <GhostBtn small onClick={handleStripeConnect}>Update bank info</GhostBtn>
                      </div>
                    ) : (
                      <button onClick={handleStripeConnect} disabled={stripeLoading}
                        style={{ background: stripeLoading ? "rgba(74,154,232,0.05)" : "rgba(74,154,232,0.1)", border: `1px solid rgba(74,154,232,0.3)`, color: C.blue, fontSize: 13, fontWeight: 500, padding: "9px 20px", borderRadius: 7, cursor: stripeLoading ? "not-allowed" : "pointer", fontFamily: "var(--m-font)", opacity: stripeLoading ? 0.7 : 1 }}>
                        {stripeLoading ? "Redirecting to Stripe…" : "Connect bank account →"}
                      </button>
                    )}

                    {stripeOnboarded && landlordId && <PayoutStatus landlordId={landlordId}/>}

                    <div style={{ marginTop: 16, padding: "12px 14px", background: C.raised, borderRadius: 8, border: `1px solid ${C.border}` }}>
                      <div style={{ fontSize: 11, color: C.textMuted, lineHeight: 1.6 }}>
                        <strong style={{ color: C.textSub }}>How it works:</strong> Tenants pay rent through Modus → Stripe collects the funds (usually {BANK_PAYMENT_TIME}) → 95% goes to your Stripe balance and then to your bank account → Modus retains the 5% platform fee automatically. No manual transfers needed.
                      </div>
                    </div>
                  </div>
                </Card>

                {/* Other integrations */}
                <Card>
                  <CardHeader title="Other integrations" />
                  {[
                    { name: "Plaid",      sub: "Bank account verification for ACH payments", connected: integStatus.plaid,      color: C.green },
                    { name: "Resend",     sub: "Email notifications and receipts",           connected: integStatus.resend,     color: C.gold  },
                    { name: "Twilio",     sub: "SMS notifications to landlord",              connected: integStatus.twilio,     color: C.amber },
                    { name: "QuickBooks", sub: "Sync income and expenses to QBO",            connected: integStatus.quickbooks, color: C.textSub },
                  ].map((integ, i, arr) => (
                    <div key={i} className="set-row" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 20px", borderBottom: i === arr.length - 1 ? "none" : `1px solid ${C.border}` }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                        <div style={{ width: 38, height: 38, borderRadius: 8, background: `${integ.color}18`, border: `1px solid ${integ.color}33`, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                          <div style={{ width: 14, height: 14, borderRadius: "50%", background: integ.color }} />
                        </div>
                        <div>
                          <div style={{ fontSize: 13, fontWeight: 600, color: C.text }}>{integ.name}</div>
                          <div style={{ fontSize: 11, color: C.textSub, marginTop: 2 }}>{integ.sub}</div>
                        </div>
                      </div>
                      {integ.connected
                        ? <span style={{ fontSize: 11, fontWeight: 600, padding: "4px 10px", borderRadius: 20, background: `${C.green}15`, color: C.green }}>● Connected</span>
                        : <span style={{ fontSize: 11, fontWeight: 600, padding: "4px 10px", borderRadius: 20, background: C.raised, color: C.textSub }}>Not connected</span>
                      }
                    </div>
                  ))}
                </Card>
              </>
            )}

            {activeSection === "showmojo" && (
              <>
                <Card>
                  <CardHeader title="ShowMojo — Leasing pipeline" sub="Connect ShowMojo to automatically track prospects through your leasing pipeline" />
                  <div style={{ padding: "20px" }}>
                    {/* Connection status badge — reflects a live API test via server-side key */}
                    <div className="set-row" style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 20, padding: "12px 16px", borderRadius: 10, background: smConnected ? "rgba(93,187,99,0.07)" : C.raised, border: `1px solid ${smConnected ? "rgba(93,187,99,0.2)" : C.border}` }}>
                      <div style={{ width: 10, height: 10, borderRadius: "50%", background: smVerifying ? C.amber : smConnected ? C.green : C.textMuted, flexShrink: 0 }} />
                      <div style={{ flex: 1 }}>
                        <div style={{ fontSize: 13, fontWeight: 600, color: smVerifying ? C.amber : smConnected ? C.green : C.textSub }}>
                          {smVerifying ? "Checking…" : smConnected ? "Connected" : "Not connected"}
                        </div>
                        <div style={{ fontSize: 11, color: C.textMuted, marginTop: 1 }}>
                          {smVerifying
                            ? "Verifying API key with ShowMojo…"
                            : smConnected
                            ? "API key verified — ShowMojo events will flow into your leasing pipeline."
                            : smKeyConfigured
                            ? "API key is set but could not connect to ShowMojo. Check the key in Supabase secrets."
                            : "Set SHOWMOJO_API_KEY in Supabase Edge Function secrets to connect."}
                        </div>
                      </div>
                      {!smVerifying && (
                        <button type="button" onClick={verifySmConnection}
                          style={{ padding: "5px 12px", borderRadius: 7, border: `1px solid ${C.border}`, background: "transparent", color: C.textSub, fontSize: 11, cursor: "pointer", fontFamily: "var(--m-font)", whiteSpace: "nowrap" }}>
                          Re-check
                        </button>
                      )}
                    </div>

                    {/* API key management — key lives in Supabase secrets, never client-side */}
                    <div style={{ marginBottom: 18, padding: "12px 14px", background: C.raised, borderRadius: 8, border: `1px solid ${C.border}` }}>
                      <div style={{ fontSize: 12, fontWeight: 600, color: C.textSub, marginBottom: 4 }}>API Key</div>
                      <div style={{ fontSize: 12, color: C.textMuted, lineHeight: 1.6 }}>
                        {smKeyConfigured
                          ? "••••••••••••••••••••••••  (stored in Supabase secrets)"
                          : "Not configured — see setup instructions below."}
                      </div>
                      <div style={{ fontSize: 11, color: C.textMuted, marginTop: 6 }}>
                        Find your API key in ShowMojo → Account Settings → API. Set it via:
                        <br />
                        <code style={{ fontFamily: "monospace", color: C.text }}>supabase secrets set SHOWMOJO_API_KEY=&lt;key&gt;</code>
                      </div>
                    </div>

                    <div style={{ marginTop: 4, borderTop: `1px solid ${C.border}`, paddingTop: 20 }}>
                      <div style={{ fontSize: 12, fontWeight: 600, color: C.textSub, marginBottom: 10 }}>Webhook URL</div>
                      <div style={{ fontSize: 11, color: C.textMuted, marginBottom: 8 }}>
                        Register this URL in ShowMojo → Export Settings → Leads Webhook
                      </div>
                      <div style={{ display: "flex", gap: 8 }}>
                        <input readOnly value={smWebhookUrl}
                          style={{ flex: 1, padding: "9px 12px", fontSize: 12, border: `1px solid ${C.border}`, borderRadius: 7, background: C.raised, color: C.textSub, outline: "none", boxSizing: "border-box", fontFamily: "var(--m-font)", fontVariantNumeric: "tabular-nums" }}
                        />
                        <button type="button"
                          onClick={() => { navigator.clipboard.writeText(smWebhookUrl).catch(() => {}); }}
                          style={{ padding: "0 14px", borderRadius: 7, border: `1px solid ${C.border}`, background: "transparent", color: C.action, fontSize: 12, cursor: "pointer", fontFamily: "var(--m-font)", whiteSpace: "nowrap" }}>
                          Copy
                        </button>
                      </div>
                    </div>

                    <div style={{ marginTop: 20, padding: "12px 14px", background: C.raised, borderRadius: 8, border: `1px solid ${C.border}` }}>
                      <div style={{ fontSize: 11, fontWeight: 600, color: C.textSub, marginBottom: 6 }}>Setup checklist</div>
                      {[
                        "supabase secrets set SHOWMOJO_API_KEY=<your_key>",
                        "supabase secrets set SHOWMOJO_WEBHOOK_SECRET=<signing_secret>",
                        "supabase secrets set MODUS_LANDLORD_ID=<your_landlord_uuid>",
                        "Copy the webhook URL above → ShowMojo → Export Settings → Leads Webhook",
                        "Apply the leasing_pipeline migration: supabase db push",
                      ].map((step, i) => (
                        <div key={i} style={{ display: "flex", gap: 8, marginBottom: 4 }}>
                          <span style={{ color: C.textMuted, fontSize: 11 }}>{i + 1}.</span>
                          <code style={{ fontSize: 11, color: C.textMuted, fontFamily: "monospace" }}>{step}</code>
                        </div>
                      ))}
                    </div>
                  </div>
                </Card>
              </>
            )}

            {activeSection === "billing" && (
              <>
                <Card>
                  <CardHeader title="Current plan" sub="Modus PM — Self-hosted" action={<span style={{ fontSize: 11, fontWeight: 600, padding: "4px 12px", background: `${C.green}15`, color: C.green, borderRadius: 20 }}>Active</span>} />
                  <div style={{ padding: "20px" }}>
                    <div style={{ fontFamily: "var(--m-font)", fontSize:"var(--m-fs-stat)", fontVariantNumeric:"tabular-nums", fontWeight: 600, color: C.gold, marginBottom: 6 }}>$0<span style={{ fontSize: 14, fontWeight:600, color: C.textSub }}>/month</span></div>
                    <div style={{ fontSize: 13, color: C.textSub, marginBottom: 18 }}>You built this. No subscription fees.</div>
                    {["Unlimited properties", "Unlimited tenants", "Rent collection via Stripe", "Maintenance tracking", "Financial reports & DSCR"].map((f, i) => (
                      <div key={i} style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10, fontSize: 13, color: C.textSub }}>
                        <span style={{ color: C.green, fontWeight: 600 }}>✓</span>{f}
                      </div>
                    ))}
                  </div>
                </Card>
              </>
            )}
          </div>
        </div>
      </div>
    </LandlordLayout>
  );
}
