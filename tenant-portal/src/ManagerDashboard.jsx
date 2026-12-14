/**
 * Manager Home: the operations command center. It answers one question first: what needs me, in what order?
 * Every line comes from a live record and opens the place where it gets done. Sections with nothing in them collapse
 * into one quiet line instead of taking up a card.
 */
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { DARK as C } from "./lib/tokens";
import { useManagerData } from "./lib/managerData";
import { APPROVAL_KIND, LEASING_STAGES, QUEUE_KINDS, approvalTurn, daysUntil, dueLabel, fmtDay, fmtTime, money, monthName, placeOf, prospectStep, vacancies, waitLabel } from "./lib/managerWorkspace";
import { Card, Icon, Page, Row, SEVERITY, Skeleton, Tag } from "./ui/manager";
import { GhostBtn, PrimaryBtn } from "./ui/Button";

const KIND_ICON = { maintenance: "maintenance", message: "message", rent: "rent", approval: "approval", leasing: "leasing", lease: "lease", insurance: "insurance" };
const TOP = 8;
const things = (n) => `${n} ${n === 1 ? "thing" : "things"}`;

function headline(queue, failed) {
  const [urgent, today] = [0, 1].map((s) => queue.filter((i) => i.severity === s).length);
  if (urgent) return `${things(urgent)} can’t wait${today ? `, and ${today} more for today` : ""}`;
  if (today) return `${things(today)} to do today`;
  if (failed) return "Some information didn’t load";
  return queue.length ? "Nothing urgent today" : "You’re all caught up";
}

function Summary({ s, errors, openCount, now, go }) {
  const leasesOk = !errors.units && !errors.tenants, rentOk = leasesOk && !errors.payments;
  return (
    <div className="mw-sum" role="group" aria-label="Portfolio summary">
      <button type="button" onClick={() => go("/manager/portfolio")}>
        <span>Occupancy</span><b>{leasesOk && s.occupancyPct != null ? `${s.occupancyPct}%` : "—"}</b><small>{s.occupied} of {s.units} units</small>
      </button>
      <button type="button" onClick={() => go("/manager/leasing")}>
        <span>Vacant</span><b>{leasesOk ? s.vacant : "—"}</b><small>{s.vacant === 0 ? "Fully leased" : s.vacant === 1 ? "unit to fill" : "units to fill"}</small>
      </button>
      <button type="button" onClick={() => go("/manager/rent")}>
        <span>Rent received for {monthName(now)}</span>
        <b>{rentOk ? money(s.collected) : "—"}</b>
        {rentOk && s.expected > 0 && <div className="mw-meter" aria-hidden="true"><i style={{ width: `${s.collectedPct}%` }}/><i style={{ width: `${(s.processing / s.expected) * 100}%` }}/></div>}
        <small>{!rentOk ? "Payments didn’t load" : s.expected > 0 ? `${s.collectedPct}% of ${money(s.expected)} rent on file${s.processing ? `, ${money(s.processing)} processing` : ""}${s.noRentOnFile ? `, ${s.noRentOnFile} without rent on file` : ""}` : "No rent on file"}</small>
      </button>
      <button type="button" onClick={() => document.getElementById("attention")?.scrollIntoView({ behavior: "smooth" })}>
        <span>Open exceptions</span><b>{openCount}</b><small>{s.rentExceptions > 0 ? `${s.rentExceptions} about rent` : "across your properties"}</small>
      </button>
    </div>
  );
}

