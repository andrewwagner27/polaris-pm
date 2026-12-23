// The landlord's tenant page: header card, tab bar and Overview cards. Display only; LandlordTenantDetail.jsx loads
// the data and owns every action.
import { useEffect, useId, useRef, useState } from "react";
import { Archive, Check, Copy, Ellipsis, Mail, Phone, Send } from "lucide-react";
import { portalStatus, unfinishedSetupLabel, bankSetupLabel, linkedBank } from "./lib/portalStatus";
import { displayName, initialsOf, unitLine } from "./lib/tenantDisplay";
import { C } from "./lib/landlordTheme";

const TINT = C.scheme === "light" ? "#F9F8F4" : C.raised;
export const DOT = { good: C.greenFill, warn: C.amberFill, bad: C.red, soft: C.scheme === "light" ? "#C9808F" : "#B97A86", quiet: C.borderStrong };

export const TENANT_CSS = `
  .td{--z:1;padding:calc(var(--l-top) / var(--z)) calc(var(--l-x) / var(--z)) 48px;color:${C.text};font-variant-numeric:tabular-nums;}
  /* Big monitors: grows with the screen, like the Overview. */
  @media (min-width:2000px){.td{--z:1.2;zoom:1.2;}}
  @media (min-width:2400px){.td{--z:1.4;zoom:1.4;}}
  @media (min-width:2800px){.td{--z:1.6;zoom:1.6;}}
  .td-card{background:${C.surface};border-radius:16px;box-shadow:${C.shadow};padding:22px 24px;min-width:0;}
  .td-back{display:inline-flex;align-items:center;min-height:32px;margin-bottom:10px;padding:0;border:none;background:none;color:${C.textMuted};font:inherit;font-size:13px;cursor:pointer;transition:color .15s;} .td-back:hover{color:${C.text};}
  .td-top{display:flex;align-items:flex-start;justify-content:space-between;gap:16px 24px;flex-wrap:wrap;}
  .td-who{display:flex;gap:16px;min-width:0;flex:1 1 380px;}
  .td-avatar{width:48px;height:48px;border-radius:50%;flex-shrink:0;display:flex;align-items:center;justify-content:center;background:${C.raised};color:${C.text};font-size:15px;font-weight:600;}
  .td-name{font-size:22px;font-weight:600;letter-spacing:-0.02em;line-height:1.25;color:${C.text};overflow-wrap:anywhere;}
  .td-sub{margin-top:2px;font-size:13.5px;color:${C.textMuted};}
  .td-contact{display:flex;flex-wrap:wrap;gap:2px 18px;margin-top:8px;}
  .td-copy{display:inline-flex;align-items:center;gap:7px;min-height:28px;max-width:100%;padding:0;border:none;background:none;color:${C.textSub};font:inherit;font-size:13px;text-align:left;cursor:pointer;transition:color .15s;}
  .td-copy span{overflow:hidden;text-overflow:ellipsis;} .td-copy svg{flex-shrink:0;color:${C.textMuted};} .td-copy:hover{color:${C.text};}
  .td-actions{display:flex;gap:8px;align-items:center;}
  .td-btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:38px;padding:0 16px;border:none;border-radius:10px;background:${C.surface};box-shadow:inset 0 0 0 1px ${C.border};color:${C.text};font:inherit;font-size:13.5px;font-weight:500;white-space:nowrap;cursor:pointer;transition:background .15s,box-shadow .15s,opacity .15s;}
  .td-btn:hover{background:${C.raised};} .td-btn-main{background:${C.primary};color:${C.onPrimary};font-weight:600;box-shadow:none;} .td-btn-main:hover{background:${C.primary};opacity:.88;}
  .td-more{width:38px;padding:0;}
  .td-menu{position:absolute;right:0;top:calc(100% + 6px);z-index:20;min-width:200px;padding:6px;border-radius:12px;background:${C.surface};box-shadow:${C.overlay},0 0 0 1px ${C.hairline};}
  .td-menu button{display:flex;align-items:center;gap:10px;width:100%;min-height:38px;padding:0 10px;border:none;border-radius:8px;background:none;color:${C.text};font:inherit;font-size:13.5px;text-align:left;cursor:pointer;} .td-menu button:hover{background:${C.raised};} .td-menu button:disabled{opacity:.6;cursor:default;}
  .td-menu .td-danger{color:${C.red};}
  .td-strip{display:flex;flex-wrap:wrap;gap:4px 24px;margin-top:18px;padding:7px 14px;border-radius:10px;background:${C.raised};box-shadow:inset 0 0 0 1px ${C.hairline};}
  .td-stat{position:relative;display:inline-flex;align-items:center;gap:8px;min-height:26px;padding:0;border:none;background:none;color:${C.textSub};font:inherit;font-size:13px;}
  button.td-stat{cursor:pointer;} button.td-stat:hover{color:${C.text};}
  .td-dot{width:7px;height:7px;border-radius:50%;flex-shrink:0;}
  .td-tip{position:absolute;left:-8px;top:calc(100% + 8px);z-index:15;width:max-content;max-width:min(280px,72vw);padding:9px 12px;border-radius:9px;background:${C.primary};color:${C.onPrimary};font-size:12.5px;line-height:1.45;text-align:left;opacity:0;visibility:hidden;pointer-events:none;transition:opacity .15s;}
  .td-stat:hover .td-tip,.td-stat:focus-visible .td-tip{opacity:1;visibility:visible;}
  .td-tabs{display:flex;gap:4px;margin:18px 0 20px;box-shadow:inset 0 -1px 0 ${C.border};overflow-x:auto;overflow-y:hidden;scrollbar-width:none;} .td-tabs::-webkit-scrollbar{display:none;}
  .td-tab{flex-shrink:0;min-height:42px;padding:0 14px;border:none;border-bottom:2px solid transparent;background:none;color:${C.textMuted};font:inherit;font-size:13.5px;font-weight:500;white-space:nowrap;cursor:pointer;transition:color .15s,border-color .15s;}
  .td-tab:hover{color:${C.text};} .td-tab[aria-selected="true"]{color:${C.text};border-bottom-color:${C.text};}
  .td-tab:focus-visible{outline-offset:-3px;}
  @keyframes td-in{from{opacity:.4;}to{opacity:1;}} .td-panel{animation:td-in .15s ease;}
  .td-grid{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:20px;}
  .td-4{grid-column:span 4;} .td-5{grid-column:span 5;} .td-7{grid-column:span 7;}
  .td-grid .td-card{display:flex;flex-direction:column;}
  .td-h{font-size:14px;font-weight:600;color:${C.text};}
  .td-big{display:flex;align-items:center;gap:12px;margin-top:16px;font-size:32px;font-weight:600;letter-spacing:-0.03em;line-height:1.15;} .td-big .td-dot{width:10px;height:10px;}
  .td-note{margin-top:6px;font-size:13px;line-height:1.5;color:${C.textMuted};}
  .td-inset{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:20px;padding:12px 16px;border-radius:12px;background:${C.raised};}
  .td-fact{font-size:12.5px;color:${C.textMuted};} .td-fact b{display:block;margin-top:3px;font-size:15px;font-weight:600;color:${C.text};}
  .td-link{align-self:flex-start;min-height:28px;margin-top:auto;padding:14px 0 0;border:none;background:none;color:${C.textSub};font:inherit;font-size:13px;font-weight:500;cursor:pointer;transition:color .15s;} .td-link:hover{color:${C.text};text-decoration:underline;text-underline-offset:3px;}
  .td-facts{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:16px;margin:18px 0 26px;} .td-facts .td-fact b{margin-top:5px;font-size:19px;letter-spacing:-0.015em;}
  .td-track{position:relative;height:20px;margin-top:auto;border-radius:999px;background:${C.raised};box-shadow:inset 0 1px 2px rgba(24,22,19,0.09);}
  .td-fill{height:100%;min-width:20px;border-radius:999px;transition:width .4s ease;}
  .td-today{position:absolute;top:50%;width:8px;height:8px;margin:-4px 0 0 -14px;border-radius:50%;background:${C.surface};}
  .td-ends{display:flex;justify-content:space-between;margin-top:9px;font-size:12px;color:${C.textMuted};}
  .td-row{display:flex;justify-content:space-between;align-items:center;gap:16px;min-height:42px;font-size:13.5px;box-shadow:inset 0 -1px 0 ${C.hairline};} .td-row:last-child{box-shadow:none;}
  .td-row dt{color:${C.textMuted};} .td-row dd{margin:0;font-weight:500;color:${C.text};text-align:right;overflow-wrap:anywhere;}
  .td-row dd a{display:inline-flex;align-items:center;gap:7px;color:inherit;text-decoration:none;} .td-row dd a:hover{text-decoration:underline;text-underline-offset:3px;}
  .td-people{margin:10px -12px -10px;}
  .td-person{display:flex;align-items:center;gap:12px;width:100%;padding:12px;border:none;border-radius:12px;background:none;color:inherit;font:inherit;text-align:left;transition:background .15s;}
  .td-person+.td-person{position:relative;margin-top:5px;} .td-person+.td-person::before{content:"";position:absolute;left:12px;right:12px;top:-3px;height:1px;background:${C.hairline};}
  button.td-person{cursor:pointer;} button.td-person:hover,.td-person[aria-current]{background:${TINT};}
  .td-person .td-avatar{width:34px;height:34px;font-size:12px;}
  .td-person-name{display:flex;justify-content:space-between;gap:10px;font-size:14px;font-weight:500;} .td-person-name small{font-size:12px;font-weight:400;color:${C.textMuted};}
  .td-person-meta{display:flex;flex-wrap:wrap;gap:1px 12px;margin-top:3px;font-size:12.5px;color:${C.textMuted};} .td-person-meta span{display:inline-flex;align-items:center;gap:6px;} .td-person-meta .td-dot{width:6px;height:6px;}
  .td button:focus-visible,.td a:focus-visible{outline:2px solid ${C.focus};outline-offset:2px;border-radius:8px;}
  @media (max-width:1023px){
    .td{padding-bottom:24px;} .td-grid{gap:14px;} .td-4,.td-5,.td-7{grid-column:span 12;}
    .td-tel{display:inline-flex;align-items:center;gap:6px;min-height:44px;}
    .td-btn,.td-back,.td-menu button,.td-tab,.td-link,.td-copy,button.td-stat{min-height:44px;} .td-more{width:44px;}
  }
  @media (max-width:600px){
    .td-card{padding:18px;} .td-who{flex-basis:100%;gap:12px;} .td-actions{width:100%;} .td-actions .td-btn:not(.td-more){flex:1;padding:0 8px;min-width:0;}
    .td-facts{grid-template-columns:1fr 1fr;} .td-contact{flex-direction:column;gap:0;} .td-strip{gap:0 20px;}
  }
  @media (prefers-reduced-motion:reduce){.td *{transition:none!important;animation:none!important;}}
`;

