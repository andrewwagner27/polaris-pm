import { withPrivateRows } from "./lib/maintenanceColumns";
import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { AlarmClock, BookUser, CalendarClock, ChartNoAxesCombined, DoorOpen, FileSpreadsheet, Landmark, Scale, ShieldCheck, TableProperties, Wrench } from "lucide-react";
import { supabase } from "./supabase";
import { usePageState, usePageLoading, preloadPage } from "./lib/pageState";
import { registerPreload } from "./lib/preload";
import LandlordLayout from "./LandlordLayout";
import IncomeStatement from "./IncomeStatement";
import DelinquencyReport from "./DelinquencyReport";
import { CashFlowReport, DepositReport, ScheduleEReport } from "./BooksReports";
import { Dot, PageSelect, ReportTable, ReportView } from "./ReportTable";
import { A3_ENABLED } from "./lib/release";
import { BalanceSheet, TrialBalance } from "./FinancialPosition";
import { fetchLandlordBalances, effectiveStanding, pendingByObligation } from "./lib/tenantFinancials";
import { fetchUnfinished, lastUnfinished } from "./lib/portalStatus";
import { fmtCents, todayNY } from "./lib/accounting";
import { usePropertyScope, ALL } from "./lib/propertyScope";
import { byUnit, directoryRows, expiryRows, fmtDay, households, maintenanceReport, plural, vacancyReport } from "./lib/reports";
import { C } from "./lib/landlordTheme";
import { PAGE_CSS } from "./lib/landlordPage";

const REPORTS = [
  { id: "rentroll",    group: "Operations",  title: "Rent Roll",           sub: "Every unit, its tenant, rent and balance", icon: TableProperties },
  { id: "vacancy",     group: "Operations",  title: "Vacancy & Loss to Lease", sub: "Empty units and rent below the listed rate", icon: DoorOpen },
  { id: "expiry",      group: "Operations",  title: "Lease Expiration",    sub: "Leases ending in the next 180 days", icon: CalendarClock },
  { id: "maintenance", group: "Operations",  title: "Maintenance & CapEx Spend", sub: "Completed work by unit and trade", icon: Wrench },
  { id: "delinquency", group: "Financials",  title: "Delinquency & Aging", sub: "Who owes, and for how long", icon: AlarmClock },
  { id: "income",      group: "Financials",  title: "Income Statement",    sub: "Income and expenses, with comparison", icon: FileSpreadsheet },
  { id: "cashflow",    group: "Financials",  title: "Cash Flow & NOI",     sub: "Month by month, after operating costs", icon: ChartNoAxesCombined },
  { id: "balance",     group: "Financials",  title: "Balance Sheet",       sub: "Cash, deposits, amounts owed and equity", icon: Scale },
  { id: "trial",       group: "Financials",  title: "Trial Balance",       sub: "Every account’s debit and credit", icon: Scale },
  { id: "schedulee",   group: "Tax & owner", title: "Schedule E Tax Summary", sub: "Year totals by IRS line, for your CPA", icon: Landmark },
  { id: "deposits",    group: "Tax & owner", title: "Security Deposit Ledger", sub: "What you hold for each unit", icon: ShieldCheck },
  { id: "directory",   group: "Tax & owner", title: "Contact & Compliance Directory", sub: "Contacts, bank link and insurance", icon: BookUser },
].filter(r => A3_ENABLED || !["balance", "trial"].includes(r.id));
const GROUPS = ["Operations", "Financials", "Tax & owner"];

// The ledger's word on a unit's balance; never worked out from rent on file.
const STATUS = {
  owes: ["Balance due", "red"], processing: ["Processing", "blue"], current: ["Paid up", "green"], credit: ["Credit", "green"],
  untracked: ["Not tracked", "muted"], upcoming: ["Upcoming", "blue"], vacant: ["Vacant", "muted"],
};

