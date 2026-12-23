/**
 * Maintenance: repairs ordered by what has to happen next, plus inspections. Work above a property's approval
 * threshold goes to the owner first (Tasks & Approvals).
 */
import { useEffect, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { supabase } from "./supabase";
import { DARK as C } from "./lib/tokens";
import { useManagerData } from "./lib/managerData";
import { TICKET_STATUS, approvalTurn, awaitingOwner, daysUntil, dueLabel, fmtDay, isClosed, isUrgent, money, placeOf, ticketStep, waitLabel } from "./lib/managerWorkspace";
import { Card, Chips, Empty, Facts, Page, Row, SEVERITY, Skeleton, Tabs, Tag } from "./ui/manager";
import { GhostBtn, PrimaryBtn } from "./ui/Button";
import { getSignedStorageUrl } from "./storageUtils";
import { missingPhotosNote } from "./lib/ticketPhotos";

const GROUPS = [[0, "Now"], [1, "Today"], [2, "Soon"], [3, "On track"]];
const TURN = { owner: "Waiting on the owner", manager: "The owner asked you a question", decided: "Owner decided", closed: "Closed" };
const isoDay = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v || "") ? v : "");   // older visit dates can be free text

// The tenant’s photos. One that can’t be opened says so: a blank would look like there was no evidence.
function Photos({ ticket }) {
  const [urls, setUrls] = useState({});
  const key = (ticket.photos || []).join("|");
  useEffect(() => {
    let live = true;
    for (const path of key ? key.split("|") : []) getSignedStorageUrl("maintenance-photos", path).catch(() => null).then((url) => { if (live) setUrls((u) => ({ ...u, [path]: url })); });
    return () => { live = false; };
  }, [key]);
  return (
    <Card title="Photos" count={ticket.photos?.length}>
      {!key ? <p className="mw-prose">{missingPhotosNote(ticket)}</p> : (
        <div className="mw-photos">
          {ticket.photos.map((path, i) => urls[path]
            ? <a key={path} href={urls[path]} target="_blank" rel="noopener noreferrer"><img src={urls[path]} alt={`Photo ${i + 1} of ${ticket.photos.length}`}/></a>
            : <span key={path}>{urls[path] === null ? "Couldn’t open" : "Loading…"}</span>)}
        </div>
      )}
    </Card>
  );
}

// Staff-only notes on a repair, kept in their own table (manager_notes). The tenant's login can't read them.
function InternalNotes({ ticket }) {
  const { ws, user, reload, errors } = useManagerData();
  const [body, setBody] = useState("");
  const [state, setState] = useState({});
  const notes = ws.staffNotes.filter((n) => n.maintenance_request_id === ticket.id);
  async function add(e) {
    e.preventDefault();
    if (!body.trim() || state.saving) return;
    setState({ saving: true });
    const { error } = await supabase.from("manager_notes").insert({ author_id: user.id, property_id: ticket.unit.property.id, unit_id: ticket.unit_id, tenant_id: ticket.tenant_id, maintenance_request_id: ticket.id, body: body.trim() });
    if (error) { setState({ error: "The note wasn’t saved. Try again." }); return; }
    setBody(""); setState({});
    await reload("staffNotes");
  }
  return (
    <Card title="Internal notes" count={notes.length || undefined}>
      {notes.map((n) => <p key={n.id} className="mw-prose" style={{ whiteSpace: "pre-wrap" }}>{n.body}<br/><span style={{ fontSize: 12, color: C.textSub }}>{fmtDay(n.created_at)}</span></p>)}
      {errors.staffNotes && <p className="mw-error" role="alert">Internal notes didn’t load.</p>}
      <form className="mw-form" onSubmit={add}>
        <label>Add a note (only you and the owner see it)<textarea rows={3} value={body} onChange={(e) => { setBody(e.target.value); setState({}); }}/></label>
        {state.error && <p className="mw-error" role="alert">{state.error}</p>}
        <GhostBtn small type="submit" disabled={state.saving || !body.trim()}>{state.saving ? "Saving…" : "Add note"}</GhostBtn>
      </form>
    </Card>
  );
}

