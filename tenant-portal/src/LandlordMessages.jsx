import { useState, useEffect, useRef, useMemo } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { Search, Wrench } from "lucide-react";
import { supabase, sessionUser } from "./supabase";
import { usePageState, usePageLoading, pageEpoch, peekPageState, seedPage } from "./lib/pageState";
import { registerPreload } from "./lib/preload";
import LandlordLayout from "./LandlordLayout";
import { PrimaryBtn } from "./ui/Button";
import { useMessageScroll } from "./lib/messageScroll";
import { usePropertyScope, ALL } from "./lib/propertyScope";
import { exportConversationPDF, labelMessages } from "./lib/conversationExport";
import { buildHouseholdThreads, threadIdForMessage, inboxShows, mergeMessages, threadSummaries } from "./lib/leaseConversation";
import { notifyHouseholdMessage } from "./notifications";
import { unitGroups, occupiedUnitIds, broadcastAudience, broadcastInserts, selectionLabel, filterGroups, propertyCount } from "./lib/broadcastAudience";
import { C } from "./lib/landlordTheme";
import { useOpenRequest } from "./lib/useOpenRequest";
import { displayName, initialsOf } from "./lib/tenantDisplay";
import { managementContact } from "./lib/emergencyContact";
import { ticketDraft } from "./lib/ticketDraft";
import NewTicketDialog from "./NewTicketDialog";

// ─── Modus tokens ──────────────────────────────────────────────────────────

const AVATAR_COLORS = [C.gold, C.blue, C.green, C.amber, C.red];

// The urgent line comes from the site's settings (the number and hours tenants are shown everywhere else). With none set,
// no number is offered.
const URGENT = managementContact(import.meta.env.VITE_MANAGEMENT_URGENT_PHONE, import.meta.env.VITE_MANAGEMENT_URGENT_HOURS);
const QUICK_REPLIES = [
  "Thanks, I'll look into this shortly.",
  "I've opened a maintenance ticket for this.",
  "I'll follow up with you by end of day.",
  URGENT ? `For urgent matters, call ${URGENT.phone} (${URGENT.hours}).` : "Your payment has been received. Thank you!",
];
// The assistant's messages: warm stone, never a colour that competes with the tenant's words.
const AI_FILL = C.scheme === "light" ? "#F4F3EF" : C.raised;

function useWindowWidth() {
  const [w, setW] = useState(window.innerWidth);
  useEffect(() => {
    const h = () => setW(window.innerWidth);
    window.addEventListener("resize", h);
    return () => window.removeEventListener("resize", h);
  }, []);
  return w;
}

function FieldLabel({ children }) {
  return <label style={{ fontSize:12, fontWeight: 600, color: C.textSub, display: "block", marginBottom: 5 }}>{children}</label>;
}


function GhostBtn({ children, onClick, small }) {
  return (
    <button className="m-touch-min" onClick={onClick} style={{
      background: "transparent", border: `1px solid ${C.border}`,
      color: C.textSub, fontSize: small ? 11 : 13, fontWeight: 500,
      padding: small ? "5px 10px" : "8px 14px", borderRadius: 7,
      cursor: "pointer", fontFamily: "var(--m-font)", transition: "all 0.15s",
    }}
      onMouseOver={e => { e.currentTarget.style.color = C.text; e.currentTarget.style.borderColor = C.borderStrong; }}
      onMouseOut={e => { e.currentTarget.style.color = C.textSub; e.currentTarget.style.borderColor = C.border; }}
    >{children}</button>
  );
}

// ─── Broadcast Modal ───────────────────────────────────────────────────────
function Check({ checked, mixed, disabled }) {
  return (
    <span aria-hidden="true" style={{
      width: 18, height: 18, borderRadius: 4, flexShrink: 0, display: "inline-flex", alignItems: "center", justifyContent: "center",
      border: `1px solid ${checked || mixed ? C.gold : C.border}`, background: checked || mixed ? "rgba(201,169,110,0.18)" : "transparent",
      color: C.gold, fontSize: 12, fontWeight: 600, opacity: disabled ? 0.4 : 1,
    }}>{checked ? "✓" : mixed ? "–" : ""}</span>
  );
}

