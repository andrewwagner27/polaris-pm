/**
 * Manager messages view — read and reply to tenant messages.
 * Shows conversation threads, marks messages read, allows replies.
 * Managers cannot send financial instructions — UI reinforces this.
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

export default function ManagerMessages() {
  const [threads, setThreads]       = useState([]);
  const [selectedTenant, setSelected] = useState(null);
  const [messages, setMessages]     = useState([]);
  const [replyText, setReplyText]   = useState("");
  const [sending, setSending]       = useState(false);
  const [loading, setLoading]       = useState(true);
  const [myUserId, setMyUserId]     = useState(null);
  const bottomRef = useRef(null);

  useEffect(() => {
    supabase.auth.getUser().then(({ data: { user } }) => setMyUserId(user?.id));
  }, []);

  const loadThreads = useCallback(async () => {
    const { data } = await supabase.from("tenants")
      .select("id, name, units(unit_number, properties(name))")
      .neq("status", "inactive")
      .order("name");
    if (data) setThreads(data);
    setLoading(false);
  }, []);

  useEffect(() => { void loadThreads(); }, [loadThreads]);

  const loadMessages = useCallback(async (tenantId) => {
    const { data } = await supabase.from("messages")
      .select("id, body, created_at, sender_id, read")
      .eq("tenant_id", tenantId)
      .order("created_at", { ascending: true });
    if (data) setMessages(data);

    // Mark unread messages read
    await supabase.from("messages")
      .update({ read: true })
      .eq("tenant_id", tenantId)
      .eq("read", false);
  }, []);

  useEffect(() => {
    if (!selectedTenant) return;
    void loadMessages(selectedTenant.id);

    const channel = supabase.channel(`manager-messages-${selectedTenant.id}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages", filter: `tenant_id=eq.${selectedTenant.id}` },
        () => loadMessages(selectedTenant.id))
      .subscribe();
    return () => supabase.removeChannel(channel);
  }, [selectedTenant, loadMessages]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  async function sendReply() {
    if (!replyText.trim() || !selectedTenant || sending) return;
    setSending(true);
    const { data: { user } } = await supabase.auth.getUser();
    await supabase.from("messages").insert({
      tenant_id: selectedTenant.id,
      body: replyText.trim(),
      sender_id: user?.id,
      read: true,
    });
    setReplyText("");
    setSending(false);
  }

  const unreadCounts = {};
  // We'd need to track per-thread but for MVP just show 0

  return (
    <ManagerLayout>
      <div style={{ display: "flex", height: "calc(100vh - 0px)", overflow: "hidden" }}>
        {/* Thread list */}
        <div style={{ width: 260, borderRight: `1px solid ${C.border}`, display: "flex", flexDirection: "column", background: C.surface }}>
          <div style={{ padding: "16px 14px 10px", borderBottom: `1px solid ${C.border}` }}>
            <div style={{ fontSize: 15, fontWeight: 600, color: C.text }}>Messages</div>
          </div>
          <div style={{ flex: 1, overflowY: "auto" }}>
            {loading && <div style={{ padding: 16, fontSize: 13, color: C.textSub }}>Loading…</div>}
            {threads.map(t => (
              <div key={t.id} onClick={() => setSelected(t)}
                style={{ display: "flex", alignItems: "center", gap: 10, padding: "11px 14px", cursor: "pointer", background: selectedTenant?.id === t.id ? C.raised : "transparent", borderBottom: `1px solid ${C.border}`, transition: "background 0.1s" }}
                onMouseOver={e => e.currentTarget.style.background = C.raised}
                onMouseOut={e => e.currentTarget.style.background = selectedTenant?.id === t.id ? C.raised : "transparent"}
              >
                <Avatar name={t.name} size={32}/>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 500, color: C.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t.name}</div>
                  <div style={{ fontSize: 11, color: C.textMuted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {[t.units?.properties?.name, t.units?.unit_number && `Unit ${t.units.unit_number}`].filter(Boolean).join(" · ")}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Message thread */}
        <div style={{ flex: 1, display: "flex", flexDirection: "column", overflow: "hidden" }}>
          {!selectedTenant ? (
            <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: C.textSub, fontSize: 13 }}>
              Select a tenant to view messages
            </div>
          ) : (
            <>
              {/* Thread header */}
              <div style={{ padding: "14px 20px", borderBottom: `1px solid ${C.border}`, display: "flex", alignItems: "center", gap: 10, background: C.surface }}>
                <Avatar name={selectedTenant.name}/>
                <div>
                  <div style={{ fontSize: 14, fontWeight: 600, color: C.text }}>{selectedTenant.name}</div>
                  <div style={{ fontSize: 11, color: C.textSub }}>
                    {[selectedTenant.units?.properties?.name, selectedTenant.units?.unit_number && `Unit ${selectedTenant.units.unit_number}`].filter(Boolean).join(" · ")}
                  </div>
                </div>
              </div>

              {/* Messages */}
              <div style={{ flex: 1, overflowY: "auto", padding: "16px 20px", display: "flex", flexDirection: "column", gap: 10 }}>
                {messages.map(m => {
                  const isStaff = !!m.sender_id;
                  return (
                    <div key={m.id} style={{ display: "flex", justifyContent: isStaff ? "flex-end" : "flex-start" }}>
                      <div style={{ maxWidth: "72%", background: isStaff ? C.goldDim : C.raised, border: `1px solid ${isStaff ? "rgba(201,169,104,0.25)" : C.border}`, borderRadius: 10, padding: "10px 13px" }}>
                        <div style={{ fontSize: 13, color: C.text, lineHeight: 1.55 }}>{m.body}</div>
                        <div style={{ fontSize: 10, color: C.textMuted, marginTop: 4, textAlign: isStaff ? "right" : "left" }}>
                          {new Date(m.created_at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })} · {new Date(m.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                        </div>
                      </div>
                    </div>
                  );
                })}
                <div ref={bottomRef}/>
              </div>

              {/* Reply box */}
              <div style={{ padding: "12px 16px", borderTop: `1px solid ${C.border}`, background: C.surface }}>
                <div style={{ display: "flex", gap: 10, alignItems: "flex-end" }}>
                  <textarea value={replyText} onChange={e => setReplyText(e.target.value)}
                    onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendReply(); } }}
                    placeholder="Reply to tenant… (Shift+Enter for new line)"
                    rows={2}
                    style={{ flex: 1, background: C.raised, border: `1px solid ${C.borderStrong}`, borderRadius: 8, padding: "9px 12px", color: C.text, fontSize: 13, fontFamily: "var(--m-font)", resize: "none" }}/>
                  <button onClick={sendReply} disabled={sending || !replyText.trim()}
                    style={{ background: C.action, color: C.onGold, border: "none", borderRadius: 8, padding: "10px 16px", fontSize: 13, fontWeight: 600, cursor: sending || !replyText.trim() ? "default" : "pointer", opacity: sending || !replyText.trim() ? 0.5 : 1, fontFamily: "var(--m-font)", whiteSpace: "nowrap" }}>
                    Send
                  </button>
                </div>
                <div style={{ fontSize: 10, color: C.textMuted, marginTop: 5 }}>Note: messages are visible to the property owner.</div>
              </div>
            </>
          )}
        </div>
      </div>
    </ManagerLayout>
  );
}