async function loadReports() {
  const [props, units, tenants, payments, tickets, schedules, { data: a2 }, balances] = await Promise.all([
    supabase.from("properties").select("*"),
    supabase.from("units").select("*"),
    supabase.from("tenants").select("*"),
    supabase.from("payments").select("*").order("created_at", { ascending: false }),
    supabase.from("maintenance_requests").select("id, unit_id, category, title, status, resolved_at, updated_at, maintenance_private(cost)").then(withPrivateRows),
    supabase.from("recurring_charges").select("*"),
    supabase.rpc("a2_status"),
    fetchLandlordBalances(supabase),
  ]);
  // A failed read must not look like an empty building or a unit with no history.
  const failed = [props, units, tenants, payments, tickets, schedules].find(r => r.error);
  if (failed) throw new Error(failed.error.message);
  const tenantsData = tenants.data;
  return {
    properties: props.data || [],
    units: units.data || [],
    tenants: (tenantsData || []).filter(t => !t.archived), // archived (past) tenants no longer occupy a unit
    pastTenants: (tenantsData || []).filter(t => t.archived),
    payments: payments.data || [],
    tickets: tickets.data || [],
    schedules: schedules.data || [],
    receivablesActive: !!a2?.active,
    balances,
  };
}
registerPreload("landlord", () => preloadPage("l.reports", async () => ({ data: await loadReports() })));

