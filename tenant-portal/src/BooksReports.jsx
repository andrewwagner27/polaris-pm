// The reports that read the books (ledger) for a period: Schedule E, cash flow, and deposits held.
import { useState } from "react";
import { supabase } from "./supabase";
import { ALL } from "./lib/propertyScope";
import { buildStatement, fmtCents, todayNY } from "./lib/accounting";
import { addMonths } from "./lib/rentRequests";
import { cashFlowRows, cashFlowTable, depositReport, fmtDay, hasPropertyCosts, monthsIn, plural, scheduleE } from "./lib/reports";
import { PageSelect, ReportView } from "./ReportTable";
import { must, useReportData } from "./lib/reportData";
import { TONE } from "./lib/landlordPage";

const scopeArgs = (propertyId) => (propertyId === ALL ? { p_scope: "portfolio", p_scope_id: null } : { p_scope: "property", p_scope_id: propertyId });
const NO_COSTS = "No property expenses are recorded for this period (insurance, taxes, repairs, utilities), so the profit shown is higher than it really was. Add them in Money → Expenses.";
const statement = async (from, to, propertyId) => buildStatement(await must(supabase.rpc("a1_income_statement", { p_from: from, p_to: to, ...scopeArgs(propertyId) })));
const entries = (code, from, to, propertyId) => must(supabase.rpc("a1_account_transactions", { p_from: from, p_to: to, ...scopeArgs(propertyId), p_account_code: code }));
const lastDay = (month) => new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0)).toISOString().slice(0, 10);

export function ScheduleEReport({ propertyId, scopeName }) {
  const today = todayNY(), thisYear = Number(today.slice(0, 4));
  const [year, setYear] = useState(thisYear);
  const from = `${year}-01-01`, to = year === thisYear ? today : `${year}-12-31`;
  const { data, error, retry } = useReportData(`tax.${propertyId}.${from}.${to}`, async () => {
    const [model, deposits, prepaid] = await Promise.all([statement(from, to, propertyId), entries("2100", from, to, propertyId), entries("2150", from, to, propertyId)]);
    const received = (list) => -list.reduce((s, e) => s + Number(e.amount_cents), 0);
    return { model, deposits: received(deposits), prepaid: received(prepaid) };
  });
  const e = data && scheduleE(data.model);
  const report = e && {
    title: "Schedule E Tax Summary", scope: scopeName, stamp: String(year), meta: [["Property", scopeName], ["Period", `${from} to ${to}`], ["Basis", "Cash"]],
    kpis: [{ label: "Rents received", value: fmtCents(e.income), note: "Line 3" }, { label: "Expenses", value: fmtCents(e.expenses), note: "Line 20, before untracked lines" }, { label: "Income before untracked lines", value: fmtCents(e.net), note: "Line 21" }],
    tables: [e.table],
    notes: [
      ...(hasPropertyCosts([data.model]) ? [] : [NO_COSTS]),
      ...(data.prepaid > 0 ? [`${fmtCents(data.prepaid)} of last month’s rent was paid in advance and is not in line 3. The IRS usually counts advance rent in the year it is received, so ask your CPA about adding it.`] : []),
      ...(data.deposits > 0 ? [`${fmtCents(data.deposits)} of security deposits is left out, because a deposit you may have to return is not income.`] : []),
      "A summary for your CPA, not a filed form. Repairs & Maintenance is shown on line 14.",
    ],
  };
  return <ReportView title="Schedule E Tax Summary" sub={`${scopeName} · ${year === thisYear ? `January 1 to ${fmtDay(today)}` : year} · cash basis`} report={report} error={error} onRetry={retry}
    controls={<PageSelect aria-label="Tax year" value={year} onChange={(ev) => setYear(Number(ev.target.value))}>{[0, 1, 2].map((n) => <option key={n} value={thisYear - n}>{thisYear - n}</option>)}</PageSelect>}/>;
}