function Queue({ queue, go, failed }) {
  const [kind, setKind] = useState("all");
  const [all, setAll] = useState(false);
  const counts = {};
  for (const i of queue) counts[i.kind] = (counts[i.kind] || 0) + 1;
  const active = counts[kind] ? kind : "all";   // the last item of a kind was just finished: show everything again
  const list = active === "all" ? queue : queue.filter((i) => i.kind === active);
  const shown = all ? list : list.slice(0, TOP);
  return (
    <section id="attention" className="mw-card mw-queue" aria-labelledby="attention-title">
      <div className="mw-card-head"><h2 id="attention-title">Needs your attention<span className="mw-count">{queue.length || ""}</span></h2></div>
      {queue.length === 0 ? (
        <div className="mw-done"><Icon name="check" size={28} color={failed ? C.amber : C.green}/><h3>{failed ? "Nothing to show yet" : "All caught up"}</h3><p>{failed ? "Part of the workspace didn’t load, so this list may be incomplete." : "No open items in the properties shown."}</p></div>
      ) : (
        <>
          {Object.keys(counts).length > 1 && (
            <div className="mw-chips" role="group" aria-label="Filter by type">
              <button type="button" aria-pressed={active === "all"} onClick={() => setKind("all")}>All</button>
              {Object.keys(QUEUE_KINDS).filter((k) => counts[k]).map((k) => <button key={k} type="button" aria-pressed={active === k} onClick={() => setKind(k)}>{QUEUE_KINDS[k]}<span>{counts[k]}</span></button>)}
            </div>
          )}
          {shown.map((i, n) => (
            <div key={i.id} style={n && shown[n - 1].severity === i.severity ? { borderTop: `1px solid ${C.border}` } : undefined}>
              {(n === 0 || shown[n - 1].severity !== i.severity) && <h3 className="mw-group" style={{ color: SEVERITY[i.severity].color }}>{SEVERITY[i.severity].label}</h3>}
              <Row bar={i.severity < 2 ? SEVERITY[i.severity].color : undefined} onClick={() => go(i.action.to)}
                lead={<span className="mw-kind"><Icon name={KIND_ICON[i.kind]} size={17}/></span>}
                title={i.title} sub={i.detail} tag={i.tag} tagColor={SEVERITY[i.severity].color} right={null}/>
            </div>
          ))}
          {list.length > TOP && <button type="button" className="mw-showall" aria-expanded={all} onClick={() => setAll((a) => !a)}>{all ? "Show fewer" : `Show ${list.length - TOP} more`}</button>}
        </>
      )}
    </section>
  );
}

function ComingUp({ agenda, go }) {
  return (
    <Card title="Coming up" count={agenda.length}>
      {agenda.slice(0, 6).map((a) => (
        <Row key={a.id} onClick={() => go(a.to)} title={a.title} sub={a.detail}
          lead={<span className="mw-when"><b style={a.days < 0 ? { color: C.amber } : undefined}>{a.days < 0 ? "Overdue" : a.days <= 1 ? dueLabel(a.days) : fmtDay(a.at)}</b>{a.time || (a.days < 0 ? fmtDay(a.at) : a.days > 1 ? dueLabel(a.days) : "")}</span>}/>
      ))}
    </Card>
  );
}

function WithOwner({ approvals, now, go }) {
  return (
    <Card title="Waiting on the owner" count={approvals.length} link="All requests" onLink={() => go("/manager/tasks?tab=approvals")}>
      {approvals.slice(0, 4).map((a) => {
        const due = daysUntil(a.due_date, now);
        return <Row key={a.id} onClick={() => go(`/manager/tasks?tab=approvals&request=${a.id}`)} title={a.title}
          sub={`${APPROVAL_KIND[a.kind] || a.kind} · sent ${waitLabel(a.created_at, now)} ago${due != null ? ` · needed ${fmtDay(a.due_date)}` : ""}`}
          right={a.amount_cents ? <span className="mw-num">{money(a.amount_cents)}</span> : null}/>;
      })}
    </Card>
  );
}

