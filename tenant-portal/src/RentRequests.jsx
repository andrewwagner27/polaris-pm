import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Search } from "lucide-react";
import { supabase } from "./supabase";
import { GhostBtn } from "./ui/Button";
import { fmtCents, todayNY } from "./lib/accounting";
import { REQUEST_STATUS, SORTS, addMonths, fetchRequests, filterRequests, focusMonth, matchesStatus, monthLabel, rentBreakdown, requestTotals, unitsWithoutRent } from "./lib/rentRequests";
import { usePageState, pageEpoch, peekPageState, writePageState } from "./lib/pageState";
import { C } from "./lib/landlordTheme";
import { displayName } from "./lib/tenantDisplay";
import { Dot, PageSelect } from "./ReportTable";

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

export default function RentRequests({ scope, tenants, units, payments, leaseByTenant, schedules, tenantId, toolbar, onRecordPayment }) {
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

  // Month, search, type and sort sit on the page's tab row.
  const tools = (
    <>
      <PageSelect aria-label="Month" value={month} onChange={(e) => setMonth(e.target.value)}>
        <option value="all">All months</option>
        {months.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
      </PageSelect>
      <label className="pg-search" style={{ width:200 }}><Search size={15} aria-hidden="true"/><input type="search" aria-label="Search unit or tenant" placeholder="Unit or tenant" value={search} onChange={(e) => setSearch(e.target.value)}/></label>
      {categories.length > 1 && (
        <PageSelect aria-label="Type" value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="all">All types</option>
          {categories.map((c) => <option key={c} value={c}>{c}</option>)}
        </PageSelect>
      )}
      <PageSelect aria-label="Sort by" value={sort} onChange={(e) => setSort(e.target.value)}>
        {Object.entries(SORTS).map(([k, s]) => <option key={k} value={k}>Sort: {s.label}</option>)}
      </PageSelect>
    </>
  );

  return (
    <div>
      {toolbar && createPortal(tools, toolbar)}
      {missing.length > 0 && (
        <div role="status" className="pg-alert" style={{ marginBottom:8 }}>
          <Dot tone="amber"/><span>No {monthLabel(month)} rent request for {missing.length === 1 ? "Unit" : "Units"} {missing.join(", ")}. Check Scheduled charges.</span>
        </div>
      )}
      {earlier.length > 0 && (
        <div role="status" className="pg-alert" style={{ marginBottom:8 }}>
          <Dot tone="red"/><span>{fmtCents(requestTotals(earlier).open)} is past due from earlier months.</span>
          <button type="button" className="pg-link" onClick={() => { setMonth("all"); setStatus("past_due"); setCategory("all"); setSearch(""); }}>Show past due →</button>
        </div>
      )}

      <div style={{ display:"flex",alignItems:"center",justifyContent:"space-between",gap:"10px 22px",flexWrap:"wrap",marginBottom:12 }}>
        <div style={{ display:"flex",gap:"4px 8px",flexWrap:"wrap",fontSize:13.5,color:C.textSub,...money }}>
          <strong style={{ color:C.text,fontWeight:600 }}>{month === "all" ? "All months" : monthLabel(month)}</strong>
          <span>· {fmtCents(totals.requested)} requested</span>
          <span>· {fmtCents(totals.paid)} paid</span>
          {totals.processing > 0 && <span>· {fmtCents(totals.processing)} processing</span>}
          <span>· <strong style={{ color:C.text,fontWeight:600 }}>{fmtCents(totals.open)}</strong> remaining</span>
        </div>
        <div className="pg-seg" role="group" aria-label="Status">
          {STATUS_FILTERS.map(([k, label]) => (
            <button key={k} type="button" aria-pressed={status === k} onClick={() => setStatus(k)}>{label}<i>{inView.filter((r) => matchesStatus(r, k)).length}</i></button>
          ))}
        </div>
      </div>

      {shown.length === 0 ? (
        <div className="pg-card pg-empty">
          {filtered ? "No requests match these filters." : "No requests for this month."}
        </div>
      ) : (
        <div className="pg-card pg-stick"><div className="pg-tablewrap">
          <table className="pg-table cards">
            <thead><tr>
              <th>Unit / Tenant</th><th>Type</th><th>Due</th><th>Status</th><th className="r">Requested</th><th className="r">Balance</th><th aria-label="Actions"/>
            </tr></thead>
            <tbody>
              {shown.map((r) => {
                const s = REQUEST_STATUS[r.status];
                const breakdown = rentBreakdown(r, { schedules, tenants });
                return (
                  <tr key={r.id}>
                    <td data-label="Unit / Tenant" className="b lead"><div>{r.unitNumber ? `Unit ${r.unitNumber} · ` : ""}{r.members.map((t) => displayName(t.name)).join(" & ")}{breakdown && <span className="pg-sub">{breakdown}</span>}</div></td>
                    <td data-label="Type">{r.category}</td>
                    <td data-label="Due" style={{ whiteSpace:"nowrap" }}>{fmtDue(r.dueDate)}</td>
                    <td data-label="Status"><Dot tone={s.tone}>{s.label}</Dot></td>
                    <td data-label="Requested" className="r">{fmtCents(r.amountCents)}</td>
                    <td data-label="Balance" className="r b">{fmtCents(r.openCents)}</td>
                    <td data-label="" className="r">
                      {r.openCents > r.processingCents && <button type="button" className="pg-btn lift" aria-label={`Record payment for Unit ${r.unitNumber}`} onClick={() => onRecordPayment(r)}>Record payment</button>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div></div>
      )}
    </div>
  );
}