function Ticket({ ticket }) {
  const go = useNavigate();
  const { ws, now, reload } = useManagerData();
  const [form, setForm] = useState({ status: ticket.status, vendor_name: ticket.vendor_name || "", vendor_phone: "", scheduled_date: isoDay(ticket.scheduled_date), notes: ticket.notes || "" });
  const [state, setState] = useState({});
  const set = (k) => (e) => { setForm((f) => ({ ...f, [k]: e.target.value })); setState({}); };
  const step = ticketStep(ticket, now);
  const limit = Number(ticket.unit.property.approval_threshold) || 0, quote = Number(ticket.quote_amount) || 0, overLimit = limit > 0 && quote > limit;
  const request = ws.approvals.find((a) => a.maintenance_request_id === ticket.id);
  const needsOwner = !request && !ticket.owner_approved_at && !isClosed(ticket) && (awaitingOwner(ticket) || overLimit);

  async function save(e) {
    e.preventDefault();
    setState({ saving: true });
    const patch = { status: form.status, vendor_name: form.vendor_name.trim() || null, notes: form.notes };
    // Only what changed: a free-text visit date isn't wiped, and the vendor phone on file (which can't be read back
    // here) is written only when a new one was typed.
    if (form.scheduled_date !== isoDay(ticket.scheduled_date)) patch.scheduled_date = form.scheduled_date || null;
    if (form.vendor_phone.trim()) patch.vendor_phone = form.vendor_phone.trim();
    if (form.status === "resolved" && ticket.status !== "resolved") patch.resolved_at = new Date().toISOString();
    if (form.status !== "resolved" && ticket.status === "resolved") patch.resolved_at = null;
    const { data, error } = await supabase.from("maintenance_requests").update(patch).eq("id", ticket.id).select("id");
    if (error || !data?.length) { setState({ error: error?.code === "42501" ? "Not saved: manager accounts can’t change repairs yet. Ask the owner to make this update." : "The update wasn’t saved. Try again." }); return; }
    await reload("tickets");
    setState({ saved: true });
  }

  return (
    <Page title={ticket.title || "Maintenance request"} sub={`${placeOf(ticket.unit)}${ticket.tenant ? ` · ${ticket.tenant.name}` : ""} · reported ${waitLabel(ticket.created_at, now)} ago`}
      actions={<>
        <GhostBtn small onClick={() => go("/manager/maintenance")}>All maintenance</GhostBtn>
        {ticket.tenant && !ticket.tenant.archived && <GhostBtn small onClick={() => go(`/manager/inbox?tenant=${ticket.tenant_id}`)}>Message tenant</GhostBtn>}
      </>}>
      <div className="mw-split">
        <div>
          <Card title="Next step">
            <p className="mw-prose" style={{ color: SEVERITY[step.severity].color, fontWeight: 500 }}>{step.label}</p>
            {request && <Row onClick={() => go(`/manager/tasks?tab=approvals&request=${request.id}`)} title={`Owner request: ${request.title}`} sub={TURN[approvalTurn(request)]}/>}
            {needsOwner && (
              <div className="mw-pad">
                <p className="mw-note">{overLimit ? `The ${money(quote * 100)} quote is above this property’s ${money(limit * 100)} approval limit.` : "This work needs the owner’s approval before it goes ahead."}</p>
                <PrimaryBtn small onClick={() => go(`/manager/tasks?tab=approvals&new=1&ticket=${ticket.id}`)}>Ask the owner</PrimaryBtn>
              </div>
            )}
          </Card>
          <Card title="Details">
            <p className="mw-prose">{ticket.description || "No description given."}</p>
            <Facts items={[
              ["Status", TICKET_STATUS[ticket.status] || ticket.status], ["Priority", ticket.is_emergency ? "Emergency" : ticket.priority],
              ["Vendor", ticket.vendor_name || "Not assigned"], ["Visit", ticket.scheduled_date && [isoDay(ticket.scheduled_date) ? fmtDay(ticket.scheduled_date) : ticket.scheduled_date, ticket.scheduled_time].filter(Boolean).join(", ")],
              ["Quote", quote > 0 && money(quote * 100)], ["Tenant phone", ticket.tenant?.phone], ["Getting in", ticket.entry_instructions],
            ]}/>
          </Card>
          <Photos ticket={ticket}/>
          <InternalNotes ticket={ticket}/>
        </div>
        <Card title="Update">
          <form className="mw-form" onSubmit={save}>
            <label>Status
              <select value={form.status} onChange={set("status")}>
                {!TICKET_STATUS[ticket.status] && <option value={ticket.status}>{ticket.status}</option>}
                {Object.entries(TICKET_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </label>
            <label>Vendor<input value={form.vendor_name} onChange={set("vendor_name")}/></label>
            <label>New vendor phone (leave empty to keep the one on file)<input type="tel" value={form.vendor_phone} onChange={set("vendor_phone")}/></label>
            <label>Visit date<input type="date" value={form.scheduled_date} onChange={set("scheduled_date")}/></label>
            <label>Note to the tenant (they see this on their request)<textarea rows={4} value={form.notes} onChange={set("notes")}/></label>
            {state.error && <p className="mw-error" role="alert">{state.error}</p>}
            {state.saved && <p className="mw-ok" role="status">Update saved</p>}
            <PrimaryBtn type="submit" disabled={state.saving}>{state.saving ? "Saving…" : "Save update"}</PrimaryBtn>
          </form>
        </Card>
      </div>
    </Page>
  );
}

const INSPECTION = { awaiting_tenant: ["Awaiting tenant sign-off", C.amber], tenant_complete: ["Signed by tenant", C.green], closed: ["Closed", C.textSub] };

function Inspections() {
  const { ws, now, errors } = useManagerData();
  const open = ws.inspections.filter((i) => i.status === "awaiting_tenant").sort((a, b) => String(a.inspection_date).localeCompare(String(b.inspection_date)));
  const past = ws.inspections.filter((i) => i.status !== "awaiting_tenant");
  if (!ws.inspections.length) return <div className="mw-card"><Empty>{errors.inspections ? "Inspections didn’t load." : "No inspections on record. The owner creates them, and they appear here."}</Empty></div>;
  const row = (i) => {
    const days = daysUntil(i.inspection_date, now), [label, color] = INSPECTION[i.status] || [i.status, C.textSub];
    const date = i.inspection_date ? fmtDay(i.inspection_date, { month: "short", day: "numeric", year: "numeric" }) : "No date";
    return <Row key={i.id} title={i.tenant.name} sub={`${placeOf(i.tenant.unit)} · ${date}${days != null && days >= 0 ? ` (${dueLabel(days).toLowerCase()})` : ""}`} tag={label} tagColor={color}/>;
  };
  return (
    <>
      {open.length > 0 && <Card title="Open inspections" count={open.length}>{open.map(row)}</Card>}
      {past.length > 0 && <Card title="Completed" count={past.length}>{past.map(row)}</Card>}
    </>
  );
}

export default function ManagerMaintenance() {
  const { id } = useParams();
  const go = useNavigate();
  const [params, setParams] = useSearchParams();
  const { ws, loading, now, errors } = useManagerData();
  const [view, setView] = useState("active");
  if (loading) return <Page title="Maintenance"><Skeleton/></Page>;
  if (id) {
    const ticket = ws.tickets.find((t) => t.id === id);
    if (ticket) return <Ticket key={id} ticket={ticket}/>;
    return (
      <Page title="Request not found" actions={<GhostBtn small onClick={() => go("/manager/maintenance")}>All maintenance</GhostBtn>}>
        <div className="mw-card"><Empty>It may belong to a property that isn’t selected or isn’t assigned to you.</Empty></div>
      </Page>
    );
  }
  const tab = params.get("tab") === "inspections" ? "inspections" : "repairs";
  const open = ws.tickets.filter((t) => !isClosed(t)), closed = ws.tickets.filter(isClosed);
  const views = { active: open, urgent: open.filter(isUrgent), unassigned: open.filter((t) => !t.vendor_name), closed };
  const row = (t) => {
    const s = ticketStep(t, now);
    return <Row key={t.id} bar={s.severity < 2 ? SEVERITY[s.severity].color : undefined} onClick={() => go(`/manager/maintenance/${t.id}`)} title={t.title}
      sub={`${isClosed(t) ? "" : `${s.label} · `}${placeOf(t.unit)}`} right={<span className="mw-wide-only"><Tag>{t.vendor_name || "No vendor"}</Tag></span>}
      tag={s.tag === "No vendor" ? null : s.tag} tagColor={SEVERITY[s.severity].color}/>;
  };
  return (
    <Page title="Maintenance" sub={tab === "repairs" ? `${open.length} open ${open.length === 1 ? "repair" : "repairs"}` : "Move-in and move-out inspections"}>
      <Tabs label="Maintenance sections" active={tab} onChange={(k) => setParams(k === "repairs" ? {} : { tab: k })}
        tabs={[{ key: "repairs", label: "Repairs", count: open.length }, { key: "inspections", label: "Inspections", count: ws.inspections.filter((i) => i.status === "awaiting_tenant").length }]}/>
      {tab === "inspections" ? <Inspections/> : (
        <>
          <Chips label="Filter repairs" active={view} onChange={setView} options={[
            { key: "active", label: "Open", count: open.length }, { key: "urgent", label: "Urgent", count: views.urgent.length },
            { key: "unassigned", label: "No vendor", count: views.unassigned.length }, { key: "closed", label: "Resolved", count: closed.length },
          ]}/>
          {views[view].length === 0 ? <div className="mw-card"><Empty>{errors.tickets ? "Repairs didn’t load." : view === "active" ? "No open repairs." : "Nothing in this view."}</Empty></div>
            : view === "closed" ? <Card label="Resolved repairs">{closed.map(row)}</Card>
            : GROUPS.map(([severity, label]) => {
              const list = views[view].filter((t) => ticketStep(t, now).severity === severity);
              return list.length > 0 && <Card key={severity} title={label} count={list.length}>{list.map(row)}</Card>;
            })}
        </>
      )}
    </Page>
  );
}
