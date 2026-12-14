/**
 * Manager Inbox — tenant conversations with context (unit, lease status).
 * Unanswered threads surface first. Wraps the existing ManagerMessages logic.
 */
import { useState, useEffect, useRef, useCallback } from "react";
import { supabase } from "./supabase";
import { DARK as C } from "./lib/tokens";
import ManagerLayout from "./ManagerLayout";

function Avatar({ name, size = 36 }) {
  const initials = name?.split(" ").map(w => w[0]).join("").slice(0, 2).toUpperCase() || "?";
  return (
    <div style={{ width: size, height: size, borderRadius: "50%", background: "rgba(106,174,240,0.15)", border: "1px solid rgba(106,174,240,0.25)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: size * 0.33, fontWeight: 600, color: C.blue, flexShrink: 0 }}>
      {initials}
    </div>
  );
}

function StatusPill({ label, color }) {
  return <span style={{ fontSize: 10, fontWeight: 600, padding: "2px 7px", borderRadius: 10, background: `${color}18`, color }}>{label}</span>;
}

export default function ManagerInbox() {
  const [threads, setThreads]       = useState([]);
  const [selected, setSelected]     = useState(null);
  const [messages, setMessages]     = useState([]);
  const [replyText, setReplyText]   = useState("");
  const [sending, setSending]       = useState(false);
  const [loading, setLoading]       = useState(true);
  const [myUserId, setMyUserId]     = useState(null);
  const [search, setSearch]         = useState("");
  const [unreadCounts, setUnreadCounts] = useState({});
  const bottomRef = useRef(null);

  useEffect(() => {
    supabase.auth.getUser().then(({ data: { user } }) => setMyUserId(user?.id));
  }, []);

  const loadThreads = useCallback(async () => {
    const [{ data: tenants }, { data: unread }] = await Promise.all([
      supabase.from("tenants")
        .select("id, name, email, status, lease_end, units(unit_number, properties(name))")
        .neq("status", "inactive")
        .order("name"),
      supabase.from("messages")
        .select("tenant_id")
        .eq("read", false)
        .is("sender_id", null),
    ]);
    const counts = {};
    (unread || []).forEach(m => { counts[m.tenant_id] = (counts[m.tenant_id] || 0) + 1; });
    setUnreadCounts(counts);
    // Sort: unread first, then by name
    const sorted = (tenants || []).sort((a, b) => {
      const ua = counts[a.id] || 0, ub = counts[b.id] || 0;
      if (ua !== ub) return ub - ua;
      return a.name?.localeCompare(b.name);
    });
    setThreads(sorted);
    setLoading(false);
  }, []);

  useEffect(() => { void loadThreads(); }, [loadThreads]);

  const loadMessages = useCallback(async (tenantId) => {
    const { data } = await supabase.from("messages")
      .select("id, body, created_at, sender_id, read")
      .eq("tenant_id", tenantId)
      .order("created_at", { ascending: true });
    if (data) setMessages(data);
    await supabase.from("messages").update({ read: true }).eq("tenant_id", tenantId).eq("read", false);
    setUnreadCounts(prev => ({ ...prev, [tenantId]: 0 }));
  }, []);

  useEffect(() => {
    if (!selected) return;
    void loadMessages(selected.id);
    const ch = supabase.channel(`mgr-inbox-${selected.id}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages", filter: `tenant_id=eq.${selected.id}` },
        () => loadMessages(selected.id))
      .subscribe();
    return () => supabase.removeChannel(ch);
  }, [selected, loadMessages]);

  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: "smooth" }); }, [messages]);

  async function sendReply() {
    if (!replyText.trim() || !selected || sending) return;
    setSending(true);
    const { data: { user } } = await supabase.auth.getUser();
    await supabase.from("messages").insert({
      tenant_id: selected.id,
      body: replyText.trim(),
      sender_id: user.id,
      read: false,
    });
    setReplyText("");
    await loadMessages(selected.id);
    setSending(false);
  }

  const today = new Date();
  function leaseTag(t) {
    if (!t.lease_end) return null;
    const days = Math.ceil((new Date(t.lease_end) - today) / 86400000);
    if (days < 0) return { label: "Lease expired", color: C.red };
    if (days <= 30) return { label: `${days}d left`, color: C.red };
    if (days <= 90) return { label: `${days}d left`, color: C.amber };
    return null;
  }

  const filtered = threads.filter(t =>
    !search ||
    t.name?.toLowerCase().includes(search.toLowerCase()) ||
    t.units?.unit_number?.toLowerCase().includes(search.toLowerCase()) ||
    t.units?.properties?.name?.toLowerCase().includes(search.toLowerCase())
  );

  const totalUnread = Object.values(unreadCounts).reduce((a, b) => a + b, 0);

  return (
    <ManagerLayout unreadMessages={totalUnread}>
      <div style={{ display: "flex", height: "100vh", overflow: "hidden" }}>
        {/* Thread list */}
        <div style={{ width: 300, borderRight: `1px solid ${C.border}`, display: "flex", flexDirection: "column", background: C.surface, flexShrink: 0 }}>
          <div style={{ padding: "18px 16px 12px", borderBottom: `1px solid ${C.border}` }}>
            <h1 style={{ fontSize: 17, fontWeight: 600, color: C.text, margin: "0 0 10px" }}>
              Inbox {totalUnread > 0 && <span style={{ fontSize: 12, fontWeight: 600, padding: "2px 7px", borderRadius: 10, background: `${C.red}18`, color: C.red, marginLeft: 6 }}>{totalUnread}</span>}
            </h1>
            <input
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search tenants…"
              style={{ width: "100%", background: C.raised, border: `1px solid ${C.border}`, borderRadius: 7, padding: "7px 10px", fontSize: 12, color: C.text, fontFamily: "var(--m-font)", outline: "none" }}
            />
          </div>
          <div style={{ flex: 1, overflowY: "auto" }}>
            {loading ? (
              <div style={{ padding: 20, color: C.textSub, fontSize: 13 }}>Loading…</div>
            ) : filtered.length === 0 ? (
              <div style={{ padding: 20, color: C.textSub, fontSize: 13 }}>No tenants found</div>
            ) : filtered.map(t => {
              const unread = unreadCounts[t.id] || 0;
              const lt = leaseTag(t);
              const isActive = selected?.id === t.id;
              return (
                <div key={t.id}
                  style={{ padding: "12px 16px", borderBottom: `1px solid ${C.border}`, cursor: "pointer", background: isActive ? C.goldDim : "transparent", transition: "background 0.1s" }}
                  onMouseOver={e => !isActive && (e.currentTarget.style.background = C.raised)}
                  onMouseOut={e => !isActive && (e.currentTarget.style.background = "transparent")}
                  onClick={() => setSelected(t)}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <Avatar name={t.name} size={36}/>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                        <span style={{ fontSize: 13, fontWeight: unread > 0 ? 700 : 500, color: isActive ? C.action : C.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t.name}</span>
                        {unread > 0 && <span style={{ minWidth: 18, height: 18, borderRadius: 9, background: C.red, color: "#fff", fontSize: 10, fontWeight: 700, display: "flex", alignItems: "center", justifyContent: "center", padding: "0 4px", flexShrink: 0 }}>{unread}</span>}
                      </div>
                      <div style={{ fontSize: 11, color: C.textSub, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {[t.units?.properties?.name, t.units?.unit_number && `Unit ${t.units.unit_number}`].filter(Boolean).join(" · ") || "No unit"}
                      </div>
                      {lt && <StatusPill label={lt.label} color={lt.color}/>}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Message pane */}
        {selected ? (
          <div style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0 }}>
            {/* Header */}
            <div style={{ padding: "14px 20px", borderBottom: `1px solid ${C.border}`, background: C.surface, display: "flex", alignItems: "center", gap: 12 }}>
              <Avatar name={selected.name} size={38}/>
              <div>
                <div style={{ fontSize: 15, fontWeight: 600, color: C.text }}>{selected.name}</div>
                <div style={{ fontSize: 12, color: C.textSub }}>
                  {[selected.units?.properties?.name, selected.units?.unit_number && `Unit ${selected.units.unit_number}`, selected.email].filter(Boolean).join(" · ")}
                </div>
              </div>
              {leaseTag(selected) && <StatusPill label={leaseTag(selected).label} color={leaseTag(selected).color}/>}
            </div>

            {/* Messages */}
            <div style={{ flex: 1, overflowY: "auto", padding: "16px 20px", display: "flex", flexDirection: "column", gap: 10 }}>
              {messages.length === 0 && (
                <div style={{ textAlign: "center", color: C.textSub, fontSize: 13, marginTop: 40 }}>No messages yet</div>
              )}
              {messages.map(m => {
                const isManager = !!m.sender_id;
                return (
                  <div key={m.id} style={{ display: "flex", justifyContent: isManager ? "flex-end" : "flex-start" }}>
                    <div style={{
                      maxWidth: "72%", padding: "9px 13px", borderRadius: isManager ? "12px 12px 4px 12px" : "12px 12px 12px 4px",
                      background: isManager ? C.goldDim : C.surface,
                      border: `1px solid ${isManager ? C.action + "30" : C.border}`,
                      fontSize: 13, color: C.text, lineHeight: 1.5,
                    }}>
                      {m.body}
                      <div style={{ fontSize: 10, color: C.textMuted, marginTop: 4, textAlign: isManager ? "right" : "left" }}>
                        {new Date(m.created_at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })} · {new Date(m.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                      </div>
                    </div>
                  </div>
                );
              })}
              <div ref={bottomRef}/>
            </div>

            {/* Reply bar */}
            <div style={{ padding: "12px 20px", borderTop: `1px solid ${C.border}`, background: C.surface }}>
              <div style={{ display: "flex", gap: 10, alignItems: "flex-end" }}>
                <textarea
                  value={replyText}
                  onChange={e => setReplyText(e.target.value)}
                  onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendReply(); } }}
                  placeholder="Reply to tenant… (Enter to send)"
                  rows={2}
                  style={{ flex: 1, background: C.raised, border: `1px solid ${C.borderStrong}`, borderRadius: 8, padding: "9px 12px", fontSize: 13, color: C.text, fontFamily: "var(--m-font)", resize: "none", outline: "none" }}
                />
                <button onClick={sendReply} disabled={sending || !replyText.trim()}
                  style={{ background: C.action, color: C.onGold, border: "none", borderRadius: 8, padding: "9px 18px", fontSize: 13, fontWeight: 600, cursor: "pointer", fontFamily: "var(--m-font)", opacity: sending || !replyText.trim() ? 0.5 : 1, alignSelf: "flex-end" }}>
                  Send
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", flexDirection: "column", gap: 12 }}>
            <svg width={40} height={40} viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ color: C.textMuted }}>
              <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10Z" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
            <div style={{ fontSize: 14, color: C.textSub }}>Select a tenant to view messages</div>
          </div>
        )}
      </div>
    </ManagerLayout>
  );
}