export default function LandlordReports() {
  const navigate = useNavigate();
  const [search, setSearch] = useSearchParams();
  const { selectedPropertyId, setSelectedPropertyId, selectedName, isAll, options } = usePropertyScope();
  const active = REPORTS.find(r => r.id === search.get("report")) || REPORTS[0];
  const open = (id) => setSearch({ report: id }, { replace: true });

  const [loading, setLoading] = usePageLoading("l.reports");
  const [data, setData]       = usePageState("l.reports.data", null);
  const [error, setError]     = useState("");
  const [attempt, setAttempt] = useState(0);
  const [progress, setProgress] = useState(lastUnfinished);
  const [horizon, setHorizon] = useState(180);
  const [period, setPeriod]   = useState("ytd");

  useEffect(() => {
    let live = true;
    loadReports().then(d => { if (live) { setData(d); setError(""); setLoading(false); } }, e => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [attempt, setData, setLoading]);
  useEffect(() => { let live = true; fetchUnfinished(supabase).then(p => { if (live) setProgress(p); }); return () => { live = false; }; }, []);

  const today = todayNY(), year = Number(today.slice(0, 4));
  const only = isAll && options.length === 1 ? options[0].name : null;
  const multi = isAll && options.length > 1, scopeName = only || selectedName;
  const report = data && buildReport();

  function buildReport() {
    const units = data.units.filter(u => isAll || u.property_id === selectedPropertyId), ids = new Set(units.map(u => u.id));
    const here = (t) => ids.has(t.unit_id);
    const names = new Map(data.properties.map(p => [p.id, p.name]));
    const base = { units, tenants: data.tenants.filter(here), pastTenants: data.pastTenants.filter(here), schedules: data.schedules, propertyName: (id) => names.get(id) || "—", today, multi };
    const head = (title, meta = []) => ({ title, scope: scopeName, stamp: today, meta: [["Property", scopeName], ["As of", fmtDay(today)], ...meta] });
    const property = multi ? [{ key: "property", label: "Property" }] : [];
    switch (active.id) {
      case "rentroll": {
        const payments = data.payments.filter(p => !p.voided_at), pendingByLease = pendingByObligation(payments);
        const rows = units.map(u => {
          const members = base.tenants.filter(t => t.unit_id === u.id), row = { id: u.id, property: base.propertyName(u.property_id), unit: u.unit_number || "—", rent: Math.round(Number(u.rent_amount || 0) * 100) };
          if (!members.length) return { ...row, tenant: "Vacant", state: "vacant", status: "Vacant", statusTone: "muted", paid: null, balance: null, end: null };
          const standing = effectiveStanding(members[0], data.balances, { pendingByLease, leaseByTenant: data.balances.leaseByTenant });
          const lastPaid = payments.filter(p => p.status === "paid" && members.some(t => t.id === p.tenant_id)).map(p => String(p.paid_at || p.created_at)).sort().at(-1);
          const [status, statusTone] = STATUS[standing.status] || STATUS.untracked;
          return { ...row, tenant: households(members), state: standing.status, status, statusTone, paid: lastPaid || null, balance: Number.isFinite(standing.cents) ? standing.cents : null, end: members.map(t => t.lease_end).filter(Boolean).sort()[0] || null };
        }).sort(byUnit);
        const taken = rows.filter(r => r.state !== "vacant"), owing = rows.filter(r => r.state === "owes"), ledger = data.balances.mode === "ledger";
        const due = owing.reduce((s, r) => s + r.balance, 0), roll = rows.reduce((s, r) => s + r.rent, 0), rented = taken.reduce((s, r) => s + r.rent, 0);
        return { ...head("Rent Roll"), sub: `${plural(rows.length, "unit")} · ${taken.length} occupied · ${rows.length - taken.length} vacant`,
          kpis: [{ label: "Rent if full", value: fmtCents(roll), note: "Per month, every unit" }, { label: "Occupied rent", value: fmtCents(rented), note: `${taken.length} of ${rows.length} units` },
            { label: "Balance due", value: ledger ? fmtCents(due) : "Not tracked", note: !ledger ? "Receivables aren’t active" : owing.length ? plural(owing.length, "household") : "Nobody owes", tone: due ? "red" : undefined },
            { label: "Paid up", value: ledger ? String(rows.filter(r => ["current", "credit"].includes(r.state)).length) : "—", note: `of ${plural(taken.length, "household")}` }],
          tables: [{ rows, empty: "No units yet.", total: rows.length ? { property: "Total", unit: multi ? "" : "Total", rent: roll, balance: ledger ? rows.reduce((s, r) => s + (r.balance || 0), 0) : null } : null,
            columns: [...property, { key: "unit", label: "Unit", type: "unit" }, { key: "tenant", label: "Tenant" }, { key: "rent", label: "Rent", type: "money" }, { key: "status", label: "Status", type: "status" }, { key: "paid", label: "Last payment", type: "date" }, { key: "balance", label: "Balance", type: "money" }, { key: "end", label: "Lease ends", type: "date" }] }] };
      }
      case "vacancy": {
        const v = vacancyReport(base), sum = (k, list) => list.reduce((s, r) => s + (r[k] || 0), 0), gap = sum("gap", v.occupied);
        return { ...head("Vacancy and Loss to Lease"), sub: `${plural(v.vacant.length, "vacant unit")} of ${units.length}`, tables: v.tables,
          kpis: [{ label: "Vacant units", value: String(v.vacant.length), note: units.length ? `${((v.vacant.length / units.length) * 100).toFixed(0)}% of ${plural(units.length, "unit")}` : "" }, { label: "Rent missed per month", value: fmtCents(sum("rent", v.vacant)), note: "At listed rent" },
            { label: "Estimated lost so far", value: fmtCents(sum("lost", v.vacant)), note: "Since each last lease ended" }, { label: "Loss to lease", value: fmtCents(gap), note: gap ? "Per month, below listed rent" : "Everyone pays the listed rent" }],
          notes: ["Listed rent is the rent saved on each unit. Modus doesn’t know market rents, so if yours are out of date, update the unit’s rent first.", "Days vacant are counted from the last lease’s end date."] };
      }
      case "expiry": {
        const all = expiryRows(base), rows = all.filter(r => r.days <= horizon), within = (n) => all.filter(r => r.days <= n);
        return { ...head("Lease Expiration Schedule", [["Window", `Next ${horizon} days`]]), sub: `${plural(rows.length, "lease")} in the next ${horizon} days`,
          kpis: [30, 60, 90, 180].map(n => ({ label: `Within ${n} days`, value: String(within(n).length), note: `${fmtCents(within(n).reduce((s, r) => s + r.rent, 0))}/mo` })),
          tables: [{ rows, empty: `No leases end in the next ${horizon} days.`, columns: [...property, { key: "unit", label: "Unit", type: "unit" }, { key: "tenant", label: "Tenant" }, { key: "rent", label: "Rent", type: "money" }, { key: "end", label: "Lease ends", type: "date" }, { key: "left", label: "Time left", type: "status" }, { key: "after", label: "Then", type: "status" }] }] };
      }
      case "maintenance": {
        const [from, to, label] = period === "ytd" ? [`${year}-01-01`, today, `${year} so far`] : period === "last" ? [`${year - 1}-01-01`, `${year - 1}-12-31`, String(year - 1)] : ["2000-01-01", today, "All time"];
        const m = maintenanceReport({ ...base, tickets: data.tickets, from, to }), t = m.total, top = m.rows[0];
        return { ...head("Maintenance and CapEx Spend", [["Period", label]]), sub: label, rows: m.rows,
          kpis: [{ label: "Recorded cost", value: fmtCents(t.cost), note: "Logged on completed tickets" }, { label: "Completed tickets", value: String(t.tickets), note: plural(m.rows.length, "unit") },
            { label: "Highest-cost unit", value: top?.cost ? `Unit ${top.unit}` : "—", note: top?.cost ? fmtCents(top.cost) : "No costs logged yet" }, { label: "No cost logged", value: String(t.uncosted), note: t.uncosted ? "Add it on the ticket" : "Every ticket has a cost", tone: t.uncosted ? "amber" : undefined }],
          tables: [m.table], notes: ["Costs come from Log cost on each ticket. Work paid without a ticket is only in Money → Expenses.", "Modus doesn’t separate capital improvements from repairs. Ask your CPA which items to depreciate."] };
      }
      case "directory": {
        const rows = directoryRows({ ...base, progress }), linked = rows.filter(r => r.bankTone === "green").length, insured = rows.filter(r => ["green", "amber"].includes(r.insuranceTone)).length;
        return { ...head("Contact and Compliance Directory"), sub: plural(rows.length, "tenant"),
          kpis: [{ label: "Tenants", value: String(rows.length), note: plural(new Set(rows.map(r => `${r.property}${r.unit}`)).size, "unit") }, { label: "Bank linked", value: String(linked), note: `of ${rows.length}` }, { label: "Insurance on file", value: String(insured), note: `of ${rows.length}` }],
          tables: [{ rows, empty: "No tenants yet.", columns: [...property, { key: "unit", label: "Unit", type: "unit" }, { key: "tenant", label: "Tenant" }, { key: "email", label: "Email" }, { key: "phone", label: "Phone" }, { key: "bank", label: "Bank", type: "status" }, { key: "insurance", label: "Renters insurance", type: "status" }] }] };
      }
      default: return { base: { ...base, allPayments: data.payments } };
    }
  }

  const propertyPicker = options.length > 1 && (
    <PageSelect aria-label="Property" value={selectedPropertyId} onChange={e => setSelectedPropertyId(e.target.value)}>
      <option value={ALL}>All properties</option>
      {options.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
    </PageSelect>
  );
  const scope = { key: selectedPropertyId, propertyId: selectedPropertyId, scopeName };
  const extra = active.id === "expiry" ? (
    <span className="pg-seg" role="group" aria-label="Window">{[30, 60, 90, 180].map(n => <button key={n} type="button" aria-pressed={horizon === n} onClick={() => setHorizon(n)}>{n} days</button>)}</span>
  ) : active.id === "maintenance" ? (
    <PageSelect aria-label="Period" value={period} onChange={e => setPeriod(e.target.value)}><option value="ytd">{year} so far</option><option value="last">{year - 1}</option><option value="all">All time</option></PageSelect>
  ) : null;

  function body() {
    if (error && !data) return <div role="alert" className="pg-card pg-empty">Reports couldn’t load: {error} <button type="button" className="pg-btn" onClick={() => setAttempt(n => n + 1)}>Try again</button></div>;
    if (loading || !data) return <div className="pg-card pg-empty m-late">Loading…</div>;
    switch (active.id) {
      case "delinquency": return data.receivablesActive ? <DelinquencyReport {...scope} tenants={data.tenants} units={data.units} multi={multi}/> : (
        <div className="pg-card" style={{ padding: "24px 20px", fontSize: 13.5, lineHeight: 1.6, color: C.textSub }}>
          Delinquency isn't tracked yet: receivables aren't active, so Modus has no posted charges to compare payments against.
          Rent on file is not treated as an amount owed. Confirm balances outside Modus until receivables are activated.
        </div>
      );
      case "income":    return <IncomeStatement {...scope} properties={data.properties}/>;
      case "cashflow":  return <CashFlowReport {...scope}/>;
      case "schedulee": return <ScheduleEReport {...scope}/>;
      case "deposits":  return <DepositReport {...scope} base={report.base}/>;
      case "balance":   return <BalanceSheet />;
      case "trial":     return <TrialBalance />;
      default: return (
        <ReportView key={active.id} title={active.title} sub={`${scopeName} · ${report.sub}`} report={report} controls={<>{propertyPicker}{extra}</>}
          action={active.id === "expiry" ? (r) => <button type="button" className="pg-btn lift" onClick={() => navigate("/landlord/messages", { state: { tenantId: r.tenantId } })}>Message</button> : undefined}
          detail={active.id === "maintenance" ? (r) => <ReportTable table={{ rows: r.list, columns: [{ key: "title", label: "Ticket", lead: true }, { key: "trade", label: "Type" }, { key: "cost", label: "Cost", type: "money" }] }}/> : undefined}/>
      );
    }
  }

  return (
    <LandlordLayout openMaintenance={0} unreadMessages={0}>
      <style>{`${PAGE_CSS}
        .rp-picker{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px;margin-bottom:26px;}
        .rp-group{padding:14px 10px 10px;} .rp-group h2{margin:0 8px 8px;font-size:12.5px;font-weight:600;color:${C.textMuted};}
        .rp-item{display:flex;align-items:center;gap:12px;width:100%;min-height:50px;padding:7px 10px;border:none;border-radius:10px;background:transparent;color:${C.text};font:inherit;text-align:left;cursor:pointer;transition:background .15s;}
        .rp-item:hover{background:${C.scheme === "light" ? "#F9F8F4" : C.raised};} .rp-item[aria-pressed="true"]{background:${C.raised};box-shadow:inset 0 0 0 1px ${C.border};}
        .rp-item svg{flex-shrink:0;color:${C.textMuted};} .rp-item[aria-pressed="true"] svg{color:${C.text};}
        .rp-item b{display:block;font-size:13.5px;font-weight:600;} .rp-item small{display:block;font-size:12.5px;color:${C.textMuted};} .rp-item span{min-width:0;} .rp-item :is(b,small){overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
        .rp-phone{display:none;margin-bottom:20px;}
        @media (max-width:767px){.rp-picker{display:none;} .rp-phone{display:block;} .rp-phone :is(.pg-select,select){width:100%;}}
      `}</style>
      <div className="l-page">
        <div className="pg">
          <div className="pg-head"><div><h1>Reports</h1><p>{scopeName}</p></div></div>

          <div className="rp-phone">
            <PageSelect aria-label="Report" value={active.id} onChange={e => open(e.target.value)}>
              {GROUPS.map(g => <optgroup key={g} label={g}>{REPORTS.filter(r => r.group === g).map(r => <option key={r.id} value={r.id}>{r.title}</option>)}</optgroup>)}
            </PageSelect>
          </div>
          <div className="rp-picker">
            {GROUPS.map(g => (
              <div key={g} className="pg-card rp-group" role="group" aria-label={g}>
                <h2>{g}</h2>
                {REPORTS.filter(r => r.group === g).map(r => (
                  <button key={r.id} type="button" className="rp-item" aria-pressed={r.id === active.id} onClick={() => open(r.id)}>
                    <r.icon size={18} aria-hidden="true"/><span><b>{r.title}</b><small>{r.sub}</small></span>
                  </button>
                ))}
              </div>
            ))}
          </div>

          {error && data && <div role="alert" className="pg-alerts"><span className="pg-alert"><Dot tone="red">These figures may be out of date: {error}</Dot><button type="button" className="pg-link" onClick={() => setAttempt(n => n + 1)}>Try again</button></span></div>}
          {body()}
        </div>
      </div>
    </LandlordLayout>
  );
}
