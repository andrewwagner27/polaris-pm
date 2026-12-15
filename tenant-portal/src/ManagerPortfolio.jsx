import InsuranceReview from "./InsuranceReview";
/**
 * Portfolio: properties, their units and tenants, plus insurance. Read-only for managers.
 * ?tab=tenants|insurance|documents, ?property=<id> and ?tenant=<id> open a view directly.
 */
import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { DARK as C } from "./lib/tokens";
import { useManagerData } from "./lib/managerData";
import { INSURANCE, RENT, exceptionsFor, fmtDay, insuranceStatus, isClosed, leaseStatus, money, placeOf, rentDetail, rentRows, ticketStep, unitName } from "./lib/managerWorkspace";
import { Avatar, Card, Empty, Facts, Page, Row, SEVERITY, Skeleton, Tabs } from "./ui/manager";
import { GhostBtn, PrimaryBtn } from "./ui/Button";
import ManagerDocuments from "./ManagerDocuments";
import { getSignedStorageUrl } from "./storageUtils";

const LONG = { month: "short", day: "numeric", year: "numeric" };
const ACCENT = { expired: C.red, expiring: C.amber, no_document: C.textSub, no_expiry: C.textSub, current: C.green };
const addressOf = (p) => [p.address, p.city, p.state].filter(Boolean).join(", ");

function Tenant({ tenant, onBack }) {
  const go = useNavigate();
  const { ws, now, errors, reload } = useManagerData();
  const rent = errors.payments ? null : rentRows(ws, now).find((r) => r.unit.id === tenant.unit_id);
  const ins = insuranceStatus(tenant, now), lease = leaseStatus(tenant, now);
  const tickets = ws.tickets.filter((t) => t.tenant_id === tenant.id && !isClosed(t));
  const [leaseError, setLeaseError] = useState("");
  async function openLease() {
    setLeaseError("");
    const url = await getSignedStorageUrl("lease-documents", tenant.lease_document_url);
    if (url) window.open(url, "_blank", "noopener"); else setLeaseError("Couldn’t open the lease. Try again, or ask the owner for a copy.");
  }
  return (
    <Page title={tenant.name} sub={placeOf(tenant.unit)} actions={<>
      <GhostBtn small onClick={onBack}>All tenants</GhostBtn>
      <PrimaryBtn small onClick={() => go(`/manager/inbox?tenant=${tenant.id}`)}>Message</PrimaryBtn>
    </>}>
      <div className="mw-split">
        <div>
          <Card title="Lease" link={tenant.lease_document_url ? "Open signed lease" : null} onLink={openLease}>
            {leaseError && <p className="mw-error" role="alert" style={{ padding: "0 16px 10px" }}>{leaseError}</p>}
            <Facts items={[
              ["Starts", tenant.lease_start && fmtDay(tenant.lease_start, LONG)], ["Ends", tenant.lease_end && fmtDay(tenant.lease_end, LONG)],
              ["After it ends", tenant.lease_end && (tenant.lease_end_action === "month_to_month" ? "Continues month to month" : "Fixed term")],
              ["Needs attention", lease && <span style={{ color: SEVERITY[lease.severity].color }}>{lease.label}</span>],
            ]}/>
          </Card>
          <Card title="Contact">
            <Facts items={[
              ["Phone", tenant.phone], ["Email", tenant.email], ["Modus login", tenant.user_id ? "Set up" : "Not set up yet"],
              ["Emergency contact", [tenant.emergency_contact_name, tenant.emergency_contact_phone].filter(Boolean).join(", ")],
            ]}/>
          </Card>
          {tenant.notes && <Card title="Notes"><p className="mw-prose">{tenant.notes}</p></Card>}
        </div>
        <div>
          {rent && <Card title="Rent this month" link="Open rent" onLink={() => go("/manager/rent")}><Row title={RENT[rent.status].label} sub={rentDetail(rent)} tag={rent.autopay ? "Autopay" : "Pays manually"}/></Card>}
          <Card title="Renters insurance">
            <InsuranceReview key={tenant.id} tenantId={tenant.id} onVerified={() => reload("insurance")}/>
            {!tenant.insuranceReport && <Row title={INSURANCE[ins].label} sub={INSURANCE[ins].note(tenant)}
              right={tenant.insurance_url && <a href={tenant.insurance_url} target="_blank" rel="noopener noreferrer" style={{ color: C.action, fontSize: 13 }}>View document</a>}/>}
          </Card>
          {tickets.length > 0 && <Card title="Open repairs" count={tickets.length}>{tickets.map((t) => <Row key={t.id} onClick={() => go(`/manager/maintenance/${t.id}`)} title={t.title} sub={ticketStep(t, now).label}/>)}</Card>}
        </div>
      </div>
    </Page>
  );
}

