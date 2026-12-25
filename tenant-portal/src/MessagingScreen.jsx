import { useSessionDraft } from "./lib/useSessionDraft";
import { useNavigate, Link } from 'react-router-dom';
import { useState, useRef, useEffect } from "react";
import { supabase, authHeaders, sessionUser } from "./supabase";
import TenantLayout from "./TenantLayout";
import { usePageState, usePageLoading, peekPageState, pageEpoch, seedPage } from "./lib/pageState";
import { registerPreload } from "./lib/preload";
import { useTenant } from "./useTenant";
import { useMessageScroll } from "./lib/messageScroll";
import { loadHousehold, threadFilter, messageAuthor, othersSentence, unreadCount, markConversationRead, managementUserId } from "./lib/leaseConversation";

const C = {
  bg:       "#F5F3EE",
  surface:  "#FFFFFF",
  raised:   "#F8F7F4",
  border:   "#EAE6DE",
  text:     "#18181B",
  textSub:  "#52525B",
  textMuted:"#6B6B73",
  gold:     "#7A5C12",
  goldBg:   "#FBF6EC",
  goldDim:  "#C9A96E",
  blue:     "#1D4ED8",
  green:    "#15803D",
  red:      "#B91C1C",
  amber:    "#92400E",
};

// Replies from the assistant (sender_id null or an agent_name) are always shown as the AI,
// whatever name an older message stored. A person never answers under an AI label.
const AI_LABEL = "Modus AI Assistant";
const AI_DISCLOSURE = "Quick replies come from an automated assistant, not a person.";
const TALK_TO_PERSON_MESSAGE = "I'd like to talk to a person from management, please.";
const isAiMessage = (m) => m.sender_id === null || !!m.agent_name;

const QUICK_REPLIES = [
  "Is parking available?",
  "When is maintenance coming?",
  "Can I renew my lease?",
  "I need a rent receipt",
];

const DEFAULT_MANAGEMENT_ID = "858462c7-d86a-498f-8cc1-3fc1eecb1888";

registerPreload("tenant", async ({ tenantId: id }) => {
  if (peekPageState("t.msg:loaded")) return;
  const born = pageEpoch();
  const { user } = await sessionUser();
  const household = await loadHousehold(supabase, id);
  const { data, error } = await supabase.from("messages").select("*").or(threadFilter(id, household.leaseId)).order("created_at", { ascending: true });
  if (!user || error) return;
  const recent = (data || []).slice(-20).reverse();
  seedPage("t.msg", {
    "t.msg.list": data || [], "t.msg.user": user.id, "t.msg.tenant": id, "t.msg.household": household,
    "t.msg.unread": household.leaseId ? await unreadCount(supabase, { tenantId: id, userId: user.id }) : 0,
    "t.msg.management": managementUserId(recent, { myUserId: user.id, members: household.members }) || DEFAULT_MANAGEMENT_ID,
  }, born);
});

