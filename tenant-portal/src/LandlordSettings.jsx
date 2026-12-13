import React, { useState, useEffect, useCallback, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { supabase } from "./supabase";
import { usePageState, usePageLoading } from "./lib/pageState";
import LandlordLayout from "./LandlordLayout";
import { functionErrorMessage } from "./lib/functionError";
import { PrimaryBtn } from "./ui/Button";

const C = {
  bg:       "#0B0D10",
  surface:  "#15191F",
  raised:   "#1C2129",
  border:   "#262B33",
  text:     "#F5F2EB",
  textSub:  "#B7BBC4",
  textMuted:"#9298A3",
  gold:     "#C9A968",
  goldDim:  "#6B4F24",
  blue:     "#6AAEF0",
  green:    "#72B02A",
  red:      "#F07070",
  amber:    "#F0A430",
};

const TRADE_CATEGORIES = [
  { id: "plumbing",   label: "Plumbing",   icon: "🚿" },
  { id: "electrical", label: "Electrical", icon: "⚡" },
  { id: "hvac",       label: "HVAC",       icon: "🌡️" },
  { id: "appliance",  label: "Appliance",  icon: "🍳" },
  { id: "pest",       label: "Pest",       icon: "🐛" },
  { id: "general",    label: "General",    icon: "🔧" },
  { id: "other",      label: "Other",      icon: "📋" },
];

const NOTIFICATION_SETTINGS = [
  { id: "rent_received",   label: "Rent payment received",     sub: "When a tenant pays rent",             email: true,  sms: true  },
  { id: "rent_late",       label: "Rent payment overdue",      sub: "When rent is 1+ days past due",       email: true,  sms: true  },
  { id: "maintenance_new", label: "New maintenance request",   sub: "When a tenant submits a request",     email: true,  sms: false },
  { id: "maintenance_upd", label: "Maintenance status update", sub: "When a ticket status changes",        email: true,  sms: false },
  { id: "lease_expiry",    label: "Lease expiring soon",       sub: "90 days before a lease expires",      email: true,  sms: false },
  { id: "new_message",     label: "New tenant message",        sub: "When a tenant sends you a message",   email: false, sms: true  },
  { id: "insurance_lapse", label: "Insurance policy lapsed",   sub: "When a tenant's policy expires",      email: true,  sms: false },
];

const SETTING_SECTIONS = [
  { id: "profile",       label: "Profile" },
  { id: "company",       label: "Company" },
  { id: "vendors",       label: "Vendors" },
  { id: "notifications", label: "Notifications" },
  { id: "team",          label: "Team & Access" },
  { id: "integrations",  label: "Integrations" },
  { id: "showmojo",      label: "ShowMojo" },
  { id: "billing",       label: "Billing & Plan" },
];

function FieldLabel({ children }) {
  return <label style={{ fontSize:12, fontWeight: 600, color: C.textSub, display: "block", marginBottom: 5 }}>{children}</label>;
}

function Input({ value, onChange, placeholder, type = "text" }) {
  const [focused, setFocused] = useState(false);
  return (
    <input type={type} value={value} onChange={onChange} placeholder={placeholder}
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
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "16px 20px", borderBottom: `1px solid ${C.border}` }}>
      <div>
        <div style={{ fontSize: 14, fontWeight: 600, color: C.text }}>{title}</div>
        {sub && <div style={{ fontSize: 12, color: C.textSub, marginTop: 2 }}>{sub}</div>}
      </div>
      {action}
    </div>
  );
}

