/**
 * Leasing, vacancy first: which units are empty, who could fill them, and who needs a follow-up.
 * Reads leasing_pipeline (filled by the ShowMojo integration and the owner's Leasing page).
 */
import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { supabase } from "./supabase";
import { DARK as C } from "./lib/tokens";
import { useManagerData } from "./lib/managerData";
import { LEASING_STAGES, fmtDay, fmtTime, money, placeOf, prospectStep, stageLabel, vacancies, waitLabel } from "./lib/managerWorkspace";
import { Card, Chips, Empty, Facts, Page, Row, SEVERITY, Skeleton } from "./ui/manager";
import { GhostBtn, PrimaryBtn } from "./ui/Button";

const count = (n, one) => `${n} ${n === 1 ? one : `${one}s`}`;

function Lead({ lead, onClose }) {
  const { now, reload } = useManagerData();
  const [form, setForm] = useState({ stage: lead.stage, notes: lead.notes || "" });
  const [state, setState] = useState({});
  const step = prospectStep(lead, now);
  const set = (k) => (e) => { setForm((f) => ({ ...f, [k]: e.target.value })); setState({}); };

  async function save(e) {
    e.preventDefault();
    setState({ saving: true });
    const { data, error } = await supabase.from("leasing_pipeline").update({ stage: form.stage, notes: form.notes || null }).eq("id", lead.id).select("id");
    if (error || !data?.length) { setState({ error: "The update wasn’t saved. Try again." }); return; }
    await reload("prospects");
    setState({ saved: true });
  }

  return (
    <Page title={lead.prospect_name} sub={`${lead.unit ? placeOf(lead.unit) : "No unit matched"} · added ${waitLabel(lead.created_at, now)} ago`}
      actions={<GhostBtn small onClick={onClose}>All leasing</GhostBtn>}>
      <div className="mw-split">
        <div>
          <Card title="Next step"><p className="mw-prose" style={{ color: SEVERITY[step.severity].color, fontWeight: 500 }}>{step.label}</p></Card>
          <Card title="Contact">
            <Facts items={[
              ["Phone", lead.phone && <a href={`tel:${lead.phone}`} style={{ color: C.action }}>{lead.phone}</a>],
              ["Email", lead.email && <a href={`mailto:${lead.email}`} style={{ color: C.action }}>{lead.email}</a>],
              ["Showing", lead.showing_at && `${fmtDay(lead.showing_at)}, ${fmtTime(lead.showing_at)}`],
              ["Applied", lead.applied_at && fmtDay(lead.applied_at)],
              ["Last activity", `${waitLabel(lead.updated_at || lead.created_at, now)} ago`],
            ]}/>
          </Card>
        </div>
        <Card title="Update">
          {lead.unit ? (
            <form className="mw-form" onSubmit={save}>
              <label>Stage
                <select value={form.stage} onChange={set("stage")}>
                  {lead.stage === "vacancy" && <option value="vacancy">Vacancy</option>}
                  {LEASING_STAGES.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </label>
              <label>Notes<textarea rows={5} value={form.notes} onChange={set("notes")}/></label>
              {state.error && <p className="mw-error" role="alert">{state.error}</p>}
              {state.saved && <p className="mw-ok" role="status">Update saved</p>}
              <PrimaryBtn type="submit" disabled={state.saving}>{state.saving ? "Saving…" : "Save update"}</PrimaryBtn>
            </form>
          ) : <p className="mw-prose">The owner needs to match this lead to a unit before you can update it.</p>}
        </Card>
      </div>
    </Page>
  );
}

export default function ManagerLeasing() {
  const go = useNavigate();
  const [params, setParams] = useSearchParams();
  const { ws, loading, now, errors } = useManagerData();
  const [stage, setStage] = useState("all");
  if (loading) return <Page title="Leasing"><Skeleton/></Page>;

  const lead = ws.prospects.find((p) => p.id === params.get("lead"));
  if (lead) return <Lead key={lead.id} lead={lead} onClose={() => setParams({})}/>;

  const unitId = params.get("unit");
  const empty = vacancies(ws);
  const live = ws.prospects.filter((p) => p.stage !== "vacancy" && (!unitId || p.unit_id === unitId));
  const follow = live.filter((p) => prospectStep(p, now).severity < 3)
    .sort((a, b) => prospectStep(a, now).severity - prospectStep(b, now).severity);
  const shown = stage === "all" ? live : live.filter((p) => p.stage === stage);
  const row = (p) => {
    const s = prospectStep(p, now), due = s.severity < 3;
    return <Row key={p.id} onClick={() => setParams({ lead: p.id })} title={p.prospect_name}
      sub={`${due ? `${s.label} · ` : ""}${p.unit ? placeOf(p.unit) : "No unit matched"}`}
      tag={due ? s.tag : stageLabel(p.stage)} tagColor={due ? SEVERITY[s.severity].color : C.textSub}/>;
  };
  const stages = LEASING_STAGES.map(([key, label]) => ({ key, label, count: live.filter((p) => p.stage === key).length })).filter((o) => o.count);

  return (
    <Page title="Leasing"
      sub={[count(empty.length, "vacant unit"), !errors.prospects && count(live.filter((p) => p.stage !== "move_in").length, "active prospect")].filter(Boolean).join(", ")}
      actions={unitId && <GhostBtn small onClick={() => setParams({})}>Show all units</GhostBtn>}>
      <Card title="Vacant units" count={empty.length}>
        {empty.length === 0 && <Empty>Every unit is occupied.</Empty>}
        {empty.filter((v) => !unitId || v.unit.id === unitId).map(({ unit, prospects }) => {
          const next = prospects.filter((p) => p.stage === "showing_scheduled" && new Date(p.showing_at) >= now)
            .sort((a, b) => new Date(a.showing_at) - new Date(b.showing_at))[0];
          return <Row key={unit.id} title={placeOf(unit)}
            onClick={() => (unitId ? go(`/manager/portfolio?property=${unit.property_id}`) : setParams({ unit: unit.id }))}
            sub={[unit.bedrooms && `${unit.bedrooms} bed`, Number(unit.rent_amount) > 0 && `${money(Math.round(unit.rent_amount * 100))} a month`, next && `showing ${fmtDay(next.showing_at)} at ${fmtTime(next.showing_at)}`].filter(Boolean).join(" · ")}
            tag={errors.prospects ? null : prospects.length ? count(prospects.length, "prospect") : "No prospects"} tagColor={prospects.length ? C.textSub : C.amber}/>;
        })}
      </Card>
      {follow.length > 0 && <Card title="Follow up" count={follow.length}>{follow.map(row)}</Card>}
      {!errors.prospects && (
        <Card title="Pipeline" count={live.length}>
          {live.length === 0 ? <Empty>No prospects yet. New leads appear here when the owner adds them or ShowMojo sends them.</Empty> : (
            <>
              <div className="mw-pad" style={{ paddingBottom: 0 }}><Chips label="Filter by stage" active={stage} onChange={setStage} options={[{ key: "all", label: "All" }, ...stages]}/></div>
              {shown.map(row)}
              {shown.length === 0 && <Empty>No one is at this stage.</Empty>}
            </>
          )}
        </Card>
      )}
    </Page>
  );
}
