/**
 * Rent: exceptions first, per household. Read-only: payments, charges and waivers belong to the owner.
 * Managers can't read the owner's ledger, so this page reports payments on record and never states a balance owed.
 */
import { useNavigate, useSearchParams } from "react-router-dom";
import { DARK as C } from "./lib/tokens";
import { useManagerData } from "./lib/managerData";
import { EARLY_DAYS, RENT, money, placeOf, rentDetail, rentRows } from "./lib/managerWorkspace";
import { Card, Chips, Empty, Page, Row, Skeleton, Tag } from "./ui/manager";
import { GhostBtn } from "./ui/Button";

const COLOR = { failed: C.red, unrecorded: C.amber, partial: C.amber, processing: C.blue, upcoming: C.textSub, paid: C.green, no_rent: C.textSub };
const ORDER = Object.keys(RENT);

export default function ManagerRentView() {
  const go = useNavigate();
  const [params, setParams] = useSearchParams();
  const { ws, loading, now, errors, summary } = useManagerData();
  if (loading) return <Page title="Rent"><Skeleton/></Page>;
  const month = now.toLocaleDateString("en-US", { month: "long", year: "numeric" });
  if (errors.payments || errors.units || errors.tenants) {
    return <Page title="Rent" sub={month}><div className="mw-card"><Empty>Rent status can’t be shown until payments load.</Empty></div></Page>;
  }
  const rows = rentRows(ws, now).sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status));
  const exceptions = rows.filter((r) => r.exception);
  const asked = params.get("view");
  const view = RENT[asked] || asked === "all" ? asked : "exceptions";
  const list = view === "all" ? rows : view === "exceptions" ? exceptions : rows.filter((r) => r.status === view);
  const options = [
    { key: "exceptions", label: "Needs follow-up", count: exceptions.length },
    ...ORDER.map((k) => ({ key: k, label: RENT[k].label, count: rows.filter((r) => r.status === k).length })).filter((o) => o.count || o.key === view),
    { key: "all", label: "All", count: rows.length },
  ];
  return (
    <Page title="Rent" sub={`${month}: ${money(summary.collected)} received of ${money(summary.expected)} rent on file${summary.processing ? `, ${money(summary.processing)} processing` : ""}${summary.noRentOnFile ? `, ${summary.noRentOnFile} without rent on file not counted` : ""}`}
      actions={<GhostBtn small onClick={() => go("/manager/tasks?tab=approvals&new=1&kind=payment_plan")}>Propose a payment plan</GhostBtn>}>
      <p className="mw-note">Based on payments recorded in Modus. Rent paid up to {EARLY_DAYS} days before rent day counts for the coming month. The owner’s ledger has the full balance, including fees, credits and earlier months. Only the owner can change or waive charges.</p>
      <Chips label="Filter rent" active={view} onChange={(k) => setParams(k === "exceptions" ? {} : { view: k })} options={options}/>
      <Card label="Households">
        {list.length === 0 && <Empty>{rows.length === 0 ? "No occupied units in the properties shown." : view === "exceptions" ? "No payment problems recorded for this month. Check the owner’s ledger for balances." : "No households in this view."}</Empty>}
        {list.map((r) => (
          <Row key={r.unit.id} title={r.names} sub={`${rentDetail(r)} · ${placeOf(r.unit)}`}
            onClick={() => go(r.exception ? `/manager/inbox?tenant=${r.household[0].id}` : `/manager/portfolio?tenant=${r.household[0].id}`)}
            right={r.autopay ? <Tag>Autopay</Tag> : null} tag={RENT[r.status].label} tagColor={COLOR[r.status]}/>
        ))}
      </Card>
    </Page>
  );
}
