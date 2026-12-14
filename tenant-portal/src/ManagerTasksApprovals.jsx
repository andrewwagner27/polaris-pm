/**
 * Tasks & Approvals. My tasks: the manager's full worklist, built from live records, so a task is finished by doing
 * the work rather than by ticking a box. Owner approvals: requests to the owner, whose turn it is, and their history.
 */
import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { supabase } from "./supabase";
import { DARK as C } from "./lib/tokens";
import { useManagerData } from "./lib/managerData";
import { APPROVAL_KIND, DAY, approvalTurn, daysUntil, dueLabel, fmtDay, isClosed, money, placeOf, waitLabel } from "./lib/managerWorkspace";
import { Card, Empty, Facts, Page, Row, SEVERITY, Skeleton, Tabs, Tag } from "./ui/manager";
import { GhostBtn, PrimaryBtn } from "./ui/Button";

const STATUS = { pending: ["With the owner", C.amber], info_requested: ["Owner has a question", C.red], approved: ["Approved", C.green], declined: ["Declined", C.red], resolved: ["Closed", C.textSub] };
const when = (iso) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

function Tasks() {
  const go = useNavigate();
  const { queue, agenda, ws, now, errors } = useManagerData();
  const recent = (iso) => iso && now - new Date(iso) < 14 * DAY;
  const done = [
    ...ws.tickets.filter((t) => isClosed(t) && recent(t.resolved_at)).map((t) => ({ id: t.id, at: t.resolved_at, title: t.title, sub: placeOf(t.unit), to: `/manager/maintenance/${t.id}`, tag: "Resolved" })),
    ...ws.approvals.filter((a) => ["approved", "declined", "resolved"].includes(a.status) && recent(a.resolved_at)).map((a) => ({ id: a.id, at: a.resolved_at, title: a.title, sub: a.property.name, to: `/manager/tasks?tab=approvals&request=${a.id}`, tag: STATUS[a.status][0] })),
  ].sort((a, b) => new Date(b.at) - new Date(a.at));
  return (
    <div className="mw-split">
      <div>
        {queue.length === 0 && <div className="mw-card"><Empty>{Object.keys(errors).length ? "Part of your worklist didn’t load." : "Nothing on your list."}</Empty></div>}
        {[0, 1, 2].map((sev) => {
          const list = queue.filter((i) => i.severity === sev);
          return list.length > 0 && (
            <Card key={sev} title={SEVERITY[sev].label} count={list.length}>
              {list.map((i) => <Row key={i.id} bar={sev < 2 ? SEVERITY[sev].color : undefined} onClick={() => go(i.action.to)} title={i.title} sub={i.detail} tag={i.tag} tagColor={SEVERITY[sev].color}/>)}
            </Card>
          );
        })}
      </div>
      <div>
        {agenda.length > 0 && (
          <Card title="Deadlines and visits" count={agenda.length}>
            {agenda.map((a) => <Row key={a.id} onClick={() => go(a.to)} title={a.title} sub={a.detail} tag={a.days < 0 ? "Overdue" : a.days <= 1 ? dueLabel(a.days) : fmtDay(a.at)} tagColor={a.days < 0 ? C.amber : C.textSub}/>)}
          </Card>
        )}
        {done.length > 0 && <Card title="Finished in the last two weeks" count={done.length}>{done.slice(0, 10).map((d) => <Row key={d.id} onClick={() => go(d.to)} title={d.title} sub={`${d.sub} · ${fmtDay(d.at)}`} tag={d.tag}/>)}</Card>}
      </div>
    </div>
  );
}