export function CashFlowReport({ propertyId, scopeName }) {
  const today = todayNY(), thisMonth = today.slice(0, 7), y = Number(today.slice(0, 4));
  const [range, setRange] = useState("12");
  const [first, last] = range === "12" ? [addMonths(thisMonth, -11), thisMonth] : range === "ytd" ? [`${y}-01`, thisMonth] : [`${y - 1}-01`, `${y - 1}-12`];
  const { data, error, retry } = useReportData(`cash.${propertyId}.${first}.${last}.${today}`, () => Promise.all(monthsIn(first, last)
    .map(async (month) => ({ month, model: await statement(`${month}-01`, month === thisMonth ? today : lastDay(month), propertyId) }))));
  const rows = data && cashFlowRows(data, thisMonth), table = rows && cashFlowTable(rows), t = table?.total;
  const top = rows ? Math.max(1, ...rows.map((r) => Math.abs(r.noi))) : 1;
  const report = rows && {
    title: "Cash Flow and NOI", scope: scopeName, stamp: `${first}_${last}`, meta: [["Property", scopeName], ["Months", `${first} to ${last}`], ["Basis", "Cash"]],
    kpis: [{ label: "Gross rent", value: fmtCents(t.rent), note: plural(rows.length, "month") }, { label: "Operating expenses", value: fmtCents(t.expenses), note: "Recorded in your books" },
      { label: "Net operating income", value: fmtCents(t.noi), note: <span className="pg-bars" aria-hidden="true">{rows.map((r) => <span key={r.id} title={`${r.month}: ${fmtCents(r.noi)}`} style={{ height: Math.max(2, Math.round((Math.abs(r.noi) / top) * 22)), background: r.noi < 0 ? TONE.red : r.noi ? TONE.green : TONE.muted }}/>)}</span> },
      { label: "Expense ratio", value: t.oer == null ? "—" : `${t.oer.toFixed(1)}%`, note: "Expenses ÷ income" }],
    tables: [table],
    notes: [...(hasPropertyCosts(data.map((d) => d.model)) ? [] : [NO_COSTS]), "Net operating income leaves out mortgage payments, security deposits and rent paid in advance."],
  };
  return <ReportView title="Cash Flow & NOI" sub={`${scopeName} · cash basis`} report={report} error={error} onRetry={retry}
    controls={<PageSelect aria-label="Period" value={range} onChange={(ev) => setRange(ev.target.value)}><option value="12">Last 12 months</option><option value="ytd">{y} so far</option><option value="last">{y - 1}</option></PageSelect>}/>;
}

export function DepositReport({ propertyId, scopeName, base }) {
  const today = todayNY();
  const { data, error, retry } = useReportData(`deposits.${propertyId}.${today}`, () => entries("2100", "2000-01-01", today, propertyId));
  const d = data && depositReport({ ...base, payments: base.allPayments, entries: data });
  const missing = d ? d.rows.filter((r) => r.statusTone === "amber") : [];
  const report = d && {
    title: "Security Deposit Ledger", scope: scopeName, stamp: today, meta: [["Property", scopeName], ["As of", fmtDay(today)]],
    kpis: [{ label: "Deposits held", value: fmtCents(d.held), note: "From your books" }, { label: "Households with a deposit", value: String(d.rows.filter((r) => r.books > 0).length), note: `of ${d.rows.length}` },
      { label: "To check", value: String(missing.length), note: missing.length ? missing.map((r) => `Unit ${r.unit}`).join(", ") : "File and books agree", tone: missing.length ? "amber" : undefined }],
    tables: [d.table],
    notes: ["Held in books is what was recorded as received, less anything returned. Modus doesn’t know which bank account holds it, so compare the total with your deposit account.", "Modus has no place to save a forwarding address yet."],
  };
  return <ReportView title="Security Deposit Ledger" sub={`${scopeName} · as of ${fmtDay(today)}`} report={report} error={error} onRetry={retry}/>;
}
