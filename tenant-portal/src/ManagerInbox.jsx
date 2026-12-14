/**
 * Manager Inbox: tenant conversations, those waiting for a reply first, with the context needed to answer
 * (open repairs, rent on record, lease). ?tenant=<id> opens a conversation directly.
 */
import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { supabase } from "./supabase";
import { DARK as C } from "./lib/tokens";
import { useManagerData } from "./lib/managerData";
import { INSURANCE, RENT, insuranceStatus, isClosed, leaseStatus, messageFrom, placeOf, rentRows, waitLabel } from "./lib/managerWorkspace";
import { Avatar, Chips, Empty, LoadProblems, Row } from "./ui/manager";
import { GhostBtn, PrimaryBtn } from "./ui/Button";

const stamp = (iso) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const AUTHOR = { tenant: "", staff: "Management", ai: "Modus assistant" };
const PREFIX = { tenant: "", staff: "Management: ", ai: "Assistant: " };

function Thread({ thread, onBack }) {
  const { ws, user, now, errors, reload } = useManagerData();
  const go = useNavigate();
  const { tenant, messages } = thread;
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const list = useRef(null);
  useEffect(() => { if (list.current) list.current.scrollTop = list.current.scrollHeight; }, [messages.length]);

  const tickets = ws.tickets.filter((t) => t.tenant_id === tenant.id && !isClosed(t));
  const rent = errors.payments ? null : rentRows(ws, now).find((r) => r.unit.id === tenant.unit_id);
  const lease = leaseStatus(tenant, now), ins = insuranceStatus(tenant, now);
  const profile = `/manager/portfolio?tenant=${tenant.id}`;

  async function send() {
    const body = text.trim();
    if (!body || sending || !user) return;
    setSending(true); setError("");
    // recipient_id is required: without it the database refuses the message and the tenant would never see it.
    const { error: err } = await supabase.from("messages").insert({ tenant_id: tenant.id, sender_id: user.id, recipient_id: tenant.user_id, body, read: false });
    setSending(false);
    if (err) { setError("Your message wasn’t sent. Check your connection and try again."); return; }
    setText("");
    await reload("messages");
  }

  return (
    <section className="mw-thread" aria-label={`Conversation with ${tenant.name}`}>
      <header>
        <span className="mw-back"><GhostBtn small onClick={onBack}>All messages</GhostBtn></span>
        <Avatar name={tenant.name} size={38}/>
        <div><h2>{tenant.name}</h2><p>{placeOf(tenant.unit)}</p></div>
      </header>
      <div className="mw-context" role="group" aria-label="Tenant details">
        <button type="button" onClick={() => go(profile)}>Tenant profile</button>
        {tickets.slice(0, 3).map((t) => <button key={t.id} type="button" onClick={() => go(`/manager/maintenance/${t.id}`)}>Repair: {t.title}</button>)}
        {rent && <button type="button" onClick={() => go("/manager/rent?view=all")} style={rent.exception ? { color: C.amber } : undefined}>Rent: {RENT[rent.status].label.toLowerCase()}</button>}
        {lease && <button type="button" onClick={() => go(profile)}>Lease: {lease.label.toLowerCase()}</button>}
        {INSURANCE[ins].exception && <button type="button" onClick={() => go("/manager/portfolio?tab=insurance")}>Insurance: {INSURANCE[ins].label.toLowerCase()}</button>}
      </div>
      <div className="mw-scroll" ref={list}>
        <div className="mw-bubbles">
          {messages.length === 0 && <p className="mw-empty">{errors.messages ? "Messages didn’t load." : `No messages with ${tenant.name} in the last six months.`}</p>}
          {messages.map((m) => {
            const from = messageFrom(m, tenant);
            const who = from === "staff" && m.sender_id === user?.id ? "You" : AUTHOR[from];
            return <div key={m.id} className="mw-bubble" data-from={from}>{m.body}<small>{[who, stamp(m.created_at), m.source === "sms" && "by text"].filter(Boolean).join(" · ")}</small></div>;
          })}
        </div>
      </div>
      {tenant.user_id ? (
        <div>
          {error && <p className="mw-error" role="alert" style={{ padding: "8px 20px 0" }}>{error}</p>}
          <div className="mw-reply">
            <textarea rows={2} value={text} aria-label={`Reply to ${tenant.name}`} placeholder={`Reply to ${tenant.name}`} onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void send(); } }}/>
            <PrimaryBtn onClick={send} disabled={sending || !text.trim()}>{sending ? "Sending…" : "Send"}</PrimaryBtn>
          </div>
        </div>
      ) : <p className="mw-empty">{tenant.name} hasn’t set up a Modus login yet, so messages can’t be delivered here.{tenant.phone ? ` Call ${tenant.phone}.` : ""}</p>}
    </section>
  );
}

export default function ManagerInbox() {
  const { threads, loading, now, errors } = useManagerData();
  const [params, setParams] = useSearchParams();
  const [view, setView] = useState("all");
  const [search, setSearch] = useState("");
  const openId = params.get("tenant");
  const open = threads.find((t) => t.tenant.id === openId) || null;
  const waiting = threads.filter((t) => t.state === "needs_reply");
  const q = search.trim().toLowerCase();
  const list = (view === "waiting" ? waiting : threads)
    .filter((t) => !q || [t.tenant.name, placeOf(t.tenant.unit), t.tenant.email].some((v) => v?.toLowerCase().includes(q)));

  return (
    <div className="mw-inbox" data-open={!!open}>
      <div className="mw-threads">
        <header>
          <h1>Inbox</h1>
          <input className="mw-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name or unit" aria-label="Search conversations"/>
          <Chips label="Filter conversations" active={view} onChange={setView} options={[{ key: "all", label: "Everyone" }, { key: "waiting", label: "Needs a reply", count: waiting.length }]}/>
          <LoadProblems/>
        </header>
        <div className="mw-scroll">
          {loading ? <Empty>Loading conversations…</Empty>
            : list.length === 0 ? <Empty>{q ? "No one matches that search." : view === "waiting" && !errors.messages ? "Every tenant has a reply." : "No conversations to show."}</Empty>
            : list.map((t) => (
              <Row key={t.tenant.id} selected={t.tenant.id === openId} onClick={() => setParams({ tenant: t.tenant.id })} lead={<Avatar name={t.tenant.name}/>}
                title={t.tenant.name} sub={t.last ? `${PREFIX[t.lastFrom]}${t.last.body || ""}` : placeOf(t.tenant.unit)}
                tag={t.state === "needs_reply" ? waitLabel(t.waitingSince, now) : t.state === "ai_replied" ? "AI replied" : null} tagColor={t.state === "needs_reply" ? C.amber : C.textSub}/>
            ))}
        </div>
      </div>
      {open ? <Thread key={open.tenant.id} thread={open} onBack={() => setParams({})}/> : (
        <div className="mw-thread" style={{ alignItems: "center", justifyContent: "center", color: C.textSub }}>
          {waiting.length ? `${waiting.length} ${waiting.length === 1 ? "tenant is" : "tenants are"} waiting for a reply. Choose a conversation.` : "Choose a conversation."}
        </div>
      )}
    </div>
  );
}