function NewRequest({ onDone }) {
  const [params] = useSearchParams();
  const { user, options, scope, ws, reload } = useManagerData();
  const ticket = ws.tickets.find((t) => t.id === params.get("ticket"));
  const [form, setForm] = useState({
    kind: APPROVAL_KIND[params.get("kind")] ? params.get("kind") : "maintenance_spend", title: ticket?.title || "", description: ticket?.description || "", recommendation: "",
    amount: ticket?.quote_amount ? String(ticket.quote_amount) : "", due_date: "",
    property_id: ticket?.unit.property_id || (scope.length === 1 ? scope[0] : options.length === 1 ? options[0].id : ""),
  });
  const [state, setState] = useState({});
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  async function submit(e) {
    e.preventDefault();
    if (!user) return;
    setState({ saving: true });
    const { error } = await supabase.from("manager_approval_requests").insert({
      submitted_by: user.id, property_id: form.property_id, kind: form.kind, title: form.title.trim(),
      description: form.description.trim() || null, recommendation: form.recommendation.trim() || null,
      amount_cents: form.amount ? Math.round(parseFloat(form.amount) * 100) : null, due_date: form.due_date || null,
      maintenance_request_id: ticket?.id || null, tenant_id: ticket?.tenant_id || null,
    });
    if (error) { setState({ error: user.isOwner ? "Only a property manager can send requests to the owner." : "The request wasn’t sent. Try again." }); return; }
    await reload("approvals");
    onDone();
  }

  return (
    <Card title="Ask the owner">
      <form className="mw-form" onSubmit={submit}>
        <div className="mw-two">
          <label>Kind of decision<select value={form.kind} onChange={set("kind")}>{Object.entries(APPROVAL_KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label>Property
            <select required value={form.property_id} onChange={set("property_id")} disabled={!!ticket}>
              <option value="">Choose a property</option>
              {options.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
        </div>
        <label>What needs approval<input required value={form.title} onChange={set("title")}/></label>
        <div className="mw-two">
          <label>Amount in dollars (optional)<input type="number" min="0" step="0.01" value={form.amount} onChange={set("amount")}/></label>
          <label>Needed by (optional)<input type="date" value={form.due_date} onChange={set("due_date")}/></label>
        </div>
        <label>Background<textarea rows={3} value={form.description} onChange={set("description")}/></label>
        <label>Your recommendation<textarea rows={2} value={form.recommendation} onChange={set("recommendation")}/></label>
        {state.error && <p className="mw-error" role="alert">{state.error}</p>}
        <div className="mw-actions"><PrimaryBtn type="submit" disabled={state.saving}>{state.saving ? "Sending…" : "Send to owner"}</PrimaryBtn><GhostBtn onClick={onDone}>Cancel</GhostBtn></div>
      </form>
    </Card>
  );
}

function Request({ a, onClose }) {
  const go = useNavigate();
  const { ws, now, reload } = useManagerData();
  const [text, setText] = useState("");
  const [state, setState] = useState({});
  const ticket = ws.tickets.find((t) => t.id === a.maintenance_request_id);
  const [label, color] = STATUS[a.status] || [a.status, C.textSub], turn = approvalTurn(a), asking = a.status === "info_requested";

  async function answer(e) {
    e.preventDefault();
    if (!text.trim()) return;
    setState({ saving: true });
    const { data, error } = await supabase.from("manager_approval_requests")
      .update({ manager_response: text.trim(), manager_responded_at: new Date().toISOString() }).eq("id", a.id).select("id");
    if (error || !data?.length) { setState({ error: "Your answer wasn’t sent. Try again." }); return; }
    setText(""); setState({});
    await reload("approvals");
  }

  // History from the request's own timestamps. Every status change is also in the owner's append-only audit log.
  const history = [
    [a.created_at, "You sent the request"],
    (asking || a.manager_response) && [null, `Owner asked for more information${asking && a.resolution_note ? `: “${a.resolution_note}”` : ""}`],
    a.manager_response && [a.manager_responded_at, `You answered: “${a.manager_response}”`],
    a.resolved_at && !asking && [a.resolved_at, `Owner ${a.status === "resolved" ? "closed the request" : a.status}${a.resolution_note ? `: “${a.resolution_note}”` : ""}`],
  ].filter(Boolean);
  return (
    <Card title={a.title} link="Close" onLink={onClose}>
      <div className="mw-pad"><Tag color={color}>{turn === "owner" && asking ? "Answered, with the owner" : label}</Tag></div>
      <Facts items={[
        ["Kind", APPROVAL_KIND[a.kind] || a.kind], ["Property", a.property.name], ["Amount", a.amount_cents && money(a.amount_cents)],
        ["Needed by", a.due_date && `${fmtDay(a.due_date)} (${dueLabel(daysUntil(a.due_date, now)).toLowerCase()})`], ["Background", a.description], ["Your recommendation", a.recommendation],
      ]}/>
      {turn === "manager" && (
        <form className="mw-form" onSubmit={answer}>
          <label>{a.resolution_note ? `The owner asks: “${a.resolution_note}”` : "The owner asked for more information"}<textarea rows={3} value={text} onChange={(e) => setText(e.target.value)}/></label>
          {state.error && <p className="mw-error" role="alert">{state.error}</p>}
          <div><PrimaryBtn type="submit" disabled={state.saving || !text.trim()}>{state.saving ? "Sending…" : "Send answer"}</PrimaryBtn></div>
        </form>
      )}
      {ticket && <Row onClick={() => go(`/manager/maintenance/${ticket.id}`)} title={`Repair: ${ticket.title}`} sub={placeOf(ticket.unit)}/>}
      <h3 className="mw-group">History</h3>
      {history.map(([at, what]) => <Row key={what} title={<span style={{ fontWeight: 400, whiteSpace: "normal" }}>{what}</span>} sub={at ? when(at) : null}/>)}
    </Card>
  );
}

export default function ManagerTasksApprovals() {
  const [params, setParams] = useSearchParams();
  const { ws, queue, loading, now, errors } = useManagerData();
  if (loading) return <Page title="Tasks & Approvals"><Skeleton/></Page>;
  const tab = params.get("tab") === "approvals" ? "approvals" : "tasks", creating = params.get("new") === "1";
  const open = ws.approvals.find((a) => a.id === params.get("request"));
  const of = (turn) => ws.approvals.filter((a) => approvalTurn(a) === turn);
  const groups = [["manager", "Needs your answer"], ["owner", "Waiting on the owner"], ["decided", "Decided"], ["closed", "Closed"]].map(([k, title]) => [k, title, of(k)]);
  const back = () => setParams({ tab: "approvals" });
  return (
    <Page title="Tasks & Approvals" sub={tab === "tasks" ? "Your worklist. Items clear by themselves when the work is done." : "Decisions that need the owner."}
      actions={!creating && <PrimaryBtn small onClick={() => setParams({ tab: "approvals", new: "1" })}>Ask the owner</PrimaryBtn>}>
      <Tabs label="Tasks and approvals" active={tab} onChange={(k) => setParams(k === "tasks" ? {} : { tab: k })}
        tabs={[{ key: "tasks", label: "My tasks", count: queue.length }, { key: "approvals", label: "Owner approvals", count: of("manager").length + of("owner").length }]}/>
      {tab === "tasks" ? <Tasks/> : creating ? <NewRequest onDone={back}/> : (
        <div className={open ? "mw-split" : undefined}>
          {open && <Request key={open.id} a={open} onClose={back}/>}
          <div>
            {ws.approvals.length === 0 && <div className="mw-card"><Empty>{errors.approvals ? "Requests didn’t load." : "No requests yet. Use “Ask the owner” for spending, renewals, concessions and payment plans."}</Empty></div>}
            {groups.map(([k, title, list]) => list.length > 0 && (
              <Card key={k} title={title} count={list.length}>
                {list.map((a) => (
                  <Row key={a.id} selected={a.id === open?.id} onClick={() => setParams({ tab: "approvals", request: a.id })} title={a.title}
                    sub={`${APPROVAL_KIND[a.kind] || a.kind} · ${a.property.name} · sent ${waitLabel(a.created_at, now)} ago`}
                    right={a.amount_cents ? <span className="mw-num">{money(a.amount_cents)}</span> : null}
                    tag={k === "decided" ? STATUS[a.status][0] : a.due_date && k !== "closed" ? `By ${fmtDay(a.due_date)}` : null}
                    tagColor={k === "decided" ? STATUS[a.status][1] : a.due_date && daysUntil(a.due_date, now) < 0 ? C.red : C.textSub}/>
                ))}
              </Card>
            ))}
          </div>
        </div>
      )}
    </Page>
  );
}
