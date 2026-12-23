import { useEffect, useMemo, useState } from "react";
import { supabase } from "./supabase";
import { GhostBtn, PrimaryBtn } from "./ui/Button";
import { fmtCents, todayNY } from "./lib/accounting";
import { REQUEST_STATUS, SORTS, addMonths, fetchRequests, filterRequests, focusMonth, matchesStatus, monthLabel, rentBreakdown, requestTotals, unitsWithoutRent } from "./lib/rentRequests";
import { usePageState, pageEpoch, peekPageState, writePageState } from "./lib/pageState";
import { C } from "./lib/landlordTheme";

const control = { minHeight:40,padding:"0 12px",fontSize:13,border:`1px solid ${C.border}`,borderRadius:8,background:C.surface,color:C.text,fontFamily:"var(--m-font)",colorScheme:C.scheme,maxWidth:"100%" };
const cell = { padding:"12px 16px",fontSize:13,color:C.textSub,borderBottom:`1px solid ${C.border}`,textAlign:"left" };
const head = { ...cell,fontSize:12,fontWeight:600,background:C.raised,whiteSpace:"nowrap" };
const money = { fontVariantNumeric:"tabular-nums" };
const fmtDue = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US",{ month:"short",day:"numeric",year:"numeric",timeZone:"UTC" });
const STATUS_FILTERS = [["all","All"],["unpaid","Unpaid"],["past_due","Past due"],["processing","Processing"],["paid","Paid"]];

// What each household has been asked to pay, month by month. `tenantId` is the page's tenant filter.
// The list from the last visit (or the background load) shows at once while a fresh one loads.
const keyFor = (scope) => `l.requests.${scope}`;
export async function preloadRequests(scope, d) {
  const born = pageEpoch();
  if (d?.balances?.mode !== "ledger" || peekPageState(keyFor(scope))) return;
  const requests = await fetchRequests(supabase, { tenants: d.tenants, units: d.units, payments: d.payments, leaseByTenant: d.balances.leaseByTenant, today: todayNY() });
  if (!peekPageState(keyFor(scope))) writePageState(keyFor(scope), { requests, error:"" }, born);
}