function Leasing({ ws, errors, now, go }) {
  const empty = vacancies(ws), live = ws.prospects.filter((p) => !["vacancy", "move_in"].includes(p.stage));
  const next = live.filter((p) => p.stage === "showing_scheduled" && new Date(p.showing_at) >= now).sort((a, b) => new Date(a.showing_at) - new Date(b.showing_at))[0];
  const stalled = live.filter((p) => prospectStep(p, now).stalled).length;
  const stages = LEASING_STAGES.map(([k, label]) => [label, live.filter((p) => p.stage === k).length]).filter(([, n]) => n);
  return (
    <Card title="Leasing" link="Open leasing" onLink={() => go("/manager/leasing")}>
      {stages.length > 0 && <div className="mw-funnel">{stages.map(([label, n]) => <Tag key={label}>{label} {n}</Tag>)}{stalled > 0 && <Tag color={C.amber}>{stalled} stalled</Tag>}</div>}
      {next && <Row onClick={() => go(`/manager/leasing?lead=${next.id}`)} title={`Next showing: ${next.prospect_name}`} sub={`${fmtDay(next.showing_at, { weekday: "short", month: "short", day: "numeric" })} at ${fmtTime(next.showing_at)}${next.unit ? ` · ${placeOf(next.unit)}` : ""}`}/>}
      {empty.slice(0, 4).map((v) => <Row key={v.unit.id} onClick={() => go(`/manager/leasing?unit=${v.unit.id}`)} title={placeOf(v.unit)} sub={errors.prospects ? "Prospects didn’t load" : v.prospects.length ? `${v.prospects.length} active ${v.prospects.length === 1 ? "prospect" : "prospects"}` : "No active prospects"} tag="Vacant" tagColor={v.prospects.length ? C.textSub : C.amber}/>)}
    </Card>
  );
}

export default function ManagerDashboard() {
  const go = useNavigate();
  const { user, ws, queue, agenda, summary, errors, now, loading, scopeName, options } = useManagerData();
  const hour = now.getHours();
  const sub = `${now.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })} · ${scopeName}`;

  if (loading) return <Page wide title="Home" sub=" "><Skeleton rows={6}/></Page>;
  if (!options.length && !errors.properties) return (
    <Page wide title={`Welcome${user?.firstName ? `, ${user.firstName}` : ""}`}><div className="mw-card mw-done"><h3>No properties assigned yet</h3><p>The owner assigns properties to you in their settings. They’ll appear here as soon as that’s done.</p></div></Page>
  );

  const failed = Object.keys(errors).length > 0;
  const withOwner = ws.approvals.filter((a) => approvalTurn(a) === "owner");
  const hasLeasing = vacancies(ws).length > 0 || ws.prospects.some((p) => !["vacancy", "move_in"].includes(p.stage));
  // What collapsed: said once, quietly, and only about things that really loaded.
  const quiet = [
    !agenda.length && !errors.tickets && !errors.prospects && !errors.approvals && !errors.inspections && "nothing dated in the next two weeks",
    !withOwner.length && !errors.approvals && "no requests waiting on the owner",
    !hasLeasing && !errors.prospects && !errors.units && !errors.tenants && "no vacancies or active prospects",
  ].filter(Boolean).join(", ");

  return (
    <Page wide title={headline(queue, failed)}
      sub={`Good ${hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening"}${user?.firstName ? `, ${user.firstName}` : ""}. ${sub}`}
      actions={<>
        <GhostBtn small onClick={() => go("/manager/portfolio?tab=tenants")}>Find a tenant</GhostBtn>
        <GhostBtn small onClick={() => go("/manager/inbox")}>Message a tenant</GhostBtn>
        <PrimaryBtn small onClick={() => go("/manager/tasks?tab=approvals&new=1")}>Ask the owner</PrimaryBtn>
      </>}>
      <Summary s={summary} errors={errors} openCount={queue.length} now={now} go={go}/>
      <div className="mw-home">
        <Queue queue={queue} go={go} failed={failed}/>
        <div className="mw-rail">
          {agenda.length > 0 && <ComingUp agenda={agenda} go={go}/>}
          {withOwner.length > 0 && <WithOwner approvals={withOwner} now={now} go={go}/>}
          {hasLeasing && <Leasing ws={ws} errors={errors} now={now} go={go}/>}
          {quiet && <p className="mw-clear"><Icon name="check" size={16} color={C.green}/><span>{quiet[0].toUpperCase() + quiet.slice(1)}.</span></p>}
        </div>
      </div>
    </Page>
  );
}
