import { useState } from "react";
import { supabase } from "./supabase";
import { fmtCents, todayNY } from "./lib/accounting";
import { BUCKETS, agingRow, agingTable, fmtDay, owingHouseholds, plural } from "./lib/reports";
import { ReportTable, ReportView } from "./ReportTable";
import { must, useReportData } from "./lib/reportData";
import { ScopeSelects } from "./ScopeFilter";
import { useScope } from "./lib/useScope";

const CHARGES = [{ key: "what", label: "Charge", lead: true }, { key: "due", label: "Due", type: "date" }, { key: "late", label: "Days past due", type: "int" }, { key: "amount", label: "Amount", type: "money" }, { key: "paid", label: "Paid", type: "money" }, { key: "open", label: "Open", type: "money", strong: true }];

// Households that owe money, from the receivables ledger, by how long each charge has been past due.
export default function DelinquencyReport({ propertyId, scopeName, tenants, units, multi }) {
  const [asOf, setAsOf] = useState(todayNY());
  const s = useScope(propertyId);
  const where = s.single || s.scope === "property" ? scopeName : s.label;
  const { data: rows, error, retry } = useReportData(s.ready ? `owed.${asOf}.${s.scope}.${s.scopeId}` : null, async () => {
    const unitOf = new Map(tenants.map((t) => [t.id, units.find((u) => u.id === t.unit_id)?.unit_number]));
    const owing = owingHouseholds(await must(supabase.rpc("a2_tenant_balances", { p_as_of: asOf, ...s.rpcScope })));
    const list = await Promise.all(owing.map(async (h) => agingRow(h, (await Promise.all(h.tenantIds.map((id) => must(supabase.rpc("a2_tenant_open_charges", { p_tenant: id, p_as_of: asOf, ...s.rpcScope }))))).flat(), unitOf.get(h.tenantIds[0]))));
    return list.sort((a, b) => b.balance - a.balance);
  });
  const table = rows && agingTable(rows, multi), t = table?.total, off = (rows || []).filter((r) => r.unaged !== 0);
  const report = rows && {
    title: "Delinquency and Aging", scope: where, stamp: asOf, meta: [["Property", where], ["As of", fmtDay(asOf)]],
    kpis: [{ label: "Balance due", value: fmtCents(t?.balance || 0), note: plural(rows.length, "household"), tone: t ? "red" : undefined }, ...BUCKETS.map(([k, label]) => ({ label, value: fmtCents(t?.[k] || 0), note: "" }))],
    tables: [table],
    notes: [...(off.length ? [`The charges listed don’t add up to the balance for ${off.map((r) => `Unit ${r.unit}`).join(", ")}. Reload the page before relying on this.`] : []), "Days are counted from each charge’s due date; a charge not due yet counts in 0–30. Money owed is not income; the Income Statement stays cash basis."],
  };
  return (
    <ReportView title="Delinquency & Aging" sub={`${where} · as of ${fmtDay(asOf)}`} report={report} error={error} onRetry={retry}
      controls={<>{!s.single && <ScopeSelects s={s}/>}<input className="pg-date" aria-label="As of" type="date" value={asOf} onChange={(e) => e.target.value && setAsOf(e.target.value)}/></>}
      detail={(r) => <ReportTable table={{ columns: CHARGES, rows: r.charges.map((c) => ({ id: c.charge_id, what: [c.category, c.period, c.memo && `· ${c.memo}`].filter(Boolean).join(" "), due: c.due_date, late: Math.max(Number(c.days_past_due), 0), amount: Number(c.amount_cents), paid: Number(c.applied_cents), open: Number(c.open_cents) })) }}/>}/>
  );
}