function Toggle({ on, onToggle }) {
  return (
    <div onClick={onToggle} style={{ width: 36, height: 20, borderRadius: 10, background: on ? "rgba(201,169,110,0.30)" : C.raised, border: `1px solid ${on ? C.gold : C.border}`, position: "relative", cursor: "pointer", transition: "all 0.2s", flexShrink: 0 }}>
      <div style={{ width: 14, height: 14, borderRadius: "50%", background: on ? C.gold : C.textMuted, position: "absolute", top: 2, left: on ? 19 : 2, transition: "left 0.2s" }} />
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

          <div style={{ marginBottom: 14 }}><FieldLabel>Vendor / company name *</FieldLabel><Input value={form.name} onChange={e => update("name", e.target.value)} placeholder="e.g. Mike's Plumbing" /></div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 14 }}>
            <div><FieldLabel>Phone</FieldLabel><Input value={form.phone} onChange={e => update("phone", e.target.value)} placeholder="(614) 555-0101" /></div>
            <div><FieldLabel>Email</FieldLabel><Input type="email" value={form.email} onChange={e => update("email", e.target.value)} placeholder="mike@plumbing.com" /></div>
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
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", marginBottom: 16 }}>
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
              <div key={v.id} style={{ display: "flex", alignItems: "center", gap: 14, padding: "14px 18px", borderBottom: i < filtered.length - 1 ? `1px solid ${C.border}` : "none", opacity: v.active ? 1 : 0.5 }}>
                <div style={{ width: 40, height: 40, borderRadius: 9, background: `${C.gold}18`, border: `1px solid ${C.goldDim}`, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 18, flexShrink: 0 }}>
                  {cat?.icon || "🔧"}
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 2 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, color: C.text }}>{v.name}</div>
                    {!v.active && <span style={{ fontSize: 9, fontWeight: 600, padding: "2px 6px", borderRadius: 4, background: "rgba(92,98,112,0.2)", color: C.textMuted }}>Inactive</span>}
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
  const [invitations, setInvitations]   = useState([]);
  const [assignments, setAssignments]   = useState([]);
  const [properties, setProperties]     = useState([]);
  const [loading, setLoading]           = useState(true);
  const [showInviteForm, setShowInvite] = useState(false);
  const [inviteEmail, setInviteEmail]   = useState("");
  const [inviting, setInviting]         = useState(false);
  const [inviteErr, setInviteErr]       = useState(null);
  const [copiedId, setCopiedId]         = useState(null);
  const [assigning, setAssigning]       = useState(null);
  const [assignPropId, setAssignPropId] = useState("");
  const [saving, setSaving]             = useState(false);
  const borderStrong = C.borderStrong || "#3A414C";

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

  return (
    <>
      {/* Owner card */}
      <Card style={{ marginBottom: 14 }}>
        <CardHeader title="Team & Access" sub="Invite property managers — assign properties, revoke access"/>
        <div style={{ display: "flex", alignItems: "center", gap: 14, padding: "14px 20px" }}>
          <div style={{ width: 36, height: 36, borderRadius: "50%", background: `${C.gold}22`, border: `1px solid ${C.gold}44`, color: C.gold, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 600 }}>AW</div>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 13, fontWeight: 600, color: C.text }}>Andrew Wagner</div>
            <div style={{ fontSize: 11, color: C.textSub }}>andrewwagner27@gmail.com</div>
          </div>
          <span style={{ fontSize: 10, fontWeight: 600, padding: "3px 8px", borderRadius: 5, background: `${C.gold}18`, color: C.gold }}>Owner</span>
        </div>
      </Card>

      {/* Invitations */}
      <Card style={{ marginBottom: 14 }}>
        <CardHeader title="Pending Invitations" action={<PrimaryBtn onClick={() => setShowInvite(v => !v)}>+ Invite Manager</PrimaryBtn>}/>

        {showInviteForm && (
          <div style={{ padding: "14px 20px", borderBottom: `1px solid ${C.border}` }}>
            <form onSubmit={sendInvite} style={{ display: "flex", gap: 10, alignItems: "flex-end" }}>
              <div style={{ flex: 1 }}>
                <label style={{ display: "block", fontSize: 12, color: C.textSub, marginBottom: 4 }}>Manager's email address</label>
                <input type="email" value={inviteEmail} onChange={e => setInviteEmail(e.target.value)} required placeholder="manager@example.com"
                  style={{ width: "100%", background: C.raised, border: `1px solid ${borderStrong}`, borderRadius: 7, padding: "8px 12px", color: C.text, fontSize: 13, fontFamily: "var(--m-font)" }}/>
              </div>
              <button type="submit" disabled={inviting}
                style={{ background: C.action, color: C.onGold, border: "none", borderRadius: 8, padding: "9px 18px", fontSize: 13, fontWeight: 600, cursor: inviting ? "default" : "pointer", opacity: inviting ? 0.7 : 1, fontFamily: "var(--m-font)", whiteSpace: "nowrap" }}>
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
          <div style={{ padding: "16px 20px", fontSize: 13, color: C.textSub }}>Loading…</div>
        ) : invitations.length === 0 ? (
          <div style={{ padding: "16px 20px", fontSize: 13, color: C.textSub }}>No invitations sent yet.</div>
        ) : invitations.map((inv, i) => (
          <div key={inv.id} style={{ display: "flex", alignItems: "center", gap: 12, padding: "12px 20px", borderBottom: i < invitations.length - 1 ? `1px solid ${C.border}` : "none" }}>
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 13, color: C.text }}>{inv.email}</div>
              <div style={{ fontSize: 11, color: C.textSub }}>Sent {new Date(inv.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric" })} · Expires {new Date(inv.expires_at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</div>
            </div>
            <span style={{ fontSize: 10, fontWeight: 600, padding: "2px 8px", borderRadius: 10, background: `${statusColor[inv.status] || C.textMuted}18`, color: statusColor[inv.status] || C.textMuted }}>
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
          <div style={{ padding: "16px 20px", fontSize: 13, color: C.textSub }}>Loading…</div>
        ) : Object.keys(byManager).length === 0 ? (
          <div style={{ padding: "16px 20px", fontSize: 13, color: C.textSub }}>No active managers yet. Invite one above, then assign properties here once they accept.</div>
        ) : Object.values(byManager).map(mgr => (
          <div key={mgr.managerId} style={{ borderBottom: `1px solid ${C.border}` }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "12px 20px 8px" }}>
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
                  style={{ background: C.action, color: C.onGold, border: "none", borderRadius: 7, padding: "7px 14px", fontSize: 13, fontWeight: 600, cursor: !assignPropId || saving ? "default" : "pointer", opacity: !assignPropId || saving ? 0.6 : 1, fontFamily: "var(--m-font)" }}>Add</button>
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
  const [items, setItems]         = useState([]);
  const [loading, setLoading]     = useState(true);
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
        <div style={{ padding: "16px 20px", fontSize: 13, color: C.textSub }}>Loading…</div>
      ) : filtered.length === 0 ? (
        <div style={{ padding: "16px 20px", fontSize: 13, color: C.textSub }}>No {filterStatus === "all" ? "" : filterStatus} requests.</div>
      ) : filtered.map((item, i) => (
        <div key={item.id} style={{ borderTop: `1px solid ${C.border}`, padding: "14px 20px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10 }}>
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
            <span style={{ fontSize: 10, fontWeight: 600, padding: "2px 8px", borderRadius: 10, background: `${STATUS_COLORS[item.status] || C.textMuted}18`, color: STATUS_COLORS[item.status] || C.textMuted, flexShrink: 0 }}>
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
                style={{ width: "100%", background: C.surface, border: `1px solid ${C.borderStrong || "#3A414C"}`, borderRadius: 7, padding: "8px 10px", color: C.text, fontSize: 12, fontFamily: "var(--m-font)", resize: "vertical", boxSizing: "border-box" }}/>
              <div style={{ marginTop: 8, display: "flex", gap: 8 }}>
                <button onClick={() => resolve(item.id, resolving.decision, noteText)} disabled={saving}
                  style={{ background: C.action, color: C.onGold, border: "none", borderRadius: 7, padding: "7px 14px", fontSize: 12, fontWeight: 600, cursor: saving ? "default" : "pointer", opacity: saving ? 0.7 : 1, fontFamily: "var(--m-font)" }}>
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
  const [activeSection, setActiveSection] = useState("profile");
  const [saved, setSaved]                 = useState(false);
  const [notifs, setNotifs]               = useState(NOTIFICATION_SETTINGS);
  const [profile, setProfile]             = useState({ firstName: "Andrew", lastName: "Wagner", email: "andrewwagner27@gmail.com", phone: "(614) 555-0100" });
  const [company, setCompany]             = useState({ name: "Modus Property Management", address: "Columbus, OH", ein: "**-*******", website: "moduspm.com" });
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

  // ShowMojo integration state
  const [smApiKey,    setSmApiKey]    = useState("");
  const [smKeyMasked, setSmKeyMasked] = useState(true);
  const [smSaving,    setSmSaving]    = useState(false);
  const [smSaved,     setSmSaved]     = useState(false);
  const [smConnected, setSmConnected] = useState(false);
  const [smVerifying, setSmVerifying] = useState(false);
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
    // Check if a ShowMojo API key flag is saved; if so, run a live connection test.
    // The actual key is stored server-side (Supabase secret) — never in the browser.
    async function checkSmKey() {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;
      const { data } = await supabase
        .from("landlords")
        .select("showmojo_api_key_saved")
        .eq("auth_user_id", user.id)
        .maybeSingle();
      if (data?.showmojo_api_key_saved) {
        setSmApiKey("••••••••••••••••••••••••");
        // Issue 10: verify with a live API call, not just a flag check
        await verifySmConnection();
      }
    }
    checkSmKey().catch(() => {});
  }, [verifySmConnection]);

  // Load landlord Stripe status + integration status on mount
  useEffect(() => {
    async function loadStripeStatus() {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;
      const { data } = await supabase
        .from("landlords")
        .select("id, stripe_account_id, stripe_onboarded")
        .eq("auth_user_id", user.id)
        .single();
      if (data) {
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

  function save() { setSaved(true); setTimeout(() => setSaved(false), 2500); }
  function toggleNotif(id, type) { setNotifs(prev => prev.map(n => n.id === id ? { ...n, [type]: !n[type] } : n)); }

  async function updatePassword() {
    setPwMsg({ text: "", ok: false });
    if (!pwForm.current) { setPwMsg({ text: "Enter your current password.", ok: false }); return; }
    if (pwForm.newPw.length < 8) { setPwMsg({ text: "New password must be at least 8 characters.", ok: false }); return; }
    if (pwForm.newPw !== pwForm.confirm) { setPwMsg({ text: "New passwords do not match.", ok: false }); return; }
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
      `}</style>

      <div style={{ background: C.bg, minHeight: "100vh", color: C.text, fontFamily: "var(--m-font)", padding: "28px 32px 48px" }}>

        <div style={{ marginBottom: 28 }}>
          <div style={{ fontFamily: "var(--m-font)", fontSize:"var(--m-fs-title)", fontWeight: 600, color: C.text }}>Settings</div>
          <div style={{ fontSize: 13, color: C.textSub, marginTop: 3 }}>Manage your account, notifications, and integrations</div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "200px 1fr", gap: 20 }}>

          {/* Nav */}
          <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
            {SETTING_SECTIONS.map(section => (
              <div key={section.id} className="m-setting-nav-item"
                style={{ padding: "9px 14px", borderRadius: 7, fontSize: 13, fontWeight: activeSection === section.id ? 500 : 400, color: activeSection === section.id ? C.gold : C.textSub, background: activeSection === section.id ? `rgba(201,169,110,0.07)` : "transparent", borderLeft: `2px solid ${activeSection === section.id ? C.gold : "transparent"}`, cursor: "pointer", transition: "all 0.12s" }}
                onClick={() => setActiveSection(section.id)}
              >{section.label}</div>
            ))}
            <div style={{ marginTop: 16, padding: "9px 14px", borderRadius: 7, fontSize: 13, color: C.red, cursor: "pointer", borderLeft: "2px solid transparent" }}
              onClick={() => navigate("/login")}>Sign out</div>
          </div>

          {/* Content */}
          <div>

            {activeSection === "profile" && (
              <>
                <Card>
                  <CardHeader title="Personal information" sub="Your name and contact details" action={saved && <span style={{ fontSize: 12, color: C.green, fontWeight: 600 }}>✓ Saved!</span>} />
                  <div style={{ padding: "20px" }}>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14, marginBottom: 14 }}>
                      <div><FieldLabel>First name</FieldLabel><Input value={profile.firstName} onChange={e => setProfile(p => ({...p, firstName: e.target.value}))} /></div>
                      <div><FieldLabel>Last name</FieldLabel><Input value={profile.lastName} onChange={e => setProfile(p => ({...p, lastName: e.target.value}))} /></div>
                    </div>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14, marginBottom: 20 }}>
                      <div><FieldLabel>Email</FieldLabel><Input type="email" value={profile.email} onChange={e => setProfile(p => ({...p, email: e.target.value}))} /></div>
                      <div><FieldLabel>Phone</FieldLabel><Input value={profile.phone} onChange={e => setProfile(p => ({...p, phone: e.target.value}))} /></div>
                    </div>
                    <PrimaryBtn onClick={save}>Save changes</PrimaryBtn>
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
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 14, marginBottom: 20 }}>
                      <div><FieldLabel>Current password</FieldLabel><Input type="password" placeholder="••••••••" value={pwForm.current} onChange={e => setPwForm(f => ({...f, current: e.target.value}))} /></div>
                      <div><FieldLabel>New password</FieldLabel><Input type="password" placeholder="••••••••" value={pwForm.newPw} onChange={e => setPwForm(f => ({...f, newPw: e.target.value}))} /></div>
                      <div><FieldLabel>Confirm new password</FieldLabel><Input type="password" placeholder="••••••••" value={pwForm.confirm} onChange={e => setPwForm(f => ({...f, confirm: e.target.value}))} /></div>
                    </div>
                    <PrimaryBtn onClick={updatePassword}>Update password</PrimaryBtn>
                  </div>
                </Card>
              </>
            )}

            {activeSection === "company" && (
              <Card>
                <CardHeader title="Company information" sub="Shown on leases, receipts, and PDF reports" action={saved && <span style={{ fontSize: 12, color: C.green, fontWeight: 600 }}>✓ Saved!</span>} />
                <div style={{ padding: "20px" }}>
                  <div style={{ marginBottom: 14 }}><FieldLabel>Company name</FieldLabel><Input value={company.name} onChange={e => setCompany(p => ({...p, name: e.target.value}))} /></div>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14, marginBottom: 14 }}>
                    <div><FieldLabel>Business address</FieldLabel><Input value={company.address} onChange={e => setCompany(p => ({...p, address: e.target.value}))} /></div>
                    <div><FieldLabel>EIN</FieldLabel><Input value={company.ein} onChange={e => setCompany(p => ({...p, ein: e.target.value}))} placeholder="XX-XXXXXXX" /></div>
                  </div>
                  <div style={{ marginBottom: 20 }}><FieldLabel>Website</FieldLabel><Input value={company.website} onChange={e => setCompany(p => ({...p, website: e.target.value}))} placeholder="moduspm.com" /></div>
                  <PrimaryBtn onClick={save}>Save changes</PrimaryBtn>
                </div>
              </Card>
            )}

            {activeSection === "vendors" && <VendorsSection />}

            {activeSection === "notifications" && (
              <Card>
                <CardHeader title="Notification preferences" sub="Choose how you receive alerts for each event" />
                <div style={{ display: "flex", justifyContent: "flex-end", padding: "10px 20px 0", gap: 40 }}>
                  <span style={{ fontSize: 10, fontWeight: 600, color: C.textMuted, width: 36, textAlign: "center", letterSpacing: "0.08em" }}>EMAIL</span>
                  <span style={{ fontSize: 10, fontWeight: 600, color: C.textMuted, width: 36, textAlign: "center", letterSpacing: "0.08em" }}>SMS</span>
                </div>
                {notifs.map((n, i) => (
                  <div key={n.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "13px 20px", borderBottom: i === notifs.length - 1 ? "none" : `1px solid ${C.border}` }}>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: 13, fontWeight: 500, color: C.text }}>{n.label}</div>
                      <div style={{ fontSize: 11, color: C.textSub, marginTop: 2 }}>{n.sub}</div>
                    </div>
                    <div style={{ display: "flex", gap: 40, flexShrink: 0 }}>
                      <Toggle on={n.email} onToggle={() => toggleNotif(n.id, "email")} />
                      <Toggle on={n.sms}   onToggle={() => toggleNotif(n.id, "sms")}   />
                    </div>
                  </div>
                ))}
              </Card>
            )}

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

                    <div style={{ display: "flex", alignItems: "center", gap: 16, marginBottom: 18 }}>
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

                    <div style={{ marginTop: 16, padding: "12px 14px", background: C.raised, borderRadius: 8, border: `1px solid ${C.border}` }}>
                      <div style={{ fontSize: 11, color: C.textMuted, lineHeight: 1.6 }}>
                        <strong style={{ color: C.textSub }}>How it works:</strong> Tenants pay rent through Modus → Stripe collects the funds → 95% deposits to your bank account within 3–5 business days → Modus retains the 5% platform fee automatically. No manual transfers needed.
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
                    <div key={i} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "14px 20px", borderBottom: i === arr.length - 1 ? "none" : `1px solid ${C.border}` }}>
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
                        : <GhostBtn small onClick={() => {}}>Connect</GhostBtn>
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
                    {/* Connection status badge — reflects a live API test, not just a saved flag */}
                    <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 20, padding: "12px 16px", borderRadius: 10, background: smConnected ? "rgba(93,187,99,0.07)" : C.raised, border: `1px solid ${smConnected ? "rgba(93,187,99,0.2)" : C.border}` }}>
                      <div style={{ width: 10, height: 10, borderRadius: "50%", background: smVerifying ? C.amber : smConnected ? C.green : C.textMuted, flexShrink: 0 }} />
                      <div style={{ flex: 1 }}>
                        <div style={{ fontSize: 13, fontWeight: 600, color: smVerifying ? C.amber : smConnected ? C.green : C.textSub }}>
                          {smVerifying ? "Checking…" : smConnected ? "Connected" : "Not connected"}
                        </div>
                        <div style={{ fontSize: 11, color: C.textMuted, marginTop: 1 }}>
                          {smVerifying ? "Verifying API key with ShowMojo…" : smConnected ? "API key verified — ShowMojo events will flow into your leasing pipeline." : "Save your API key below and register the webhook URL in ShowMojo."}
                        </div>
                      </div>
                      {!smVerifying && smApiKey.startsWith("•") && (
                        <button type="button" onClick={verifySmConnection}
                          style={{ padding: "5px 12px", borderRadius: 7, border: `1px solid ${C.border}`, background: "transparent", color: C.textSub, fontSize: 11, cursor: "pointer", fontFamily: "var(--m-font)", whiteSpace: "nowrap" }}>
                          Re-check
                        </button>
                      )}
                    </div>

                    {/* API Key */}
                    <div style={{ marginBottom: 18 }}>
                      <label style={{ fontSize: 12, fontWeight: 600, color: C.textSub, display: "block", marginBottom: 6 }}>ShowMojo API Key</label>
                      <div style={{ display: "flex", gap: 8 }}>
                        <input
                          type={smKeyMasked ? "password" : "text"}
                          value={smApiKey}
                          onChange={(e) => setSmApiKey(e.target.value)}
                          placeholder="Paste your ShowMojo API key"
                          style={{ flex: 1, padding: "9px 12px", fontSize: 13, border: `1px solid ${C.border}`, borderRadius: 7, background: C.raised, color: C.text, outline: "none", boxSizing: "border-box", fontFamily: "var(--m-font)" }}
                        />
                        <button type="button" onClick={() => setSmKeyMasked((v) => !v)}
                          style={{ padding: "0 14px", borderRadius: 7, border: `1px solid ${C.border}`, background: "transparent", color: C.textSub, fontSize: 12, cursor: "pointer", fontFamily: "var(--m-font)", whiteSpace: "nowrap" }}>
                          {smKeyMasked ? "Show" : "Hide"}
                        </button>
                      </div>
                      <div style={{ fontSize: 11, color: C.textMuted, marginTop: 5 }}>
                        Find your API key in ShowMojo Dashboard → Account Settings → API
                      </div>
                    </div>

                    {/* Save button — key is sent to a server-side Edge Function,
                        never stored in a client-readable Supabase column */}
                    <button type="button" disabled={smSaving || !smApiKey.trim() || smApiKey.startsWith("•")}
                      onClick={async () => {
                        setSmSaving(true);
                        try {
                          // Issue 7: route the key to the server-side store via Edge Function
                          const { error } = await supabase.functions.invoke("showmojo-save-key", {
                            method: "POST",
                            body: { api_key: smApiKey.trim() },
                          });
                          if (error) throw error;
                          setSmApiKey("••••••••••••••••••••••••");
                          setSmKeyMasked(true);
                          setSmSaved(true);
                          setTimeout(() => setSmSaved(false), 3000);
                          // Issue 10: verify the saved key is live
                          await verifySmConnection();
                        } catch (err) {
                          console.error("Failed to save ShowMojo API key", err);
                        }
                        setSmSaving(false);
                      }}
                      style={{ minHeight: 38, padding: "0 18px", borderRadius: 7, border: "none", background: C.action, color: C.onGold, fontSize: 13, fontWeight: 600, cursor: "pointer", fontFamily: "var(--m-font)", opacity: (smSaving || !smApiKey.trim() || smApiKey.startsWith("•")) ? 0.5 : 1 }}>
                      {smSaving ? "Saving…" : smSaved ? "Saved ✓" : "Save API Key"}
                    </button>

                    <div style={{ marginTop: 24, borderTop: `1px solid ${C.border}`, paddingTop: 20 }}>
                      <div style={{ fontSize: 12, fontWeight: 600, color: C.textSub, marginBottom: 10 }}>Webhook URL</div>
                      <div style={{ fontSize: 11, color: C.textMuted, marginBottom: 8 }}>
                        Register this URL in ShowMojo Dashboard → Export Settings → Leads Webhook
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
                        "Save your ShowMojo API key above",
                        "Copy the webhook URL and paste it in ShowMojo → Export Settings → Leads Webhook",
                        "Set SHOWMOJO_WEBHOOK_SECRET in Supabase Edge Function secrets",
                        "Apply the leasing_pipeline migration to your Supabase project",
                      ].map((step, i) => (
                        <div key={i} style={{ display: "flex", gap: 8, marginBottom: 4 }}>
                          <span style={{ color: C.textMuted, fontSize: 11 }}>{i + 1}.</span>
                          <span style={{ fontSize: 11, color: C.textMuted }}>{step}</span>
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
                <div style={{ background: "rgba(224,85,85,0.06)", border: `1px solid rgba(224,85,85,0.2)`, borderRadius: 10, padding: "18px 20px" }}>
                  <div style={{ fontSize: 13, fontWeight: 600, color: C.red, marginBottom: 6 }}>Danger zone</div>
                  <div style={{ fontSize: 12, color: C.textSub, marginBottom: 14 }}>These actions are irreversible. Proceed with caution.</div>
                  <div style={{ display: "flex", gap: 10 }}>
                    <GhostBtn danger onClick={() => {}}>Export all data</GhostBtn>
                    <GhostBtn danger onClick={() => {}}>Delete account</GhostBtn>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </LandlordLayout>
  );
}