const Dot = ({ color }) => <span aria-hidden="true" className="td-dot" style={{ background: color }}/>;
const money = (v) => (Number(v) > 0 ? `$${Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : "—");
const day = (d) => (d ? d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "—");

function CopyText({ icon: Icon, value, what }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(t);
  }, [copied]);
  async function copy() {
    try { await navigator.clipboard.writeText(value); setCopied(true); } catch { /* clipboard blocked: the text can still be selected */ }
  }
  const Mark = copied ? Check : Copy;
  return (
    <button type="button" className="td-copy" onClick={copy} aria-label={`Copy ${what} ${value}`} title={`Copy ${what}`}>
      <Icon size={14} aria-hidden="true"/><span>{value}</span><Mark size={13} aria-hidden="true"/>
      <span role="status" style={{ fontSize: 12 }}>{copied ? "Copied" : ""}</span>
    </button>
  );
}

function MoreMenu({ items }) {
  const [open, setOpen] = useState(false);
  const box = useRef(null), trigger = useRef(null);
  useEffect(() => {
    if (!open) return;
    box.current?.querySelector("[role=menuitem]")?.focus();
    const away = (e) => { if (!box.current?.contains(e.target)) setOpen(false); };
    const key = (e) => {
      if (e.key === "Escape") { setOpen(false); trigger.current?.focus(); }
      if (e.key === "Tab") setOpen(false);
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      e.preventDefault();
      const all = [...box.current.querySelectorAll("[role=menuitem]")];
      all[(all.indexOf(document.activeElement) + (e.key === "ArrowDown" ? 1 : -1) + all.length) % all.length]?.focus();
    };
    document.addEventListener("mousedown", away); document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", key); };
  }, [open]);
  if (!items.length) return null;
  return (
    <div ref={box} style={{ position: "relative" }}>
      <button ref={trigger} type="button" className="td-btn td-more" aria-label="More actions" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}><Ellipsis size={18} aria-hidden="true"/></button>
      {open && (
        <div role="menu" className="td-menu">
          {items.map(({ label, icon: Icon, onClick, danger, disabled }) => (
            <button key={label} type="button" role="menuitem" disabled={disabled} className={danger ? "td-danger" : undefined} onClick={() => { setOpen(false); onClick(); }}>
              <Icon size={15} aria-hidden="true"/>{label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// A status in the strip: a dot and a few words. `tip` shows on hover or keyboard focus; `onClick` makes it a button.
function Stat({ dot, label, tip, onClick }) {
  const id = useId();
  const Tag = onClick ? "button" : "span";
  return (
    <Tag className="td-stat" {...(onClick ? { type: "button", onClick } : tip ? { tabIndex: 0 } : {})} aria-describedby={tip ? id : undefined}>
      <Dot color={dot}/>{label}
      {tip && <span role="tooltip" id={id} className="td-tip">{tip}</span>}
    </Tag>
  );
}

function insuranceStat(tenant) {
  if (!tenant.insurance_url) return { dot: DOT.soft, label: "No renters insurance" };
  if (!tenant.insurance_expires) return { dot: DOT.good, label: "Insurance on file" };
  const days = Math.ceil((new Date(tenant.insurance_expires) - new Date()) / 864e5);
  return days < 0 ? { dot: DOT.soft, label: "Insurance expired" } : days < 30 ? { dot: DOT.warn, label: `Insurance ends in ${days}d` } : { dot: DOT.good, label: "Insured" };
}

const portalView = (tenant, unfinished) => ({
  registered: { dot: DOT.good, label: "Registered" },
  unfinished: { dot: DOT.warn, label: unfinishedSetupLabel(unfinished, tenant.id), tip: "They opened the invitation but haven't finished setting up. You can resend it from the ••• menu." },
  invited:    { dot: DOT.quiet, label: "Invite sent" },
  none:       { dot: DOT.quiet, label: "Not invited" },
})[portalStatus(tenant, unfinished)];

// null while it isn't known yet, so a tenant is never shown as "not linked" by mistake.
function bankView(tenant, unfinished) {
  const bank = linkedBank(unfinished, tenant);
  if (bank) return { dot: DOT.good, label: `Bank linked${bank.last4 ? ` ····${bank.last4}` : ""}`, tip: bank.name };
  return bank === null ? { dot: DOT.warn, label: "Bank not linked", missing: true } : null;
}

export function TenantHeader({ tenant, unit, property, unfinished, standing, daysLeft, inviting, inviteSent, inviteError, onInvite, onArchive, onRecordPayment, onMessage, onBankReminder, onInsurance }) {
  const portal = portalStatus(tenant, unfinished);
  const bank = bankView(tenant, unfinished);
  const setup = bankSetupLabel(unfinished, tenant.id);
  const canInvite = portal !== "registered" && !tenant.archived;
  const canRemind = bank?.missing && portal === "registered" && !tenant.archived;
  const items = [
    canInvite && { label: inviting ? "Sending…" : portal === "none" ? "Send Invite" : "Resend Invite", icon: Send, onClick: onInvite, disabled: inviting },
    !tenant.archived && { label: "Archive Tenant", icon: Archive, onClick: onArchive, danger: true },
  ].filter(Boolean);
  const invite = inviting ? { dot: DOT.quiet, label: "Sending invite…" } : inviteSent && canInvite ? { dot: DOT.good, label: "Invite sent just now" } : portalView(tenant, unfinished);
  return (
    <section className="td-card" aria-label="Tenant">
      <div className="td-top">
        <div className="td-who">
          <div className="td-avatar" aria-hidden="true">{initialsOf(tenant.name)}</div>
          <div style={{ minWidth: 0 }}>
            <h1 className="td-name">{displayName(tenant.name)}</h1>
            <div className="td-sub">{unitLine(property, unit)}</div>
            {(tenant.email || tenant.phone) && (
              <div className="td-contact">
                {tenant.email && <CopyText icon={Mail} value={tenant.email} what="email"/>}
                {tenant.phone && <CopyText icon={Phone} value={tenant.phone} what="phone"/>}
              </div>
            )}
          </div>
        </div>
        <div className="td-actions">
          <button type="button" className="td-btn" onClick={onMessage}>Message</button>
          <button type="button" className="td-btn td-btn-main" onClick={onRecordPayment}>Record Payment</button>
          <MoreMenu items={items}/>
        </div>
      </div>
      {inviteError && <div role="alert" style={{ marginTop: 12, fontSize: 13, color: C.red }}>{inviteError}</div>}
      <div className="td-strip" role="group" aria-label="Status">
        <Stat {...standing}/>
        <Stat {...invite}/>
        {bank && <Stat dot={bank.dot} label={bank.label} onClick={canRemind ? onBankReminder : undefined}
          tip={[setup, canRemind ? "Click to write them a reminder." : bank.missing && !tenant.archived ? "They need to finish setting up their account first." : bank.tip].filter(Boolean).map((s) => s.replace(/\.?$/, ".")).join(" ")}/>}
        <Stat {...insuranceStat(tenant)} onClick={onInsurance}/>
        {daysLeft !== null && daysLeft <= 90 && <Stat dot={daysLeft > 0 ? DOT.warn : DOT.bad} label={daysLeft > 0 ? `Lease ends in ${daysLeft}d` : "Lease expired"}/>}
        {tenant.eviction_watch && <Stat dot={DOT.bad} label="Eviction watch"/>}
      </div>
    </section>
  );
}

export function TenantTabs({ tabs, active, onChange }) {
  return (
    <div className="td-tabs" role="tablist" aria-label="Tenant sections">
      {tabs.map((tab) => <button key={tab} type="button" role="tab" aria-selected={active === tab} className="td-tab" onClick={() => onChange(tab)}>{tab}</button>)}
    </div>
  );
}

const Rows = ({ rows }) => <dl style={{ margin: "8px 0 -10px" }}>{rows.map(([label, value]) => <div key={label} className="td-row"><dt>{label}</dt><dd>{value ?? "—"}</dd></div>)}</dl>;

function Household({ people, id, unit, unfinished, onOpen }) {
  return (
    <section className="td-card td-4">
      <h2 className="td-h">{unit?.unit_number ? `Tenants in Unit ${unit.unit_number}` : "Tenants"}</h2>
      <div className="td-people">
        {people.map((p) => {
          const here = p.id === id, portal = portalView(p, unfinished), bank = bankView(p, unfinished);
          const Tag = here ? "div" : "button";
          return (
            <Tag key={p.id} className="td-person" {...(here ? { "aria-current": "true" } : { type: "button", onClick: () => onOpen(p.id) })}>
              <span className="td-avatar" aria-hidden="true">{initialsOf(p.name)}</span>
              <span style={{ flex: 1, minWidth: 0 }}>
                <span className="td-person-name">{displayName(p.name)}{here && <small>Viewing</small>}</span>
                <span className="td-person-meta">
                  <span><Dot color={portal.dot}/>{portal.label}</span>
                  {bank && <span><Dot color={bank.dot}/>{bank.label}</span>}
                </span>
              </span>
            </Tag>
          );
        })}
      </div>
    </section>
  );
}

export function TenantOverview({ tenant, unit, property, people, unfinished, balance, lease, onLedger, onOpenTenant }) {
  const { start, end, daysLeft, progress } = lease;
  const hasTerm = start && end && end > start;
  const fill = daysLeft !== null && daysLeft <= 30 ? C.red : daysLeft !== null && daysLeft <= 90 ? C.amberFill : C.primary;
  const phone = tenant.emergency_contact_phone;
  return (
    <div className="td-grid">
      <section className="td-card td-5">
        <h2 className="td-h">Balance</h2>
        <div className="td-big" style={{ color: balance.color, fontSize: balance.text.length > 22 ? 22 : undefined }}>
          <span data-testid="tenant-balance">{balance.text}</span>{balance.dot && <Dot color={balance.dot}/>}
        </div>
        <div className="td-note">{balance.note}</div>
        <div className="td-inset">
          <div className="td-fact">Monthly rent<b>{money(unit?.rent_amount)}</b></div>
          <div className="td-fact">Deposit held<b>{money(tenant.security_deposit)}</b></div>
        </div>
        <button type="button" className="td-link" onClick={onLedger}>View ledger →</button>
      </section>

      <section className="td-card td-7">
        <h2 className="td-h">Lease Overview</h2>
        <div className="td-facts">
          <div className="td-fact">Lease start<b>{day(start)}</b></div>
          <div className="td-fact">Lease end<b>{day(end)}</b></div>
          <div className="td-fact">Days remaining<b>{daysLeft === null ? "—" : daysLeft > 0 ? `${daysLeft} days` : "Expired"}</b></div>
          <div className="td-fact">Term progress<b>{hasTerm ? `${progress}%` : "—"}</b></div>
        </div>
        {hasTerm && (
          <>
            <div className="td-track" role="img" aria-label={`${progress}% of the lease has passed`}>
              {progress > 0 && <div className="td-fill" style={{ width: `${progress}%`, background: fill }}/>}
              {progress > 0 && progress < 100 && <span className="td-today" title="Today" style={{ left: `max(20px, ${progress}%)` }}/>}
            </div>
            <div className="td-ends"><span>{day(start)}</span><span>{day(end)}</span></div>
          </>
        )}
      </section>

      <Household people={people} id={tenant.id} unit={unit} unfinished={unfinished} onOpen={onOpenTenant}/>

      <section className="td-card td-4">
        <h2 className="td-h">Unit Info</h2>
        <Rows rows={[["Property", property?.name], ["Unit", unit?.unit_number], ["Bedrooms", unit?.bedrooms], ["Bathrooms", unit?.bathrooms]]}/>
      </section>

      <section className="td-card td-4">
        <h2 className="td-h">Emergency Contact</h2>
        {tenant.emergency_contact_name || phone
          ? <Rows rows={[
              ["Name", displayName(tenant.emergency_contact_name) || "—"],
              ["Phone", phone && <a className="td-tel" href={`tel:${phone.replace(/[^\d+]/g, "")}`} aria-label={`Call ${phone}`}>{phone}<Phone size={14} aria-hidden="true"/></a>],
              ["Relationship", tenant.emergency_contact_relationship || "—"],
            ]}/>
          : <p className="td-note" style={{ marginTop: 14 }}>No emergency contact provided yet.</p>}
      </section>
    </div>
  );
}