export default function RentRequests({ scope, tenants, units, payments, leaseByTenant, schedules, tenantId, onRecordPayment }) {
  const today = todayNY();
  const [state, setState] = usePageState(keyFor(scope), { requests:null, error:"" });
  const [attempt, setAttempt] = useState(0);
  const [month, setMonth] = useState(() => focusMonth(today));
  const [status, setStatus] = useState("all");
  const [category, setCategory] = useState("all");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState("unit");

  useEffect(() => {
    let live = true;
    fetchRequests(supabase, { tenants, units, payments, leaseByTenant, today })
      .then((requests) => { if (live) setState({ requests, error:"" }); })
      .catch((e) => { if (live) setState({ requests:null, error:e.message }); });
    return () => { live = false; };
  }, [tenants, units, payments, leaseByTenant, today, attempt, setState]);

  const { requests, error } = state;
  const months = useMemo(() => [...new Set([focusMonth(today), ...(requests || []).map((r) => r.month)])].sort().reverse(), [requests, today]);
  const categories = useMemo(() => [...new Set((requests || []).map((r) => r.category))].sort(), [requests]);

  if (error) return (
    <div role="alert" style={{ padding:20,fontSize:13,color:C.red }}>
      Requests couldn't load: {error} <GhostBtn small onClick={() => setAttempt((n) => n + 1)}>Retry</GhostBtn>
    </div>
  );
  if (!requests) return <div className="m-late" style={{ padding:40,textAlign:"center",color:C.textSub,fontSize:13 }}>Loading requests…</div>;

  const inView = filterRequests(requests, { month, category, tenantId, search });
  const shown = inView.filter((r) => matchesStatus(r, status)).sort(SORTS[sort].by);
  const totals = requestTotals(inView);
  // Charges are posted a month ahead, so a missing one only means something for this month and the next.
  const thisMonth = today.slice(0, 7);
  const checksSetup = month === thisMonth || month === addMonths(thisMonth, 1);
  const missing = checksSetup ? unitsWithoutRent(requests, { tenants, units, month }) : [];
  const earlier = month === "all" ? [] : filterRequests(requests, { tenantId }).filter((r) => r.status === "past_due" && r.month < month);
  const filtered = status !== "all" || category !== "all" || search.trim() !== "";

  return (
    <div>
      <div style={{ display:"flex",gap:10,flexWrap:"wrap",marginBottom:12 }}>
        <select aria-label="Month" value={month} onChange={(e) => setMonth(e.target.value)} style={control}>
          <option value="all">All months</option>
          {months.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
        </select>
        <input type="search" aria-label="Search unit or tenant" placeholder="Search unit or tenant" value={search} onChange={(e) => setSearch(e.target.value)} style={{ ...control,flex:"1 1 200px" }}/>
        {categories.length > 1 && (
          <select aria-label="Type" value={category} onChange={(e) => setCategory(e.target.value)} style={control}>
            <option value="all">All types</option>
            {categories.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        )}
        <select aria-label="Sort by" value={sort} onChange={(e) => setSort(e.target.value)} style={control}>
          {Object.entries(SORTS).map(([k, s]) => <option key={k} value={k}>Sort: {s.label}</option>)}
        </select>
      </div>

      <div className="m-scroll-x" style={{ display:"flex",gap:8,marginBottom:16,maxWidth:"100%" }}>
        {STATUS_FILTERS.map(([k, label]) => (
          <button key={k} type="button" className="f-pill" aria-pressed={status === k} onClick={() => setStatus(k)}
            style={{ padding:"5px 12px",fontSize:12,fontWeight:500,borderRadius:6,cursor:"pointer",fontFamily:"var(--m-font)",border:`1px solid ${status === k ? C.goldDim : C.border}`,background:status === k ? "rgba(201,169,110,0.12)" : "transparent",color:status === k ? C.gold : C.textSub }}>
            {label} {inView.filter((r) => matchesStatus(r, k)).length}
          </button>
        ))}
      </div>

      {missing.length > 0 && (
        <div role="status" style={{ border:`1px solid ${C.amber}`,borderRadius:10,padding:"10px 14px",marginBottom:12,fontSize:13,color:C.text }}>
          No {monthLabel(month)} rent request for {missing.length === 1 ? "Unit" : "Units"} {missing.join(", ")}. Check Scheduled charges.
        </div>
      )}
      {earlier.length > 0 && (
        <div role="status" style={{ border:`1px solid ${C.red}`,borderRadius:10,padding:"10px 14px",marginBottom:12,fontSize:13,color:C.text,display:"flex",gap:10,alignItems:"center",justifyContent:"space-between",flexWrap:"wrap" }}>
          <span>{fmtCents(requestTotals(earlier).open)} is past due from earlier months.</span>
          <GhostBtn small onClick={() => { setMonth("all"); setStatus("past_due"); setCategory("all"); setSearch(""); }}>Show past due</GhostBtn>
        </div>
      )}

      <div style={{ display:"flex",gap:"6px 22px",flexWrap:"wrap",marginBottom:12,fontSize:13,color:C.textSub }}>
        <span>{month === "all" ? "All months" : monthLabel(month)}: <strong style={{ ...money,color:C.text,fontWeight:600 }}>{fmtCents(totals.requested)}</strong> requested</span>
        <span><strong style={{ ...money,color:C.green,fontWeight:600 }}>{fmtCents(totals.paid)}</strong> paid</span>
        {totals.processing > 0 && <span><strong style={{ ...money,color:C.blue,fontWeight:600 }}>{fmtCents(totals.processing)}</strong> processing</span>}
        <span><strong style={{ ...money,color:C.text,fontWeight:600 }}>{fmtCents(totals.open)}</strong> still to pay</span>
      </div>

      {shown.length === 0 ? (
        <div style={{ textAlign:"center",padding:"40px 20px",color:C.textSub,fontSize:13 }}>
          {filtered ? "No requests match these filters." : "No requests for this month."}
        </div>
      ) : (
        <div style={{ background:C.surface,border:`1px solid ${C.border}`,borderRadius:10,overflow:"auto" }}>
          <table className="m-rtable" style={{ width:"100%",borderCollapse:"collapse" }}>
            <thead><tr>
              <th style={head}>Unit / Tenant</th><th style={head}>Type</th><th style={head}>Due</th><th style={head}>Status</th>
              <th style={{ ...head,textAlign:"right" }}>Requested</th><th style={{ ...head,textAlign:"right" }}>Balance</th><th style={head}>Actions</th>
            </tr></thead>
            <tbody>
              {shown.map((r) => {
                const s = REQUEST_STATUS[r.status];
                const breakdown = rentBreakdown(r, { schedules, tenants });
                return (
                  <tr key={r.id}>
                    <td data-label="Unit / Tenant" style={{ ...cell,color:C.text,fontWeight:500 }}>{r.unitNumber ? `Unit ${r.unitNumber} · ` : ""}{r.members.map((t) => t.name).join(" & ")}</td>
                    <td data-label="Type" style={cell}><div>{r.category}{breakdown && <div style={{ fontSize:12,marginTop:2 }}>{breakdown}</div>}</div></td>
                    <td data-label="Due" style={{ ...cell,whiteSpace:"nowrap" }}>{fmtDue(r.dueDate)}</td>
                    <td data-label="Status" style={{ ...cell,color:C[s.tone],fontWeight:600,whiteSpace:"nowrap" }}>{s.label}</td>
                    <td data-label="Requested" style={{ ...cell,...money,textAlign:"right" }}>{fmtCents(r.amountCents)}</td>
                    <td data-label="Balance" style={{ ...cell,...money,textAlign:"right",color:C.text,fontWeight:600 }}>{fmtCents(r.openCents)}</td>
                    <td data-label="" style={{ ...cell,textAlign:"right" }}>
                      {r.openCents > r.processingCents && <PrimaryBtn small ariaLabel={`Record payment for Unit ${r.unitNumber}`} onClick={() => onRecordPayment(r)}>Record payment</PrimaryBtn>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