// The "Send to" dropdown: All units, or any set of occupied units. Each property is one collapsed row (its checkbox picks
// every unit in it); its units show only when it is opened. A search narrows properties, unit numbers and tenant names.
function UnitPicker({ groups, all, picked, onAll, onToggleUnit, onToggleProperty, isMobile }) {
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(() => new Set());
  const [query, setQuery] = useState("");
  const occupied = useMemo(() => occupiedUnitIds(groups), [groups]);
  const chosen = useMemo(() => (all ? new Set(occupied) : picked), [all, occupied, picked]);
  const shown = useMemo(() => filterGroups(groups, query), [groups, query]);
  const searching = query.trim() !== "";
  const toggleOpen = (id) => setExpanded(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const rowH = isMobile ? 48 : 40;
  const rowStyle = (disabled) => ({
    display: "flex", alignItems: "center", gap: 10, minHeight: rowH, padding: "6px 12px",
    background: "transparent", border: "none", textAlign: "left", cursor: disabled ? "not-allowed" : "pointer",
    fontFamily: "var(--m-font)", color: disabled ? C.textMuted : C.text, fontSize: 13,
  });
  return (
    <div>
      <button type="button" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen(o => !o)} data-testid="unit-picker"
        style={{ width: "100%", minHeight: rowH, padding: "10px 12px", fontSize: 13, border: `1px solid ${open ? C.goldDim : C.border}`, borderRadius: 7, background: C.raised, color: C.text, outline: "none", fontFamily: "var(--m-font)", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, cursor: "pointer", textAlign: "left" }}>
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{selectionLabel(groups, [...chosen], { all })}</span>
        <span style={{ color: C.textMuted, flexShrink: 0 }}>{open ? "▴" : "▾"}</span>
      </button>
      {open && (
        <div style={{ marginTop: 6, border: `1px solid ${C.border}`, borderRadius: 7, background: C.bg, overflow: "hidden" }}>
          <div style={{ padding: 8, borderBottom: `1px solid ${C.border}` }}>
            <input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="Search property, unit or tenant" aria-label="Search units"
              style={{ width: "100%", boxSizing: "border-box", minHeight: isMobile ? 44 : 34, padding: "6px 10px", fontSize: isMobile ? 16 : 13, border: `1px solid ${C.border}`, borderRadius: 6, background: C.raised, color: C.text, outline: "none", fontFamily: "var(--m-font)" }} />
          </div>
          <div role="listbox" aria-multiselectable="true" aria-label="Units" style={{ maxHeight: isMobile ? "45vh" : 320, overflowY: "auto" }}>
            {!searching && (
              <button type="button" role="option" aria-selected={all} onClick={onAll} style={{ ...rowStyle(false), width: "100%", borderBottom: `1px solid ${C.border}`, fontWeight: 600 }}>
                <Check checked={all} />
                <span style={{ flex: 1 }}>All units</span>
                <span style={{ fontSize: 11, color: C.textMuted, fontWeight: 400 }}>{occupied.length} occupied</span>
              </button>
            )}
            {groups.length === 0 && <div style={{ padding: 12, fontSize: 12, color: C.textMuted }}>No units yet.</div>}
            {searching && shown.length === 0 && <div style={{ padding: 12, fontSize: 12, color: C.textMuted }}>Nothing matches “{query.trim()}”.</div>}
            {shown.map(g => {
              const full = groups.find(x => x.propertyId === g.propertyId) || g;   // the checkbox always means the whole property
              const { chosen: n, total } = propertyCount(full, chosen);
              const isOpen = searching || expanded.has(g.propertyId);
              return (
                <div key={g.propertyId} style={{ borderBottom: `1px solid ${C.border}` }}>
                  <div style={{ display: "flex", alignItems: "stretch", background: C.surface }}>
                    <button type="button" onClick={() => total && onToggleProperty(full)} disabled={!total}
                      aria-label={`${n === total && total ? "Clear" : "Choose"} every unit in ${g.propertyName}`}
                      style={{ ...rowStyle(!total), paddingRight: 4 }}>
                      <Check checked={total > 0 && n === total} mixed={n > 0 && n < total} disabled={!total} />
                    </button>
                    <button type="button" onClick={() => toggleOpen(g.propertyId)} aria-expanded={isOpen}
                      style={{ ...rowStyle(false), flex: 1, minWidth: 0, paddingLeft: 4, justifyContent: "space-between", fontWeight: 600 }}>
                      <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{g.propertyName}</span>
                      <span style={{ display: "flex", alignItems: "center", gap: 10, flexShrink: 0, fontWeight: 400, fontSize: 12, color: n ? C.gold : C.textMuted }}>
                        {total ? `${n} of ${total}` : "All vacant"}
                        <span aria-hidden="true" style={{ color: C.textMuted, display: "inline-block", transform: isOpen ? "rotate(90deg)" : "none", transition: "transform 0.12s" }}>▸</span>
                      </span>
                    </button>
                  </div>
                  {isOpen && g.units.map(u => (
                    <button key={u.id} type="button" role="option" aria-selected={!u.vacant && chosen.has(u.id)} aria-disabled={u.vacant} disabled={u.vacant}
                      onClick={() => !u.vacant && onToggleUnit(u.id)} style={{ ...rowStyle(u.vacant), width: "100%", paddingLeft: 40 }}>
                      <Check checked={!u.vacant && chosen.has(u.id)} disabled={u.vacant} />
                      <span style={{ fontWeight: 600, minWidth: 56, flexShrink: 0 }}>Unit {u.unitNumber}</span>
                      <span style={{ flex: 1, minWidth: 0, fontSize: 12, color: C.textSub, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: isMobile ? "normal" : "nowrap" }}>
                        {u.vacant ? <span style={{ color: C.textMuted, fontStyle: "italic" }}>Vacant</span> : u.tenantNames.join(", ")}
                      </span>
                    </button>
                  ))}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function BroadcastModal({ tenants, threads, properties, units, landlordId, onClose, onSent, isMobile }) {
  const groups = useMemo(() => unitGroups(units, properties, tenants), [units, properties, tenants]);
  const occupied = useMemo(() => occupiedUnitIds(groups), [groups]);
  const [all, setAll]               = useState(true);
  const [picked, setPicked]         = useState(() => new Set());
  const [body, setBody]             = useState("");
  const [sending, setSending]       = useState(false);
  const [error, setError]           = useState("");

  const chosenIds = useMemo(() => (all ? occupied : [...picked]), [all, occupied, picked]);
  // One message per conversation: a household on one lease gets ONE copy (the database shares it with every
  // member, who are each emailed once and texted only if they agreed to texts), not one per tenant.
  const { conversations, people } = useMemo(() => broadcastAudience(threads, chosenIds), [threads, chosenIds]);
  const reached = people.filter(p => p.reached).length;
  const skipped = people.length - reached;

  // Picking by hand starts from what is shown: leaving "All units" keeps every other unit ticked.
  const manualFrom = () => (all ? new Set(occupied) : new Set(picked));
  const settle = (next) => {
    if (occupied.length && next.size === occupied.length) { setAll(true); setPicked(new Set()); }
    else { setAll(false); setPicked(next); }
  };
  const toggleUnit = (id) => { const next = manualFrom(); if (next.has(id)) next.delete(id); else next.add(id); settle(next); setError(""); };
  const toggleProperty = (g) => {
    const live = g.units.filter(u => !u.vacant).map(u => u.id);
    const next = manualFrom();
    const allOn = live.every(id => next.has(id));
    for (const id of live) { if (allOn) next.delete(id); else next.add(id); }
    settle(next); setError("");
  };
  const toggleAll = () => { if (all) { setAll(false); setPicked(new Set()); } else { setAll(true); setPicked(new Set()); } setError(""); };

  async function send() {
    if (!body.trim()) { setError("Message cannot be empty."); return; }
    if (chosenIds.length === 0) { setError("Choose at least one unit."); return; }
    const inserts = broadcastInserts(conversations, { landlordId, body: body.trim() });
    if (inserts.length === 0) { setError("None of the tenants in these units have accepted their invite yet."); return; }
    setSending(true);
    const { data, error } = await supabase.from("messages").insert(inserts).select("id");
    setSending(false);
    if (error) { setError(error.message); return; }
    for (const m of data || []) notifyHouseholdMessage({ messageId: m.id });   // emails; never throws
    onSent(reached);
  }

  const unitCount = new Set(people.map(p => p.unitId)).size;

  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.7)", zIndex: 200, display: "flex", alignItems: "center", justifyContent: "center" }} onClick={onClose}>
      <div role="dialog" aria-label="Broadcast message" style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, width: "min(480px, calc(100vw - 24px))", maxHeight: "90vh", overflowY: "auto" }} onClick={e => e.stopPropagation()}>
        <div style={{ padding: "20px 24px 16px", borderBottom: `1px solid ${C.border}`, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div style={{ fontSize: 15, fontWeight: 600, color: C.text }}>Broadcast message</div>
          <button onClick={onClose} aria-label="Close" style={{ background: "none", border: "none", fontSize: 16, cursor: "pointer", color: C.textSub }}>✕</button>
        </div>
        <div style={{ padding: isMobile ? "16px" : "20px 24px" }}>
          {error && <div role="alert" style={{ background: "rgba(224,85,85,0.1)", color: C.red, fontSize: 12, padding: "10px 12px", borderRadius: 7, marginBottom: 16, border: `1px solid rgba(224,85,85,0.2)` }}>{error}</div>}
          <div style={{ marginBottom: 14 }}>
            <FieldLabel>Send to</FieldLabel>
            <UnitPicker groups={groups} all={all} picked={picked} onAll={toggleAll} onToggleUnit={toggleUnit} onToggleProperty={toggleProperty} isMobile={isMobile} />
          </div>
          <div style={{ marginBottom: 14 }}>
            <FieldLabel>Message</FieldLabel>
            <textarea value={body} onChange={e => setBody(e.target.value)} placeholder="Type your message to the tenants of the chosen units…"
              style={{ width: "100%", minHeight: 100, padding: "10px 12px", fontSize: 13, border: `1px solid ${C.border}`, borderRadius: 7, background: C.raised, color: C.text, outline: "none", boxSizing: "border-box", fontFamily: "var(--m-font)", resize: "vertical" }} />
          </div>
          <div style={{ fontSize: 12, color: C.textSub }}>
            {chosenIds.length === 0 ? "No units chosen." : <>
              Goes to {reached} tenant{reached !== 1 ? "s" : ""} in {unitCount} unit{unitCount !== 1 ? "s" : ""} ({conversations.length} conversation{conversations.length !== 1 ? "s" : ""}; a shared lease gets one). Each is emailed; only tenants who agreed to texts get a text.
              {skipped > 0 && ` ${skipped} tenant${skipped !== 1 ? "s" : ""} who ${skipped !== 1 ? "haven't" : "hasn't"} accepted an invite will be skipped.`}
            </>}
          </div>
        </div>
        <div style={{ padding: "14px 24px", borderTop: `1px solid ${C.border}`, display: "flex", gap: 10, justifyContent: "flex-end" }}>
          <GhostBtn onClick={onClose}>Cancel</GhostBtn>
          <PrimaryBtn onClick={send} disabled={sending || chosenIds.length === 0}>{sending ? "Sending…" : "Send broadcast"}</PrimaryBtn>
        </div>
      </div>
    </div>
  );
}

// Everything the inbox shows, in one round of requests. Opening the screen while the background load is still running
// shares that load. messages: the newest ones (the API caps a read); opening a conversation loads its full history.
let inbox = null;   // { epoch, promise }
async function readInbox() {
  const { user } = await sessionUser();
  if (!user) throw new Error("Not signed in");
  const [t, p, leases, m, u, paused] = await Promise.all([
    supabase.from("tenants").select("*, units(unit_number, property_id, properties(id, name))"),
    supabase.from("properties").select("*"),
    supabase.from("lease_tenants").select("tenant_id, lease_id, leases(start_date, created_at)"),
    supabase.from("messages").select("*").order("created_at", { ascending: false }),
    supabase.from("units").select("id, unit_number, property_id"),   // the broadcast unit picker (vacant units too)
    supabase.from("ai_pauses").select("tenant_id"),   // STAGED_20261224000000; until it is applied, no Pause AI or Create ticket
  ]);
  const failed = t.error || p.error || leases.error || m.error || u.error;
  if (failed) throw failed;
  const tenants = (t.data || []).map((x, i) => ({
    ...x,
    name:          displayName(x.name) || "Tenant",
    unit_number:   x.units?.unit_number || "—",
    property_id:   x.units?.properties?.id,
    property_name: x.units?.properties?.name || "—",
    accentColor:   AVATAR_COLORS[i % AVATAR_COLORS.length],
    initials:      initialsOf(x.name),
  }));
  return { landlordId: user.id, tenants, leaseRows: leases.data || [], properties: p.data || [], units: u.data || [], messages: mergeMessages([], m.data), pausedIds: paused.error ? null : (paused.data || []).map(x => x.tenant_id) };
}
function loadInbox() {
  const epoch = pageEpoch();
  if (inbox?.epoch !== epoch) {
    const mine = { epoch, promise: readInbox().finally(() => { if (inbox === mine) inbox = null; }) };
    inbox = mine;
  }
  return inbox.promise;
}
registerPreload("landlord", async () => {
  if (peekPageState("l.messages:loaded")) return;
  const born = pageEpoch();
  const d = await loadInbox();
  const activeId = buildHouseholdThreads(d.tenants, d.leaseRows).find((th) => !th.archived)?.id ?? null;
  seedPage("l.messages", Object.fromEntries(Object.entries({ ...d, activeId }).map(([k, v]) => [`l.messages.${k}`, v])), born);
}, { first: true });

// ─── Main ──────────────────────────────────────────────────────────────────
export default function LandlordMessages() {
  const navigate  = useNavigate();
  const location  = useLocation();
  const width     = useWindowWidth();
  const isMobile  = width < 768;

  const [landlordId, setLandlordId]     = usePageState("l.messages.landlordId", null);
  const landlordIdRef                   = useRef(landlordId);
  const [tenants, setTenants]           = usePageState("l.messages.tenants", []);
  // Household mode (STAGED_20261208 applied): one conversation per lease. Otherwise one per tenant, as before.
  const [leaseRows, setLeaseRows]       = usePageState("l.messages.leaseRows", []);
  const threads = useMemo(() => buildHouseholdThreads(tenants, leaseRows), [tenants, leaseRows]);
  const [properties, setProperties]     = usePageState("l.messages.properties", []);
  const [units, setUnits]               = usePageState("l.messages.units", []);
  const [messages, setMessages]         = usePageState("l.messages.messages", []);
  const [activeId, setActiveId]         = usePageState("l.messages.activeId", null);
  const [pausedIds, setPausedIds]       = usePageState("l.messages.pausedIds", null);   // tenants whose conversation the AI stays out of; null = not available
  const [pausing, setPausing]           = useState(false);
  const [newTicket, setNewTicket]       = useState(null);   // { draft, tenantId }: the Create ticket form
  const [notice, setNotice]             = useState(null);   // { text, ticketId? }
  const [input, setInput]               = useState("");
  const [search, setSearch]             = useState("");
  const [filter, setFilter]             = useState("all");
  // The conversation list follows the global property scope in the header (no second, conflicting filter).
  const { selectedPropertyId } = usePropertyScope();
  const propFilter = selectedPropertyId === ALL ? "all" : selectedPropertyId;
  const [showBroadcast, setShowBroadcast] = useState(false);
  useOpenRequest("broadcast", () => setShowBroadcast(true));
  const [broadcastSent, setBroadcastSent] = useState(null);
  const [loading, setLoading]           = usePageLoading("l.messages");
  const [sending, setSending]           = useState(false);
  const [loadFailed, setLoadFailed]     = useState(false);
  const { last: lastMessages, unread: unreadCounts } = useMemo(() => threadSummaries(messages, threads, landlordId), [messages, threads, landlordId]);
  // Phones show one pane at a time: the conversation list, or the open conversation with a back button.
  const [mobileThreadOpen, setMobileThreadOpen] = useState(false);
  const openThread = (id) => { setActiveId(id); setMobileThreadOpen(true); };
  const showList = !isMobile || !mobileThreadOpen;
  const showChat = !isMobile || mobileThreadOpen;

  const [exporting, setExporting]             = useState(false);
  const [holdToggles, setHoldToggles]         = useState({});
  // true only after a successful probe confirms the messages.legal_hold column exists in production.
  const [integrityColumnsReady, setIntegrityColumnsReady] = useState(false);

  async function handleExportPDF() {
    if (!activeTenant || exporting) return;
    setExporting(true);
    try {
      const labeled = labelMessages(activeMessages, {
        tenantName: activeTenant.name,
        landlordName: "Management",
      }).map(m => ({
        ...m,
        _isFromTenant: m.sender_id !== landlordId && !m.agent_name && m.sender_id !== null,
      }));
      const hasHold = activeMessages.some(m => m.legal_hold);
      await exportConversationPDF(activeTenant, labeled, {
        legalHold: hasHold,
        exportedBy: "Modus Property Management",
      });
    } catch {
      alert("The PDF couldn’t be made. Check your connection and try again.");
    } finally {
      setExporting(false);
    }
  }

  async function handleToggleLegalHold(msgId, currentHold) {
    const next = !currentHold;
    setHoldToggles(prev => ({ ...prev, [msgId]: "pending" }));
    const { data: { session } } = await supabase.auth.getSession();
    const resp = await fetch("/api/message-hold", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
      },
      body: JSON.stringify({ message_id: msgId, hold: next }),
    });
    if (!resp.ok) {
      setHoldToggles(prev => { const n = { ...prev }; delete n[msgId]; return n; });
      return;
    }
    setMessages(prev => prev.map(m => m.id === msgId ? { ...m, legal_hold: next } : m));
    setHoldToggles(prev => { const n = { ...prev }; delete n[msgId]; return n; });
  }

  // Probe for integrity columns once at mount — hides legal-hold UI until migration 0003 is applied.
  useEffect(() => {
    supabase.from("messages").select("legal_hold").limit(1).then(({ error }) => {
      if (!error) setIntegrityColumnsReady(true);
    });
  }, []);

  useEffect(() => { fetchAll(); }, []);

  useEffect(() => {
    if (location.state?.tenantId && threads.length > 0) {
      const th = threads.find(t => t.memberIds.includes(location.state.tenantId));
      if (th) {
        setActiveId(th.id); setMobileThreadOpen(true);
        if (location.state.draft) setInput(location.state.draft);   // filled in, never sent, from here
      }
      // Used once: otherwise every refresh would jump back to this conversation and refill the draft.
      navigate(location.pathname, { replace: true, state: null });
    } else if (!activeId) { const first = threads.find(t => !t.archived); if (first) setActiveId(first.id); }
  }, [location.state, threads]); // eslint-disable-line react-hooks/exhaustive-deps


  async function fetchAll() {
    setLoading(true);
    const born = pageEpoch();
    try {
      const d = await loadInbox();
      if (born !== pageEpoch()) return;
      landlordIdRef.current = d.landlordId;
      setLandlordId(d.landlordId);
      setTenants(d.tenants);
      setLeaseRows(d.leaseRows);
      setProperties(d.properties);
      setUnits(d.units);
      setMessages(prev => mergeMessages(prev, d.messages));
      setPausedIds(d.pausedIds);
      setLoadFailed(false);
      setLoading(false);
    } catch { setLoadFailed(true); }   // what is already on screen stays
  }

  useEffect(() => {
    if (activeId && landlordId) fetchMessages();
  }, [activeId, landlordId]); // eslint-disable-line react-hooks/exhaustive-deps

  // New messages in any conversation, so the list and unread counts stay current too.
  useEffect(() => {
    if (!landlordId) return;
    const channel = supabase.channel("landlord-inbox")
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages" }, payload => {
        const msg = payload.new;
        setMessages(prev => {
          // Ignore if already in list (real record replacing optimistic)
          const alreadyExists = prev.some(m => m.id === msg.id);
          if (alreadyExists) return prev;
          // Replace optimistic temp message if body + sender match
          const hasOptimistic = prev.some(m => m.id?.toString().startsWith("temp-") && m.body === msg.body && m.sender_id === msg.sender_id);
          if (hasOptimistic) return prev.map(m => m.id?.toString().startsWith("temp-") && m.body === msg.body ? msg : m);
          return mergeMessages(prev, [msg]);
        });
      })
      .on("postgres_changes", { event:"UPDATE", schema:"public", table:"messages" }, ({new: updated}) => {
        if (!updated.sms_delivery_status) return;
        setMessages(prev => prev.map(m => m.id === updated.id
          ? {...m, sms_delivery_status:updated.sms_delivery_status} : m));
      }).subscribe();
    return () => supabase.removeChannel(channel);
  }, [landlordId, setMessages]);

  const threadsRef = useRef(threads);
  useEffect(() => { threadsRef.current = threads; }, [threads]);
  // A household thread: the lease conversation plus each member's earlier private messages (shown labelled).
  const threadQuery = (th) => th.leaseId
    ? `tenant_id.in.(${th.memberIds.join(",")}),lease_id.eq.${th.leaseId}`
    : `tenant_id.eq.${th.id}`;

  async function fetchMessages() {
    const th = threadsRef.current.find(t => t.id === activeId);
    if (!th || !landlordId) return;
    const mine = (m) => threadIdForMessage(m, threadsRef.current) === th.id;
    const born = pageEpoch();
    const { data, error } = await supabase.from("messages").select("*").or(threadQuery(th)).order("created_at", { ascending: true });
    if (error || born !== pageEpoch()) return;   // keep what is on screen
    const fresh = data.map(m => m.recipient_id === landlordId ? { ...m, read: true } : m);
    const sinceAsked = new Set(data.map(m => m.id));
    const newest = data.at(-1)?.created_at || "";
    // The server's copy replaces this conversation; keep messages still being sent or that arrived meanwhile.
    setMessages(prev => mergeMessages(prev.filter(m => !mine(m) || sinceAsked.has(m.id) || String(m.id).startsWith("temp-") || m.created_at > newest), fresh));
    await supabase.from("messages").update({ read: true }).or(threadQuery(th)).eq("recipient_id", landlordId).eq("read", false);
  }

  async function sendMessage(text) {
    if (!text.trim() || !landlordIdRef.current || sending) return;
    const at = threads.find(t => t.id === activeId);
    if (!at?.user_id) { alert("This tenant hasn't accepted their invite yet."); return; }
    setSending(true);
    const lId = landlordIdRef.current;
    // One message to the household: filed under a member who has signed in; the database stamps the lease,
    // so every member of it sees the message.
    const fileUnder = at.primaryTenantId;
    const optimistic = { id: `temp-${Date.now()}`, sender_id: lId, recipient_id: at.user_id, tenant_id: fileUnder, lease_id: at.leaseId, body: text.trim(), created_at: new Date().toISOString(), read: false };
    setMessages(prev => [...prev, optimistic]);
    setInput("");
    markOwnSend();

    const { data, error } = await supabase.from("messages").insert({ sender_id: lId, recipient_id: at.user_id, tenant_id: fileUnder, body: text.trim() }).select().single();
    setSending(false);
    if (error) {
      setMessages(prev => prev.filter(m => m.id !== optimistic.id));
    } else if (data) {
      setMessages(prev => mergeMessages(prev.filter(m => m.id !== optimistic.id), [data]));
      notifyHouseholdMessage({ messageId: data.id });   // email every member of the household; never throws
    }
  }

  const activeTenant = threads.find(t => t.id === activeId);
  const toolsReady = pausedIds !== null;
  const isPaused = (t) => !!pausedIds && t.memberIds.every(id => pausedIds.includes(id));
  const aiPaused = !!activeTenant && isPaused(activeTenant);
  // The property is named only when the list mixes several.
  const showProperty = propFilter === "all" && properties.length > 1;

  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => setNotice(null), 7000);
    return () => clearTimeout(id);
  }, [notice]);

  // Shown as changed only once the database has it: the assistant reads the same rows before every reply.
  async function togglePause() {
    if (!activeTenant || pausing) return;
    const ids = activeTenant.memberIds, pause = !aiPaused;
    setPausing(true);
    const { error } = pause
      ? await supabase.from("ai_pauses").upsert(ids.map(tenant_id => ({ tenant_id })), { onConflict: "tenant_id", ignoreDuplicates: true })
      : await supabase.from("ai_pauses").delete().in("tenant_id", ids);
    setPausing(false);
    if (error) { setNotice({ text: `The AI is still ${pause ? "on" : "paused"}. That change didn’t save, so please try again.` }); return; }
    setPausedIds(prev => [...(prev || []).filter(id => !ids.includes(id)), ...(pause ? ids : [])]);
  }
  const startTicket = (msg, author) => setNewTicket({ draft: ticketDraft(msg?.body), tenantId: author?.id || activeTenant.primaryTenantId });
  const totalUnread  = Object.values(unreadCounts).reduce((s, n) => s + n, 0);
  const activeMessages = activeTenant ? messages.filter(m => threadIdForMessage(m, threads) === activeId) : [];
  const tenantByUser = new Map(tenants.filter(t => t.user_id).map(t => [t.user_id, t]));
  const tenantById = new Map(tenants.map(t => [t.id, t]));
  const household = (activeTenant?.members?.length || 0) > 1;
  // Only this conversation's history scrolls; polls and other threads' messages never move it.
  const { containerRef: historyRef, onScroll: onHistoryScroll, hasNew: hasNewMessage, markOwnSend, jumpToLatest } = useMessageScroll(activeId, activeMessages.length);

  // Last message in active thread — used for status indicators
  const lastActiveMsg = activeMessages[activeMessages.length - 1];
  const lastMsgFromTenant = lastActiveMsg && lastActiveMsg.sender_id !== null && lastActiveMsg.sender_id !== landlordId && lastActiveMsg.sender_id !== null && !lastActiveMsg.agent_name;
  const lastMsgFromAI = lastActiveMsg && (lastActiveMsg.sender_id === null || !!lastActiveMsg.agent_name);

  const filteredThreads = threads.filter(t => {
    const matchSearch = (t.members || [t]).some(m => m.name.toLowerCase().includes(search.toLowerCase())) ||
                        t.unit_number.toLowerCase().includes(search.toLowerCase()) ||
                        t.property_name.toLowerCase().includes(search.toLowerCase());
    const matchFilter = filter === "all" || (filter === "unread" && unreadCounts[t.id] > 0);
    const matchProp   = propFilter === "all" || t.property_id === propFilter;
    return matchSearch && matchFilter && matchProp && inboxShows(t, { activeId, unread: unreadCounts[t.id], search });
  });

  function groupMessages(msgs) {
    const groups = []; let lastDate = null;
    msgs.forEach(msg => {
      const date = new Date(msg.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric" });
      if (date !== lastDate) { groups.push({ type: "date", label: date }); lastDate = date; }
      groups.push({ type: "message", ...msg });
    });
    return groups;
  }


  return (
    <LandlordLayout unreadMessages={totalUnread} openMaintenance={0}>
      <style>{`
        
        .m-thread:hover { background: ${C.raised} !important; }
        .m-quick:hover { border-color: ${C.borderStrong} !important; color: ${C.text} !important; background: ${C.raised} !important; }
        .m-quick { min-height: 32px; white-space: nowrap; flex-shrink: 0; }
        .m-quickbar { scrollbar-width: none; } .m-quickbar::-webkit-scrollbar { display: none; }
        .msg-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 34px; padding: 0 12px; border: 1px solid ${C.borderStrong}; border-radius: 9px; background: ${C.surface}; color: ${C.text}; font-family: var(--m-font); font-size: 12.5px; font-weight: 500; white-space: nowrap; flex-shrink: 0; cursor: pointer; transition: background .15s, border-color .15s; }
        .msg-btn:hover:not(:disabled) { background: ${C.raised}; } .msg-btn:disabled { opacity: .55; cursor: default; }
        .msg-actions { display: flex; align-items: center; gap: 8px; flex-shrink: 0; max-width: 100%; }
        .msg-switch { position: relative; width: 28px; height: 16px; border-radius: 8px; background: ${C.borderStrong}; transition: background .15s; flex-shrink: 0; }
        .msg-switch::after { content: ""; position: absolute; top: 2px; left: 2px; width: 12px; height: 12px; border-radius: 50%; background: #FFFFFF; transition: transform .15s; }
        [aria-checked="true"] > .msg-switch { background: ${C.greenFill}; } [aria-checked="true"] > .msg-switch::after { transform: translateX(12px); }
        .msg-ticket { display: inline-flex; align-items: center; gap: 5px; align-self: center; min-height: 28px; padding: 0 9px; border: none; border-radius: 8px; background: transparent; color: ${C.textMuted}; font-family: var(--m-font); font-size: 12px; font-weight: 500; white-space: nowrap; flex-shrink: 0; cursor: pointer; transition: opacity .15s, background .15s; }
        .msg-ticket:hover { background: ${C.raised}; color: ${C.text}; }
        @media (hover: hover) { .msg-ticket { opacity: 0; } .msg-row:hover .msg-ticket, .msg-ticket:focus-visible { opacity: 1; } }
        :is(.msg-btn, .msg-ticket, .m-quick):focus-visible { outline: 2px solid ${C.focus}; outline-offset: 2px; }
        .msg-notice { position: fixed; bottom: 128px; right: 24px; z-index: 300; display: flex; align-items: center; gap: 14px; max-width: calc(100vw - 48px); box-sizing: border-box; padding: 12px 18px; border-radius: 10px; background: ${C.primary}; color: ${C.onPrimary}; box-shadow: ${C.overlay}; font-size: 13.5px; }
        .msg-notice button { border: none; background: none; padding: 4px 0; color: inherit; font: inherit; font-weight: 600; text-decoration: underline; text-underline-offset: 3px; cursor: pointer; white-space: nowrap; }
        /* Big monitors: the same steps as the other landlord pages. */
        @media (min-width: 2000px) { .m-chat-split, .msg-notice { zoom: 1.2; } } @media (min-width: 2400px) { .m-chat-split, .msg-notice { zoom: 1.4; } } @media (min-width: 2800px) { .m-chat-split, .msg-notice { zoom: 1.6; } }
        @media (max-width: 1024px) { .m-quick { min-height: 44px; font-size: 13px !important; padding: 0 14px !important; } .m-touch { width: 44px !important; height: 44px !important; } .msg-btn, .msg-ticket { min-height: 44px; } }
        @media (max-width: 767px) {
          .msg-head { flex-wrap: wrap; } .msg-actions { width: 100%; overflow-x: auto; scrollbar-width: none; } .msg-actions::-webkit-scrollbar { display: none; }
          .msg-ticket span { display: none; } .msg-ticket { width: 44px; padding: 0; justify-content: center; }
          .msg-notice { left: 12px; right: 12px; bottom: calc(var(--m-bar-space, 0px) + 140px); max-width: none; justify-content: space-between; }
        }
      `}</style>

      {/* Two-pane layout inside LandlordLayout's content area */}
      <div className="m-chat m-chat-split">

        {/* ── Thread list ── */}
        <div style={{ width: isMobile ? "100%" : 280, flexShrink: 0, background: C.surface, borderRight: isMobile ? "none" : `1px solid ${C.border}`, display: showList ? "flex" : "none", flexDirection: "column", overflow: "hidden" }}>

          {/* Header */}
          <div style={{ padding: "16px 16px 12px", borderBottom: `1px solid ${C.border}` }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
              <div style={{ fontSize: 14, fontWeight: 600, color: C.text }}>
                Messages {totalUnread > 0 && <span style={{ fontSize: 11, color: C.red }}>({totalUnread})</span>}
              </div>
              <button type="button" className="msg-btn" onClick={() => setShowBroadcast(true)}>Broadcast</button>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, background: C.raised, border: `1px solid ${C.border}`, borderRadius: 7, padding: "7px 11px" }}>
              <Search size={14} color={C.textMuted} aria-hidden="true"/>
              <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search tenants…" aria-label="Search tenants"
                style={{ flex: 1, border: "none", outline: "none", fontSize: 12, fontFamily: "var(--m-font)", background: "transparent", color: C.text }} />
            </div>
          </div>

          {/* Filters */}
          <div style={{ padding: "10px 14px", borderBottom: `1px solid ${C.border}`, display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", gap: 6 }}>
              {["all", "unread"].map(f => (
                <button key={f} type="button" className="m-touch-min" aria-pressed={filter === f} onClick={() => setFilter(f)} style={{
                  minHeight: isMobile ? 44 : 40, padding: "0 14px", borderRadius: 8, fontSize: 13, fontWeight: 500,
                  background: filter === f ? "rgba(201,169,110,0.12)" : "transparent",
                  color: filter === f ? C.text : C.textSub,
                  border: `1px solid ${filter === f ? C.goldDim : C.border}`,
                  cursor: "pointer", fontFamily: "var(--m-font)", transition: "all 0.12s",
                }}>
                  {f === "all" ? "All" : `Unread (${Object.values(unreadCounts).filter(n => n > 0).length})`}
                </button>
              ))}
            </div>
          </div>

          {/* Thread items */}
          <div style={{ flex: 1, overflowY: "auto" }}>
            {loading && !loadFailed && <div className="m-late" style={{ padding: 20, textAlign: "center", color: C.textSub, fontSize: 13 }}>Loading…</div>}
            {loadFailed && <div role="alert" style={{ padding: 20, textAlign: "center", color: C.textSub, fontSize: 13 }}>Couldn’t refresh messages. <GhostBtn small onClick={fetchAll}>Try again</GhostBtn></div>}
            {!loading && filteredThreads.length === 0 && <div style={{ padding: 20, textAlign: "center", color: C.textSub, fontSize: 13 }}>No tenants yet.</div>}
            {!loading && filteredThreads.map(t => {
              const last   = lastMessages[t.id];
              const unread = unreadCounts[t.id] || 0;
              const active = activeId === t.id;
              return (
                <div key={t.id} className="m-thread"
                  style={{ padding: "12px 14px", borderBottom: `1px solid ${C.border}`, cursor: "pointer", background: active ? C.raised : "transparent", transition: "background 0.12s", position: "relative" }}
                  onClick={() => openThread(t.id)}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 5 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
                      <div style={{ position: "relative" }}>
                        <div style={{ width: 34, height: 34, borderRadius: "50%", background: `${t.accentColor}22`, border: `1px solid ${t.accentColor}44`, color: t.accentColor, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11, fontWeight:600, flexShrink: 0 }}>{t.initials}</div>
                        {unread > 0 && <div style={{ position: "absolute", top: -2, right: -2, width: 16, height: 16, borderRadius: "50%", background: C.red, color: "#fff", fontSize: 11, fontWeight:600, display: "flex", alignItems: "center", justifyContent: "center", border: `2px solid ${C.surface}` }}>{unread}</div>}
                      </div>
                      <div>
                        <div style={{ fontSize: 13, fontWeight: unread > 0 ? 700 : 500, color: C.text }}>{t.name}</div>
                        <div style={{ fontSize: 11, color: C.textMuted }}>{showProperty && `${t.property_name} · `}Unit {t.unit_number}{t.archived ? " · Past tenant" : ""}{isPaused(t) ? " · AI paused" : ""}</div>
                      </div>
                    </div>
                    <div style={{ fontSize: 11, color: C.textMuted, flexShrink: 0 }}>
                      {last ? new Date(last.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : ""}
                    </div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, paddingLeft: 43 }}>
                    <div style={{ fontSize: 12, color: !last ? C.textMuted : unread > 0 ? C.text : C.textSub, opacity: last ? 1 : 0.65, fontWeight: unread > 0 ? 500 : 400, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", flex: 1 }}>
                      {last ? (last.sender_id === null || last.agent_name ? `Modus AI: ${last.body}` : last.body) : t.user_id ? "No messages yet" : "Invite pending"}
                    </div>
                    {last && last.recipient_id === landlordId && !last.read && last.sender_id !== null && last.sender_id !== landlordId && (
                      <span style={{ fontSize: 11, fontWeight:600, color: C.amber, background: "rgba(240,164,48,0.15)", border: `1px solid rgba(240,164,48,0.3)`, borderRadius: 3, padding: "1px 4px", flexShrink: 0, whiteSpace: "nowrap" }}>REPLY</span>
                    )}
                  </div>
                  {active && <div style={{ position: "absolute", right: 0, top: 0, bottom: 0, width: 2, background: C.gold, borderRadius: 1 }} />}
                </div>
              );
            })}
          </div>
        </div>

        {/* ── Chat area ── */}
        {!showChat ? null : activeTenant ? (
          <div className="m-chat" style={{ flex: 1, background: C.bg }}>

            {/* Chat header */}
            <div className="msg-head" style={{ background: C.surface, borderBottom: `1px solid ${C.border}`, padding: isMobile ? "10px 12px" : "14px 20px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexShrink: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: isMobile ? 8 : 12, minWidth: 0 }}>
                {isMobile && (
                  <button type="button" className="m-touch" onClick={() => setMobileThreadOpen(false)} aria-label="Back to conversations"
                    style={{ background: "transparent", border: `1px solid ${C.border}`, borderRadius: 8, color: C.textSub, width: 36, height: 36, fontSize: 16, cursor: "pointer", flexShrink: 0 }}>←</button>
                )}
                <div style={{ width: 36, height: 36, borderRadius: "50%", background: `${activeTenant.accentColor}22`, border: `1px solid ${activeTenant.accentColor}44`, color: activeTenant.accentColor, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight:600 }}>{activeTenant.initials}</div>
                <div>
                  <div style={{ fontSize: 14, fontWeight: 600, color: C.text }}>{activeTenant.name} <span style={{ fontSize: 12, fontWeight: 400, color: C.textSub }}>· Unit {activeTenant.unit_number}</span></div>
                  <div style={{ fontSize: 12, color: C.textMuted, display: "flex", flexWrap: "wrap", alignItems: "center", gap: "2px 6px" }}>
                    {activeTenant.property_name}{household && ` · Household of ${activeTenant.members.length}`}{!activeTenant.user_id && " · ⏳ Invite pending"}{activeTenant.user_id && activeTenant.pendingInvites > 0 && ` · ${activeTenant.pendingInvites} invite pending`}
                    {lastMsgFromTenant && <span style={{ fontSize: 11, fontWeight: 600, color: C.amber, background: "rgba(240,164,48,0.12)", border: `1px solid rgba(240,164,48,0.25)`, borderRadius: 4, padding: "1px 6px" }}>Awaiting reply</span>}
                    {lastMsgFromAI && <span style={{ fontSize: 11, fontWeight: 600, color: C.textSub, background: C.raised, border: `1px solid ${C.border}`, borderRadius: 4, padding: "1px 6px" }}>AI replied</span>}
                  </div>
                </div>
              </div>
              <div className="msg-actions">
                {toolsReady && !activeTenant.archived && <>
                  <button type="button" role="switch" aria-checked={!aiPaused} aria-label="AI replies in this conversation" className="msg-btn" onClick={togglePause} disabled={pausing}
                    title={aiPaused ? "Let the AI answer this tenant again" : "Pause AI: only you reply in this conversation"}>
                    <span className="msg-switch" aria-hidden="true"/>{aiPaused ? "AI paused" : "AI on"}
                  </button>
                  <button type="button" className="msg-btn" onClick={() => startTicket()}><Wrench size={14} aria-hidden="true"/>Create ticket</button>
                </>}
                <button type="button" className="msg-btn" onClick={handleExportPDF} disabled={exporting}>{exporting ? "Exporting…" : "Export PDF"}</button>
                <button type="button" className="msg-btn" onClick={() => navigate(`/landlord/tenants/${activeTenant.primaryTenantId}`)}>View profile</button>
              </div>
            </div>

            {/* Messages */}
            <div className="m-chat-body">
            <div ref={historyRef} onScroll={onHistoryScroll} className="m-chat-history" role="log" aria-label={`Conversation with ${activeTenant.name}`} tabIndex={0} style={{ padding: isMobile ? "16px 12px" : "20px", gap: 4 }}>
              {!activeTenant.user_id && (
                <div style={{ textAlign: "center", padding: "16px 20px", background: "rgba(240,164,48,0.08)", border: `1px solid rgba(240,164,48,0.2)`, borderRadius: 10, margin: "8px 0", fontSize: 13, color: C.amber }}>
                  ⏳ This tenant hasn't accepted their invite yet.
                </div>
              )}
              {activeMessages.length === 0 && activeTenant.user_id && (
                <div style={{ textAlign: "center", color: C.textMuted, fontSize: 13, marginTop: 40 }}>No messages yet — start the conversation.</div>
              )}
              {groupMessages(activeMessages).map((item, i) => {
                if (item.type === "date") return (
                  <div key={`d-${i}`} style={{ textAlign: "center", fontSize: 11, color: C.textMuted, margin: "10px 0 6px", fontWeight: 500 }}>{item.label}</div>
                );
                // fromMe = sent by landlord manually; isAI = sent by AI agent (sender_id is landlord but agent_name set, OR sender_id null)
                const isAI    = !!item.agent_name || item.sender_id === null;
                const fromMe  = !isAI && item.sender_id === (landlordIdRef.current || landlordId);
                const fromTenant = !fromMe && !isAI;
                const author = fromTenant ? (tenantByUser.get(item.sender_id) || activeTenant) : null;
                const privateEarlier = household && !item.lease_id && !item.id?.toString().startsWith("temp-");
                return (
                  <div key={item.id}>
                    {(fromTenant && household) && (
                      <div style={{ fontSize: 11, color: C.textSub, marginBottom: 3, paddingLeft: 34, fontWeight: 500 }}>{author.name}</div>
                    )}
                    {isAI && <div style={{ fontSize: 11, color: C.textMuted, marginBottom: 3, paddingLeft: 34, fontWeight: 500 }}>Modus AI · Auto-reply</div>}
                    <div className="msg-row" style={{ display: "flex", justifyContent: fromMe ? "flex-end" : "flex-start", marginBottom: 2, alignItems: "flex-end", gap: 8 }}>
                      {!fromMe && (
                        isAI && item.agent_photo
                          ? <img src={item.agent_photo} alt={item.agent_name || "AI"} style={{ width: 26, height: 26, borderRadius: "50%", objectFit: "cover", flexShrink: 0, border: `1px solid ${C.border}` }} />
                          : isAI
                            ? <div style={{ width: 26, height: 26, borderRadius: "50%", background: AI_FILL, border: `1px solid ${C.border}`, color: C.textMuted, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11, fontWeight:600, flexShrink: 0 }}>AI</div>
                            : <div style={{ width: 26, height: 26, borderRadius: "50%", background: `${(author || activeTenant).accentColor}22`, border: `1px solid ${(author || activeTenant).accentColor}44`, color: (author || activeTenant).accentColor, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11, fontWeight:600, flexShrink: 0 }}>{(author || activeTenant).initials}</div>
                      )}
                      <div style={{ maxWidth: "65%", padding: "10px 14px", borderRadius: fromMe ? "14px 4px 14px 14px" : "4px 14px 14px 14px", background: fromMe ? "rgba(201,169,110,0.18)" : isAI ? AI_FILL : C.surface, border: fromMe ? `1px solid ${C.gold}44` : `1px solid ${C.border}`, fontSize: 13, color: C.text, lineHeight: 1.5 }}>
                        {item.body}
                      </div>
                      {fromTenant && toolsReady && !activeTenant.archived && (
                        <button type="button" className="msg-ticket" onClick={() => startTicket(item, author)} aria-label="Create ticket from this message"><Wrench size={13} aria-hidden="true"/><span>Create ticket</span></button>
                      )}
                      {fromMe && (
                        <span style={{ fontSize: 11, color: item.read ? C.blue : C.textMuted, alignSelf: "flex-end", marginBottom: 2, flexShrink: 0 }} title={item.read ? "Read" : "Sent"}>
                          {item.read ? "✓✓" : "✓"}
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: 11, color: C.textMuted, textAlign: fromMe ? "right" : "left", marginBottom: 4, paddingLeft: fromMe ? 0 : 34, display: "flex", alignItems: "center", gap: 6, justifyContent: fromMe ? "flex-end" : "flex-start" }}>
                      {item.source === "sms" && <span style={{ fontSize: 11, color: C.textMuted }}>
                        {fromTenant ? "SMS" : ["disabled","opted_out"].includes(item.sms_delivery_status) ? "In-app only" : "SMS " + (item.sms_delivery_status || "pending")}
                      </span>}
                      {privateEarlier && <span title="Not shared with the household: a private chat with the assistant, or sent before shared conversations. Only this tenant and management can see it." style={{ color: C.textMuted }}>Not shared with the household · {(tenantById.get(item.tenant_id)?.name || "this tenant").split(" ")[0]} only</span>}
                      {new Date(item.created_at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}
                      {integrityColumnsReady && item.legal_hold && (
                        <span title="Legal hold — deletion blocked" style={{ fontSize: 11, fontWeight: 600, color: C.red, background: "rgba(240,112,112,0.12)", border: "1px solid rgba(240,112,112,0.3)", borderRadius: 3, padding: "1px 4px" }}>HOLD</span>
                      )}
                      {integrityColumnsReady && (
                        <button
                          type="button"
                          title={item.legal_hold ? "Release legal hold" : "Place legal hold"}
                          disabled={holdToggles[item.id] === "pending"}
                          onClick={() => handleToggleLegalHold(item.id, item.legal_hold)}
                          style={{ background: "transparent", border: "none", cursor: "pointer", fontSize: 11, color: item.legal_hold ? C.red : C.textMuted, padding: "0 2px", opacity: holdToggles[item.id] === "pending" ? 0.4 : 0.6, lineHeight: 1 }}
                        >
                          {item.legal_hold ? "🔒" : "🔓"}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
              {aiPaused && (
                <div role="status" style={{ alignSelf: "center", maxWidth: 620, margin: "14px 0 4px", padding: "7px 14px", borderRadius: 10, textAlign: "center", fontSize: 12.5, lineHeight: 1.45, color: C.amber, background: C.amberSoft }}>
                  AI is paused here, so only you reply. It still gives 911 advice if someone may be in danger.
                </div>
              )}
            </div>
              {hasNewMessage && <button type="button" className="m-new-pill" onClick={jumpToLatest}>New message ↓</button>}
            </div>

            {/* Quick replies */}
            <div className="m-quickbar" style={{ padding: "8px 16px 4px", display: "flex", gap: 8, overflowX: "auto", flexShrink: 0, background: C.surface, borderTop: `1px solid ${C.border}` }}>
              {QUICK_REPLIES.map((q, i) => (
                <button key={i} className="m-quick" onClick={() => sendMessage(q)} style={{ padding: "5px 12px", background: "transparent", border: `1px solid ${C.border}`, borderRadius: 14, fontSize: 11, color: C.textSub, cursor: "pointer", whiteSpace: "nowrap", fontFamily: "var(--m-font)", fontWeight: 500, transition: "all 0.12s" }}>{q}</button>
              ))}
            </div>

            {/* Input bar */}
            <div style={{ background: C.surface, borderTop: `1px solid ${C.border}`, padding: "12px 16px", display: "flex", alignItems: "flex-end", gap: 10, flexShrink: 0 }}>
              <textarea
                value={input}
                onChange={e => setInput(e.target.value)}
                onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendMessage(input); } }}
                placeholder={activeTenant.user_id ? (household && !isMobile ? `Message the household (${activeTenant.name})…` : `Message ${activeTenant.name}…`) : "Tenant hasn't accepted invite yet…"}
                rows={1}
                disabled={!activeTenant.user_id}
                style={{ flex: 1, padding: "10px 14px", fontSize: 13, border: `1px solid ${C.border}`, borderRadius: 18, background: C.raised, color: C.text, outline: "none", resize: "none", fontFamily: "var(--m-font)", lineHeight: 1.4, maxHeight: 100, opacity: activeTenant.user_id ? 1 : 0.5 }}
              />
              <button
                onClick={() => sendMessage(input)}
                disabled={!input.trim() || !activeTenant.user_id || sending}
                className="m-touch" aria-label="Send message"
                style={{ width: 38, height: 38, borderRadius: "50%", background: input.trim() && activeTenant.user_id ? "rgba(201,169,110,0.12)" : C.raised, border: `1px solid ${input.trim() && activeTenant.user_id ? C.gold : C.border}`, cursor: input.trim() && activeTenant.user_id ? "pointer" : "default", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 15, color: input.trim() && activeTenant.user_id ? C.gold : C.textMuted, flexShrink: 0, transition: "all 0.15s" }}
              >➤</button>
            </div>
          </div>
        ) : (
          <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", flexDirection: "column", gap: 12, color: C.textMuted, background: C.bg }}>
            <div style={{ fontSize: 44 }}>✉</div>
            <div style={{ fontSize: 15, fontWeight: 600, color: C.textSub }}>Select a conversation</div>
            <div style={{ fontSize: 13 }}>Choose a tenant from the left to start messaging</div>
          </div>
        )}
      </div>

      {showBroadcast && (
        <BroadcastModal tenants={tenants.filter(t => !t.archived)} threads={threads.filter(t => !t.archived)} properties={properties} units={units} landlordId={landlordId} isMobile={isMobile}
          onClose={() => setShowBroadcast(false)}
          onSent={count => { setShowBroadcast(false); setBroadcastSent(count); setTimeout(() => setBroadcastSent(null), 4000); }}
        />
      )}

      {newTicket && activeTenant && (
        <NewTicketDialog key={activeTenant.id} people={activeTenant.members} unitId={activeTenant.unit_id} unitNumber={activeTenant.unit_number} draft={newTicket.draft} tenantId={newTicket.tenantId}
          onClose={() => setNewTicket(null)}
          onCreated={id => { setNewTicket(null); setNotice({ text: "Ticket created.", ticketId: id }); }}/>
      )}

      {notice && (
        <div className="msg-notice" role="status">
          <span>{notice.text}</span>
          {notice.ticketId && <button type="button" onClick={() => navigate(`/landlord/maintenance/${notice.ticketId}`)}>View ticket</button>}
        </div>
      )}

      {broadcastSent && (
        <div style={{ position: "fixed", bottom: 24, right: 24, background: C.surface, border: `1px solid ${C.green}`, color: C.green, padding: "12px 20px", borderRadius: 10, fontSize: 13, fontWeight: 600, zIndex: 300 }}>
          ✓ Broadcast sent to {broadcastSent} tenant{broadcastSent !== 1 ? "s" : ""}
        </div>
      )}
    </LandlordLayout>
  );
}