export default function MessagingScreen() {
  const navigate = useNavigate();
  const { tenant } = useTenant();

  // ── State (triggers re-renders) ────────────────────────────
  const [messages, setMessages]     = usePageState("t.msg.list", []);
  const [loading, setLoading]       = usePageLoading("t.msg");
  const [sending, setSending]       = useState(false);
  const [myUserId, setMyUserId]     = usePageState("t.msg.user", null);   // STATE — drives fromProperty render
  const [tenantId, setTenantId]     = usePageState("t.msg.tenant", null);
  const [input, setInput] = useSessionDraft(myUserId && tenantId ? myUserId + ":" + tenantId + ":message" : null, "");
  const [messageError, setMessageError] = useState("");
  const markingRef = useRef(false);
  // One conversation per lease: everyone on the lease sees it; each person has their own unread count.
  const [household, setHousehold] = usePageState("t.msg.household", { leaseId: null, members: new Map() });
  const householdRef = useRef(household);
  const [unreadTotal, setUnreadTotal] = usePageState("t.msg.unread", 0);
  const legacyUnread = messages.filter(message => !message.read && message.recipient_id === myUserId && !message.lease_id);
  const unread = { length: household.leaseId ? unreadTotal : legacyUnread.length };
  const sharedWith = othersSentence(household.members);
  // People who share a lease get two conversations (tabs). Someone living alone has just one.
  const tabs = !!household.leaseId && !!sharedWith;
  const sharedUnread = household.leaseId ? Math.max(0, unreadTotal - legacyUnread.length) : 0;
  // Where the next message goes (only once the household conversation exists):
  //   "assistant" — a private question to the AI assistant: not shared with anyone on the lease;
  //   "household" — to management, in the conversation everyone on the lease shares.
  // Starts on the shared one: people expect a message here to reach management and the people they live with.
  const [audience, setAudience] = usePageState("t.msg.tab", "household");
  const [showInfo, setShowInfo] = useState(false);
  const toHousehold = tabs && audience === "household";
  // What this tab shows. An older private message from management belongs with management, not the assistant.
  const inHousehold = (m) => !!m.lease_id || (m.sender_id && m.sender_id !== myUserId && !isAiMessage(m));
  const shown = tabs ? messages.filter((m) => (audience === "household" ? inHousehold(m) : !inHousehold(m))) : messages;
  const [awaitingReply, setAwaitingReply] = useState(false); // typing indicator
  const [assistantIssue, setAssistantIssue] = useState(false); // last AI request failed (message still saved)
  const [personReplies, setPersonReplies] = useState(false); // management paused the assistant for this conversation

  // ── Refs (for async callbacks/closures, no re-render needed) ──
  const myUserIdRef   = useRef(myUserId);   // mirrors myUserId for use inside closures
  const tenantIdRef   = useRef(tenantId);   // mirrors tenantId for use inside closures
  const [managementId, setManagementId] = usePageState("t.msg.management", null);
  const landlordIdRef = useRef(managementId);
  const pollRef       = useRef(null);

  useEffect(() => {
    let active = true;
    init(() => active).catch(() => {
      if (active) { setMessageError("We couldn’t load your messages. Please refresh and try again."); setLoading(false); }
    });
    return () => { active = false; clearInterval(pollRef.current); };
  }, []);

  // Only the history container scrolls (never the page). The count also steps when the typing indicator appears,
  // so a reader at the bottom keeps following the assistant's reply; a reader looking at older messages keeps their place.
  const { containerRef: historyRef, onScroll: onHistoryScroll, hasNew: hasNewMessage, markOwnSend, jumpToLatest } = useMessageScroll(`${tenantId || "none"}:${tabs ? audience : ""}`, shown.length * 2 + (awaitingReply ? 1 : 0));

  async function fetchMessages() {
    const tId = tenantIdRef.current;
    if (!tId) return;
    const { data } = await supabase
      .from("messages")
      .select("*")
      .or(threadFilter(tId, householdRef.current.leaseId))
      .order("created_at", { ascending: true });
    // Polled every 2 seconds: only a real change re-renders the conversation.
    if (data) setMessages(prev => (prev.length === data.length && prev.every((m, i) => m.id === data[i].id && m.read === data[i].read) ? prev : data));
    if (householdRef.current.leaseId) setUnreadTotal(await unreadCount(supabase, { tenantId: tId, userId: myUserIdRef.current }));
  }

  async function init(isActive) {
    const { user } = await sessionUser();
    if (!isActive()) return;
    if (!user) { navigate("/login"); return; }

    // Set BOTH state (for render) and ref (for closures)
    setMyUserId(user.id);
    myUserIdRef.current = user.id;

    const { data: tenantData } = await supabase
      .from("tenants").select("id").eq("user_id", user.id).single();
    if (!isActive()) return;
    if (!tenantData) { setLoading(false); return; }

    setTenantId(tenantData.id);
    tenantIdRef.current = tenantData.id;
    const hh = await loadHousehold(supabase, tenantData.id);
    if (!isActive()) return;
    householdRef.current = hh;
    setHousehold(hh);

    // Who management is: taken from the conversation (my own thread or my household's), so a co-tenant whose
    // household already talks to management addresses the same person.
    const { data: recent } = await supabase
      .from("messages").select("sender_id, recipient_id")
      .or(threadFilter(tenantData.id, hh.leaseId)).order("created_at", { ascending: false }).limit(20);
    if (!isActive()) return;
    landlordIdRef.current = managementUserId(recent, { myUserId: user.id, members: hh.members })
      || DEFAULT_MANAGEMENT_ID;
    setManagementId(landlordIdRef.current);

    await fetchMessages();
    if (!isActive()) return;

    // Poll every 2 seconds to pick up AI replies
    pollRef.current = setInterval(fetchMessages, 2000);

    setLoading(false);
  }

  // Seeing a conversation marks it read (each person has their own read state). On the assistant tab only its own
  // replies are marked, so a new household message keeps its dot until that tab is opened.
  const readingHousehold = !tabs || audience === "household";
  const unseen = readingHousehold ? unread.length : legacyUnread.length;
  useEffect(() => {
    if (loading || !tenantId || !myUserId || !unseen) return undefined;
    let active = true;
    const mark = async () => {
      if (document.visibilityState !== "visible" || markingRef.current) return;
      markingRef.current = true;
      try {
        const ids = legacyUnread.map(m => m.id);
        if (readingHousehold) await markConversationRead(supabase, { tenantId, userId: myUserId, legacyIds: ids });
        else await supabase.from("messages").update({ read: true }).eq("tenant_id", tenantId).eq("recipient_id", myUserId).in("id", ids);
        if (active) await fetchMessages();
      } catch { /* still unread: tried again on the next change or visit */ } finally { markingRef.current = false; }
    };
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => { active = false; document.removeEventListener("visibilitychange", mark); };
  }, [loading, tenantId, myUserId, unseen, readingHousehold]); // eslint-disable-line react-hooks/exhaustive-deps

  // Asking for a person is always a message to management (shared with the household).
  async function sendMessage(text, clearDraft = false, shareWithHousehold = toHousehold || text === TALK_TO_PERSON_MESSAGE) {
    if (!text.trim() || sending || !myUserIdRef.current || !tenantIdRef.current) return;
    setSending(true);
    setMessageError("");
    markOwnSend();

    try {
      const { data, error } = await supabase.from("messages").insert({
        sender_id: myUserIdRef.current,
        recipient_id: landlordIdRef.current,
        tenant_id: tenantIdRef.current,
        body: text.trim(),
        // Asks the database to post it in the household conversation; it stamps MY current lease (a client can't
        // pick another). Without this the message stays private (only me and management).
        ...(shareWithHousehold && householdRef.current.leaseId ? { lease_id: householdRef.current.leaseId } : {}),
      }).select().single();

      if (!error && data) {
        if (clearDraft) setInput(current => current === text ? "" : current);
        // Append confirmed record immediately so it shows without waiting for next poll
        setMessages(prev => {
          if (prev.some(m => m.id === data.id)) return prev;
          return [...prev, data];
        });

        // Fire AI routing once — non-blocking, typing indicator while waiting. NO automatic retry: a request
        // that failed in the browser may still be running on the server, and a second one would race it
        // (duplicate AI reply / ticket). If it fails, say so: the message is saved, and a message the AI never
        // processed is listed in management's daily recap.
        setAwaitingReply(true);
        setAssistantIssue(false);
        fetch("/api/classify-and-route", {
          method: "POST",
          headers: await authHeaders(),
          body: JSON.stringify({ message: text.trim(), tenant_id: tenantIdRef.current, message_id: data.id }),
        })
          .then(res => { if (!res.ok) setAssistantIssue(true); return res.ok ? res.json() : null; })
          .then(r => setPersonReplies(r?.paused === true && !r.replied))
          .catch(() => setAssistantIssue(true))
          .finally(() => setAwaitingReply(false));
      }

      if (error || !data) setMessageError("Your message wasn’t sent. You can try again.");
    } catch {
      setMessageError("We couldn’t confirm that your message was sent.");
    } finally { setSending(false); }
  }

  // Group messages by date for display
  const grouped = [];
  let lastDate = null;
  shown.forEach(msg => {
    const date = new Date(msg.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric" });
    if (date !== lastDate) { grouped.push({ type: "date", label: date }); lastDate = date; }
    grouped.push({ type: "message", ...msg });
  });

  return (
    <TenantLayout tenantName={tenant?.name} unreadMessages={unread.length}>
      <style>{`
        .t-quick:hover{border-color:${C.goldDim}!important;color:${C.gold}!important;}
        .msg-head{display:flex;align-items:center;gap:8px;padding:10px 16px;background:${C.surface};flex-shrink:0;}
        .msg-tab{flex:1;min-height:44px;padding:0 8px;border:none;background:transparent;font:inherit;font-size:14px;font-weight:500;color:${C.textSub};cursor:pointer;border-bottom:2px solid transparent;}
        .msg-tab[aria-selected="true"]{color:${C.gold};font-weight:600;border-bottom-color:${C.gold};}
        .msg-dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:${C.red};margin-left:6px;vertical-align:middle;}
        @media(max-width:480px){.msg-bubble{max-width:86%!important;}}
      `}</style>

      <div className="m-chat" style={{ background:C.bg }}>

        <div className="msg-head" style={{ borderBottom: tabs ? "none" : `1px solid ${C.border}` }}>
          <h1 style={{ flex:1, minWidth:0, fontSize:17, fontWeight:600, color:C.text }}>Messages</h1>
          <button type="button" onClick={() => { if (household.leaseId) setAudience("household"); sendMessage(TALK_TO_PERSON_MESSAGE); }} disabled={sending || !tenantId}
            style={{ minHeight:44, padding:"0 14px", background:"transparent", border:`1px solid ${C.goldDim}`, borderRadius:22, fontSize:13, fontWeight:600, color:C.gold, cursor:"pointer", whiteSpace:"nowrap", fontFamily:"var(--m-font)", flexShrink:0 }}>
            Talk to a person
          </button>
        </div>

        {/* Two conversations: the one everyone on the lease shares with management, and a private one with the assistant. */}
        {tabs && (
          <div role="tablist" aria-label="Conversation" style={{ display:"flex", background:C.surface, borderBottom:`1px solid ${C.border}`, padding:"0 8px", flexShrink:0 }}>
            {[["household", "Household", sharedUnread > 0], ["assistant", "Ask the assistant", legacyUnread.length > 0]].map(([v, label, dot]) => (
              <button key={v} type="button" role="tab" className="msg-tab" aria-selected={audience === v} onClick={() => setAudience(v)}>
                {label}{dot && audience !== v && <span className="msg-dot" aria-label="New messages"/>}
              </button>
            ))}
          </div>
        )}

        {/* Who can see this, and that replies may be automated — always visible */}
        <div role="note" data-household-note style={{ padding:"8px 16px", fontSize:12, color:C.textSub, lineHeight:1.45, flexShrink:0, textAlign:"center" }}>
          {tabs && (audience === "household" ? <>You, {sharedWith} and management can see this chat. </> : <>Private from your household. Management can see it. </>)}
          {AI_DISCLOSURE}{" "}
          <button type="button" aria-expanded={showInfo} onClick={() => setShowInfo(v => !v)} style={{ border:"none", background:"none", padding:"12px 8px", margin:"-12px 0", font:"inherit", color:C.gold, fontWeight:600, cursor:"pointer" }}>{showInfo ? "Hide" : "Details"}</button>
          {showInfo && (
            <div aria-label="AI disclaimer" style={{ marginTop:4 }}>
              AI-generated responses are informational only and are not binding commitments. Rent adjustments, extensions, or lease changes require written management approval.{" "}
              <Link to="/terms" style={{ color:C.textSub, textDecoration:"underline" }}>Terms</Link>
              {" · "}
              <Link to="/privacy" style={{ color:C.textSub, textDecoration:"underline" }}>Privacy</Link>
            </div>
          )}
        </div>

        {messageError && <div role="alert" style={{ padding:"8px 16px", fontSize:13, color:C.red }}>{messageError}</div>}

        {/* Messages */}
        <div className="m-chat-body">
        <div ref={historyRef} onScroll={onHistoryScroll} className="m-chat-history" role="log" aria-label="Conversation" tabIndex={0} style={{ padding:"8px 16px", gap:4 }}>
          {loading && (
            <div style={{ display:"flex",flexDirection:"column",gap:10,padding:"16px 0" }}>
              <style>{`@keyframes m-shimmer{0%{opacity:.25}50%{opacity:.5}100%{opacity:.25}}`}</style>
              {[80,55,70,45,65].map((w,i)=>(
                <div key={i} style={{ alignSelf:i%2===0?"flex-start":"flex-end",height:36,width:`${w}%`,maxWidth:280,borderRadius:12,background:C.border,animation:`m-shimmer 1.5s ease-in-out infinite`,animationDelay:`${i*.08}s` }}/>
              ))}
            </div>
          )}
          {!loading && !tenantId && (
            <div style={{ textAlign:"center", color:C.textSub, fontSize:13, marginTop:40 }}>
              Your account isn't linked to a unit yet. Contact your property manager.
            </div>
          )}
          {!loading && tenantId && shown.length === 0 && (
            <div style={{ textAlign:"center", color:C.textMuted, fontSize:14, lineHeight:1.5, margin:"32px auto", maxWidth:280 }}>
              {!tabs ? "No messages yet. Send a message to get started."
                : audience === "household" ? `No messages yet. ${sharedWith} and management will see what you write here.`
                : "Ask a quick question about your rental."}
            </div>
          )}

          {grouped.map((item, i) => {
            if (item.type === "date") return (
              <div key={`d-${i}`} style={{ textAlign:"center", fontSize:12, color:C.textMuted, margin:"10px 0 6px", fontWeight:500 }}>
                {item.label}
              </div>
            );

            // fromProperty = true  → left side (AI, management or a co-tenant)
            // fromProperty = false → right side, gold bubble (this tenant)
            const author = messageAuthor(item, { myUserId, members: household.members });
            const fromProperty = author.kind !== "me";

            return (
              <div key={item.id}>
                {/* Sender label: the AI is always labelled as the AI */}
                {fromProperty && (
                  <div style={{ fontSize:12, color:C.textSub, marginBottom:3, paddingLeft:4, fontWeight:500 }}>
                    {isAiMessage(item) ? `${AI_LABEL} · AI` : author.kind === "household" ? author.name : "Modus Property Management"}
                  </div>
                )}
                <div style={{ display:"flex", justifyContent:fromProperty?"flex-start":"flex-end", marginBottom:2 }}>
                  <div className="msg-bubble" style={{ maxWidth:"75%", padding:"10px 14px", borderRadius:fromProperty?"4px 14px 14px 14px":"14px 4px 14px 14px", background:fromProperty?C.surface:C.goldDim, border:fromProperty?`1px solid ${C.border}`:"none", fontSize:15, color:C.text, lineHeight:1.45, overflowWrap:"anywhere", whiteSpace:"pre-wrap" }}>
                    {item.body}
                  </div>
                </div>
                <div style={{ fontSize:12, color:C.textMuted, textAlign:fromProperty?"left":"right", marginBottom:8, padding:"0 4px" }}>
                  {tabs && audience === "household" && !item.lease_id && <span data-msg-private>Only you can see this · </span>}
                  {new Date(item.created_at).toLocaleTimeString("en-US", { hour:"numeric", minute:"2-digit" })}
                </div>
              </div>
            );
          })}

          {assistantIssue && !awaitingReply && (
            <div role="status" data-assistant-issue style={{ margin:"6px 0 4px", padding:"8px 12px", fontSize:12, lineHeight:1.5, color:C.text, background:`${C.gold}12`, border:`1px solid ${C.goldDim}`, borderRadius:8 }}>
              Your message was saved, but the assistant didn't respond. It will be in management's daily review. If anyone is in danger, call 911.
            </div>
          )}

          {personReplies && !awaitingReply && !assistantIssue && (
            <div role="status" style={{ margin:"6px 0 4px", fontSize:12, lineHeight:1.5, color:C.textSub, textAlign:"center" }}>
              Management is handling this conversation, so a person will reply. If anyone is in danger, call 911.
            </div>
          )}

          {/* Typing indicator — shown while AI is generating reply */}
          {awaitingReply && (
            <div>
              <div style={{ fontSize:12, color:C.textSub, marginBottom:3, paddingLeft:4, fontWeight:500 }}>
                {AI_LABEL} · AI
              </div>
              <div style={{ display:"flex", marginBottom:4 }}>
                <div style={{ padding:"12px 16px", borderRadius:"4px 14px 14px 14px", background:C.surface, border:`1px solid ${C.border}`, display:"flex", alignItems:"center", gap:4 }}>
                  <style>{`
                    @keyframes modus-bounce {
                      0%,60%,100%{transform:translateY(0);opacity:.4}
                      30%{transform:translateY(-5px);opacity:1}
                    }
                    .modus-dot{width:6px;height:6px;border-radius:50%;background:${C.textSub};animation:modus-bounce 1.2s infinite;}
                    .modus-dot:nth-child(2){animation-delay:.2s;}
                    .modus-dot:nth-child(3){animation-delay:.4s;}
                  `}</style>
                  <div className="modus-dot" />
                  <div className="modus-dot" />
                  <div className="modus-dot" />
                </div>
              </div>
            </div>
          )}

        </div>
          {hasNewMessage && <button type="button" className="m-new-pill" onClick={jumpToLatest}>New message ↓</button>}
        </div>

        {/* Suggested questions: only for the assistant, and only until the conversation has started */}
        {!toHousehold && !loading && shown.length === 0 && (
          <div role="group" aria-label="Suggested messages" className="m-scroll-x" style={{ padding:"8px 12px", display:"flex", gap:8, flexShrink:0 }}>
            {QUICK_REPLIES.map((q) => (
              <button key={q} type="button" className="t-quick" onClick={() => sendMessage(q)}
                style={{ minHeight:44, padding:"0 14px", background:C.surface, border:`1px solid ${C.border}`, borderRadius:22, fontSize:13, color:C.text, cursor:"pointer", whiteSpace:"nowrap", fontFamily:"var(--m-font)", fontWeight:500, flexShrink:0 }}>
                {q}
              </button>
            ))}
          </div>
        )}

        {/* Input */}
        <div className="msg-input-row" style={{ background:C.surface, borderTop:`1px solid ${C.border}`, padding:"10px 12px", display:"flex", alignItems:"flex-end", gap:8, flexShrink:0 }}>
          <textarea
            value={input}
            onChange={e => setInput(e.target.value)}
            disabled={!tenantId}
            onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendMessage(input, true); } }}
            placeholder={!tabs ? "Write a message…" : toHousehold ? "Message everyone…" : "Ask a question…"}
            aria-label="Message to Modus Property Management"
            enterKeyHint="send"
            rows={1}
            style={{ flex:1, minWidth:0, minHeight:44, padding:"11px 16px", fontSize:14, border:`1px solid ${C.border}`, borderRadius:22, background:C.raised, color:C.text, outline:"none", resize:"none", fontFamily:"var(--m-font)", lineHeight:1.4, maxHeight:120 }}
          />
          <button
            onClick={() => sendMessage(input, true)}
            disabled={!input.trim() || sending}
            aria-label="Send message"
            style={{ width:44, height:44, borderRadius:"50%", background:input.trim()?C.gold:C.raised, border:`1px solid ${input.trim()?C.gold:C.border}`, cursor:input.trim()?"pointer":"default", display:"flex", alignItems:"center", justifyContent:"center", fontSize:16, color:input.trim()?"#FFFFFF":C.textMuted, flexShrink:0, transition:"all 0.15s" }}>
            ➤
          </button>
        </div>
      </div>
    </TenantLayout>
  );
}