function Property({ property, onBack, openTenant }) {
  const go = useNavigate();
  const { ws, raw, now, errors } = useManagerData();
  const units = ws.units.filter((u) => u.property_id === property.id);
  const rents = errors.payments ? [] : rentRows(ws, now), open = exceptionsFor(raw, property.id, { now, errors });
  return (
    <Page title={property.name} sub={addressOf(property)} actions={<GhostBtn small onClick={onBack}>All properties</GhostBtn>}>
      <div className="mw-split">
        <Card title="Units" count={units.length}>
          {units.length === 0 && <Empty>No units on record.</Empty>}
          {units.map((u) => {
            const people = ws.tenants.filter((t) => t.unit_id === u.id);
            if (!people.length) return <Row key={u.id} onClick={() => go(`/manager/leasing?unit=${u.id}`)} title={unitName(u) || "Unit"} sub="See prospects" tag="Vacant" tagColor={C.amber}/>;
            const rent = rents.find((r) => r.unit.id === u.id), lease = people.map((t) => leaseStatus(t, now)).find(Boolean);
            return <Row key={u.id} onClick={() => openTenant(people[0].id)} title={`${unitName(u)} · ${people.map((t) => t.name).join(" & ")}`}
              sub={lease ? `Lease ${lease.label.toLowerCase()}` : people[0].lease_end ? `Lease to ${fmtDay(people[0].lease_end, LONG)}` : "No lease end on file"}
              tag={rent && RENT[rent.status].label} tagColor={rent?.exception ? C.amber : C.textSub}/>;
          })}
        </Card>
        {open.length > 0 && <Card title="Open exceptions" count={open.length}>{open.slice(0, 10).map((i) => <Row key={i.id} bar={i.severity < 2 ? SEVERITY[i.severity].color : undefined} onClick={() => go(i.action.to)} title={i.title} sub={i.detail}/>)}</Card>}
      </div>
    </Page>
  );
}

export default function ManagerPortfolio() {
  const [params, setParams] = useSearchParams();
  const { ws, raw, loading, now, errors, summary } = useManagerData();
  const [search, setSearch] = useState("");
  if (loading) return <Page title="Portfolio"><Skeleton/></Page>;
  const tenant = ws.tenants.find((t) => t.id === params.get("tenant")), property = ws.properties.find((p) => p.id === params.get("property"));
  if (tenant) return <Tenant tenant={tenant} onBack={() => setParams({ tab: "tenants" })}/>;
  if (property) return <Property property={property} onBack={() => setParams({})} openTenant={(id) => setParams({ tenant: id })}/>;

  const tab = ["tenants", "insurance", "documents"].includes(params.get("tab")) ? params.get("tab") : "properties";
  const insured = Object.keys(INSURANCE).map((k) => [k, ws.tenants.filter((t) => insuranceStatus(t, now) === k)]).filter(([, list]) => list.length);
  const q = search.trim().toLowerCase();
  const found = ws.tenants.filter((t) => !q || [t.name, t.email, t.phone, placeOf(t.unit)].some((v) => v?.toLowerCase().includes(q)));
  return (
    <Page title="Portfolio" sub={`${summary.occupied} of ${summary.units} units occupied, ${ws.tenants.length} ${ws.tenants.length === 1 ? "tenant" : "tenants"}${summary.expected ? `, ${money(summary.expected)} monthly rent on file` : ""}`}>
      <Tabs label="Portfolio sections" active={tab} onChange={(k) => setParams(k === "properties" ? {} : { tab: k })} tabs={[
        { key: "properties", label: "Properties", count: ws.properties.length }, { key: "tenants", label: "Tenants", count: ws.tenants.length },
        { key: "insurance", label: "Insurance", count: insured.filter(([k]) => INSURANCE[k].exception).reduce((s, [, list]) => s + list.length, 0) },
        { key: "documents", label: "Documents" },
      ]}/>
      {tab === "documents" && <ManagerDocuments/>}
      {tab === "properties" && (
        <Card label="Properties">
          {ws.properties.length === 0 && <Empty>No properties are assigned to you.</Empty>}
          {ws.properties.map((p) => {
            const units = ws.units.filter((u) => u.property_id === p.id), occupied = new Set(ws.tenants.filter((t) => t.unit.property_id === p.id).map((t) => t.unit_id)).size;
            const open = exceptionsFor(raw, p.id, { now, errors }).length;
            return <Row key={p.id} onClick={() => setParams({ property: p.id })} title={p.name} sub={addressOf(p)}
              right={<span className="mw-num" style={{ color: C.textSub, fontSize: 13 }}>{occupied} of {units.length} occupied</span>} tag={open ? `${open} open` : "No exceptions"} tagColor={open ? C.amber : C.green}/>;
          })}
        </Card>
      )}
      {tab === "tenants" && (
        <>
          <input className="mw-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by name, unit, email or phone" aria-label="Search tenants"/>
          <Card label="Tenants">
            {found.length === 0 && <Empty>{q ? "No tenant matches that search." : "No tenants on record."}</Empty>}
            {found.map((t) => { const l = leaseStatus(t, now); return <Row key={t.id} onClick={() => setParams({ tenant: t.id })} lead={<Avatar name={t.name}/>} title={t.name} sub={placeOf(t.unit)} tag={l?.label} tagColor={l && SEVERITY[l.severity].color}/>; })}
          </Card>
        </>
      )}
      {tab === "insurance" && (
        <>
          <p className="mw-note">“No document on file” means Modus has no proof either way. It doesn’t mean the tenant is uninsured. Check the lease for any coverage requirements.</p>
          {insured.length === 0 && <div className="mw-card"><Empty>No tenants on record.</Empty></div>}
          {insured.map(([k, list]) => (
            <Card key={k} title={INSURANCE[k].label} count={list.length}>
              {list.map((t) => <Row key={t.id} onClick={() => (setParams({ tenant: t.id }))} title={t.name}
                sub={`${placeOf(t.unit)} · ${INSURANCE[k].note(t)}`} tag={k === "pending" ? "Review proof" : INSURANCE[k].exception ? "Follow up" : null} tagColor={ACCENT[k]}/>)}
            </Card>
          ))}
        </>
      )}
    </Page>
  );
}
