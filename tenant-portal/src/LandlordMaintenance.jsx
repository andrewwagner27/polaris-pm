import { useState, useEffect, useRef } from "react";
import { ArrowRight, Check, ChevronDown, Download, MessageSquare, Phone, Search, X } from "lucide-react";
import { useNavigate, useParams } from "react-router-dom";
import { supabase } from "./supabase";
import { STAFF_TICKET_COLUMNS, withPrivate } from "./lib/maintenanceColumns";
import LandlordLayout from "./LandlordLayout";
import AssignVendorModal from "./AssignVendorModal";
import { notifyTicketStatusUpdate, notifyTenantNewComment, notifyVendorApproved, notifyVendorMoreWork } from "./notifications";
import { getSignedStorageUrl } from "./storageUtils";
import { missingPhotosNote } from "./lib/ticketPhotos";
import { PrimaryBtn } from "./ui/Button";
import { usePropertyScope, useScopedLoad, ALL, preloadScoped } from "./lib/propertyScope";
import { registerPreload } from "./lib/preload";
import { ticketTimeline, nextAction, agoLabel, telHref, ticketGroup, resolvedOn, resolvedByMonth, categoryLabel, parseCost } from "./lib/maintenanceView";
import { displayName } from "./lib/tenantDisplay";
import { C } from "./lib/landlordTheme";

// All tickets for one scope (ALL or a property id), newest first. The property id is passed explicitly; RLS decides
// what the landlord may read. Contractor phone numbers come from the landlord-only vendor directory (the ticket's own
// contractor contact columns are server-only since migration 20261117000000).
registerPreload("landlord", ({ propertyId }) => preloadScoped("maintenance", loadTickets, propertyId));
async function loadTickets(propertyId) {
  const scoped = propertyId !== ALL;
  let q = supabase.from("maintenance_requests")
    .select(`${STAFF_TICKET_COLUMNS}, units${scoped ? "!inner" : ""}(unit_number, property_id, properties(name, address, city, state)), tenants(name, phone)`)
    .order("created_at", { ascending: false });
  if (scoped) q = q.eq("units.property_id", propertyId);
  const [{ data, error }, { data: vendors }] = await Promise.all([q, supabase.from("vendors").select("name, phone, property_id, active")]);
  if (error) throw new Error(error.message);
  return { tickets: (data || []).map(withPrivate), vendors: vendors || [] };
}


const PRIORITY = {
  low:    { label: "Low",    color: C.green, bg: "rgba(114,176,42,0.13)" },
  normal: { label: "Normal", color: C.blue, bg: "rgba(74,154,232,0.13)" },
  high:   { label: "High",   color: C.amber, bg: "rgba(240,164,48,0.13)" },
  urgent: { label: "Urgent", color: C.red, bg: "rgba(224,85,85,0.15)" },
};

const STATUS = {
  open:           { label: "Open",           color: C.amber, bg: "rgba(240,164,48,0.13)" },
  quote_submitted: { label: "Quote In",       color: C.amber, bg: "rgba(240,164,48,0.13)" },
  in_progress:    { label: "In Progress",    color: C.blue, bg: "rgba(74,154,232,0.13)" },
  pending_review: { label: "Pending Review", color: C.gold, bg: "rgba(201,169,110,0.13)" },
  resolved:       { label: "Resolved",       color: C.green, bg: "rgba(114,176,42,0.13)" },
};


// ─── LightboxView — navigable full-screen photo viewer with signed URLs ──────
function LightboxView({ lightbox, setLightbox }) {
  const { paths, index } = lightbox;
  const [src, setSrc] = useState(lightbox.src || null);
  const [curIndex, setCurIndex] = useState(index);

  useEffect(() => {
    const p = paths[curIndex];
    if (!p) return;
    if (p.startsWith("http") && !p.includes("supabase")) { setSrc(p); return; }
    setSrc(null);
    getSignedStorageUrl("maintenance-photos", p).then(s => setSrc(s));
  }, [curIndex, paths]);

  const prev = e => { e.stopPropagation(); setCurIndex(i => (i - 1 + paths.length) % paths.length); };
  const next = e => { e.stopPropagation(); setCurIndex(i => (i + 1) % paths.length); };

  return (
    <div onClick={() => setLightbox(null)} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.92)", zIndex: 200, display: "flex", alignItems: "center", justifyContent: "center" }}>
      <button onClick={prev} style={{ position: "absolute", left: 24, background: C.raised, border: `1px solid ${C.border}`, color: C.text, fontSize: 22, borderRadius: "50%", width: 44, height: 44, cursor: "pointer" }}>‹</button>
      {src
        ? <img src={src} alt="" style={{ maxHeight: "85vh", maxWidth: "85vw", borderRadius: 10 }} onClick={e => e.stopPropagation()} />
        : <div style={{ width: 120, height: 120, background: C.raised, borderRadius: 10, display:"flex", alignItems:"center", justifyContent:"center", color: C.textMuted, fontSize: 12 }}>Loading…</div>
      }
      <button onClick={next} style={{ position: "absolute", right: 24, background: C.raised, border: `1px solid ${C.border}`, color: C.text, fontSize: 22, borderRadius: "50%", width: 44, height: 44, cursor: "pointer" }}>›</button>
      <button onClick={() => setLightbox(null)} style={{ position: "absolute", top: 20, right: 20, background: C.raised, border: `1px solid ${C.border}`, color: C.textSub, fontSize: 13, borderRadius: 6, padding: "4px 10px", cursor: "pointer" }}>✕</button>
      <div style={{ position: "absolute", bottom: 20, color: C.textSub, fontSize: 13 }}>{curIndex + 1} / {paths.length}</div>
    </div>
  );
}

// ─── SignedMaintenancePhoto — renders a photo stored as a path or legacy URL ─
function SignedMaintenancePhoto({ urlOrPath, onClick, style }) {
  const [src, setSrc] = useState(null);
  useEffect(() => {
    if (!urlOrPath) return;
    if (urlOrPath.startsWith("http") && !urlOrPath.includes("supabase")) { setSrc(urlOrPath); return; }
    getSignedStorageUrl("maintenance-photos", urlOrPath).then(s => setSrc(s));
  }, [urlOrPath]);
  if (!src) return <div style={{ ...style, background:`rgba(${C.veil},0.04)`, display:"flex", alignItems:"center", justifyContent:"center" }}>
    <span style={{ fontSize:11, color:C.textMuted }}>…</span></div>;
  return <img src={src} alt="" style={style} onClick={() => onClick?.(src)} />;
}

// ─── SignedInvoiceLink — opens an invoice stored as a path or legacy URL ─────
// Signs on click (not on render) so the link never serves an expired signed URL.
function SignedInvoiceLink({ urlOrPath, style, children }) {
  const [state, setState] = useState("idle"); // idle | loading | error

  async function open(e) {
    e.preventDefault();
    if (state === "loading") return;
    // Open the tab synchronously so popup blockers allow it, then point it at the signed URL
    const win = window.open("", "_blank");
    if (win) win.opener = null;
    setState("loading");
    let url;
    if (urlOrPath.startsWith("http") && !urlOrPath.includes("supabase")) {
      url = urlOrPath;
    } else {
      try { url = await getSignedStorageUrl("maintenance-photos", urlOrPath); } catch { url = null; }
    }
    // Legacy public URLs keep working while the bucket is still public
    if (!url && urlOrPath.startsWith("http")) url = urlOrPath;
    if (!url) { win?.close(); setState("error"); return; }
    if (win) win.location.href = url; else window.location.href = url;
    setState("idle");
  }

  return (
    <>
      <a href="#" onClick={open} style={style}>{state === "loading" ? "Opening invoice…" : children}</a>
      {state === "error" && <div style={{ fontSize: 11, color: C.red, marginTop: 4, marginBottom: 8 }}>Could not open the invoice. Please try again.</div>}
    </>
  );
}

function useWindowWidth() {
  const [w, setW] = useState(window.innerWidth);
  useEffect(() => {
    const h = () => setW(window.innerWidth);
    window.addEventListener("resize", h);
    return () => window.removeEventListener("resize", h);
  }, []);
  return w;
}

function Badge({ type, value }) {
  const cfg = type === "priority" ? PRIORITY[value] : STATUS[value];
  if (!cfg) return null;
  return <span style={{ fontSize: 11, fontWeight: 600, padding: "3px 8px", borderRadius: 5, background: cfg.bg, color: cfg.color, whiteSpace: "nowrap" }}>{cfg.label}</span>;
}


function GhostBtn({ children, onClick, small }) {
  return (
    <button type="button" onClick={onClick} className={`m-btn m-btn-ghost${small ? " m-btn-small" : ""}`}
      style={{ borderColor: C.border, color: C.textSub, fontWeight: 500, fontFamily: "var(--m-font)" }}>{children}</button>
  );
}

// Reported → Assigned → Quoted → Approved → Resolved, from the ticket's recorded fields only (lib/maintenanceView).
// Skipped stages are drawn hollow and labelled "skipped"; nothing is shown as done that the ticket doesn't record.
function StageTimeline({ ticket, compact }) {
  const stages = ticketTimeline(ticket);
  const fmt = (iso) => iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "";
  return (
    <ol aria-label="Ticket progress" style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gridTemplateColumns: `repeat(${stages.length}, minmax(0,1fr))`, gap: 4 }}>
      {stages.map((s, i) => {
        const color = s.state === "done" ? C.green : s.state === "current" ? C.gold : C.textMuted;
        return (
          <li key={s.key} aria-label={`${s.label}: ${s.state === "done" ? `done${s.at ? ` ${fmt(s.at)}` : ""}` : s.state}`} style={{ minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
              <span aria-hidden="true" style={{ width: 10, height: 10, borderRadius: "50%", flexShrink: 0, background: s.state === "done" ? color : "transparent", border: `2px ${s.state === "skipped" ? "dashed" : "solid"} ${color}` }}/>
              {i < stages.length - 1 && <span aria-hidden="true" style={{ flex: 1, height: 2, background: s.state === "done" ? C.green : C.border, borderRadius: 1 }}/>}
            </div>
            <div style={{ fontSize: 11, fontWeight: s.state === "current" ? 700 : 500, color: s.state === "upcoming" || s.state === "skipped" ? C.textMuted : C.text, marginTop: 4, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{s.label}</div>
            {!compact && <div style={{ fontSize: 11, color: C.textMuted, whiteSpace: "nowrap" }}>{s.state === "skipped" ? "skipped" : s.state === "done" ? (fmt(s.at) || "done") : s.state === "current" ? "next" : ""}</div>}
          </li>
        );
      })}
    </ol>
  );
}

const money = (n) => `$${Number(n || 0).toLocaleString("en-US", { minimumFractionDigits: Number(n) % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;
const GROUP = {
  you:        { dot: C.amberFill },
  contractor: { dot: C.blue },
  resolved:   { dot: C.greenFill },
};
const PILL = {
  open: "amber", quote_submitted: "amber", pending_review: "amber", in_progress: "blue", resolved: "green",
};

// The cost kept on the ticket itself: the figure the Recorded cost card and the Cost Tracker add up.
function CostForm({ ticket, onSave, onClose }) {
  const [text, setText] = useState(() => String(ticket.cost ?? ticket.invoice_amount ?? ticket.quote_amount ?? ""));
  const [saving, setSaving] = useState(false), [error, setError] = useState("");
  async function submit(e) {
    e.preventDefault();
    const { ok, value } = parseCost(text);
    if (!ok) { setError("Enter an amount like 185 or 185.50."); return; }
    setSaving(true); setError("");
    const failed = await onSave(value);
    setSaving(false);
    if (failed) setError("The cost wasn't saved. Please try again."); else onClose();
  }
  return (
    <form onSubmit={submit} className="mt-cost-form">
      <label className="mt-money"><span aria-hidden="true">$</span>
        <input autoFocus inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} placeholder="0.00" aria-label="Cost of this ticket"/>
      </label>
      <button type="submit" className="mt-btn mt-primary" disabled={saving}>{saving ? "Saving…" : "Save cost"}</button>
      <button type="button" className="mt-btn" onClick={onClose}>Cancel</button>
      <span className="mt-hint" role={error ? "alert" : undefined} style={error ? { color: C.red } : undefined}>{error || "Shows in Cost Tracker. It doesn't add an expense to your books."}</span>
    </form>
  );
}

// One ticket: a quiet row that opens in place. The same card serves phone, tablet and desktop.
function TicketCard({ ticket, expanded, showProperty, vendorPhone, onToggle, onOpen, onAssign, onResolve, onApprove, onMoreWork, onMessage, onSaveCost, onPhoto }) {
  const [opened, setOpened] = useState(expanded);   // the details (and their photos) load the first time the row is opened
  if (expanded && !opened) setOpened(true);
  const [costing, setCosting] = useState(false);
  const priority = field(ticket, "priority"), status = field(ticket, "status"), group = ticketGroup(ticket);
  const next = nextAction(ticket);
  const tenantTel = telHref(ticket.tenants?.phone), vendorTel = telHref(vendorPhone);
  const panelId = `ticket-panel-${ticket.id}`;
  const place = [showProperty ? field(ticket, "property") : null, `Unit ${field(ticket, "unit")}`, displayName(field(ticket, "tenant"))].filter(Boolean).join(" · ");
  const category = categoryLabel(ticket.category), closed = resolvedOn(ticket);
  const photos = ticket.photos || [];
  return (
    <article className={`mt-ticket${expanded ? " open" : ""}`}>
      <div className="mt-line">
        <button type="button" className="mt-head" aria-expanded={expanded} aria-controls={panelId} onClick={onToggle}>
          <span className="mt-main">
            <span aria-hidden="true" className="mt-dot" style={{ background: GROUP[group].dot }}/>
            <span style={{ minWidth: 0 }}>
              <span className="mt-title">{field(ticket, "title")}
                {(priority === "high" || priority === "urgent" || ticket.is_emergency) && status !== "resolved" && <span className="mt-flag">{ticket.is_emergency ? "Emergency" : PRIORITY[priority].label}</span>}
              </span>
              <span className="mt-place">{place}</span>
            </span>
          </span>
          <span className="mt-tags">
            {category && <span className="mt-tag">{category}</span>}
            {ticket.vendor_name && <span className="mt-tag mt-vendor" title={`Contractor: ${ticket.vendor_name}`}>{ticket.vendor_name}</span>}
          </span>
          <span className="mt-facts">
            <span className={`mt-pill mt-${PILL[status] || "amber"}`}>{STATUS[status]?.label || status}</span>
            <span className="mt-when" title={`Reported ${field(ticket, "submittedAt")}${closed ? `, resolved ${closed.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}` : ""}`}>{agoLabel(closed || ticket.created_at)}</span>
            <span className="mt-cost" title={ticket.cost == null ? "No cost recorded" : "Recorded cost"} style={Number(ticket.cost) > 0 ? { color: C.text, fontWeight: 600 } : undefined}>{money(ticket.cost)}</span>
          </span>
        </button>
        <button type="button" className="mt-quick" onClick={onOpen}>Open details</button>
        <button type="button" className="mt-chev" tabIndex={-1} aria-hidden="true" onClick={onToggle}><ChevronDown size={17}/></button>
      </div>
      <div id={panelId} className="mt-panel" inert={!expanded}>
        <div>
          {opened && (
            <div className="mt-body">
              <div className="mt-col">
                {next && (
                  <p className="mt-next"><b style={{ color: next.tone === "urgent" ? C.red : next.owner === "you" ? C.amber : C.textSub }}>{next.owner === "you" ? "Next · you" : `Waiting · ${next.owner}`}</b>{next.label}</p>
                )}
                <div>
                  <h3>Issue</h3>
                  <p className="mt-text">{field(ticket, "description") || "No description was given."}</p>
                </div>
                {photos.length > 0 ? (
                  <div>
                    <h3>Photos</h3>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      {photos.map((p, i) => <SignedMaintenancePhoto key={i} urlOrPath={p} onClick={(src) => onPhoto({ paths: photos, src, index: i })} style={{ width: 72, height: 72, objectFit: "cover", borderRadius: 8, cursor: "pointer" }}/>)}
                    </div>
                  </div>
                ) : status !== "resolved" && missingPhotosNote(ticket) && <p className="mt-hint">{missingPhotosNote(ticket)}</p>}
              </div>
              <div className="mt-col">
                <div><h3>Progress</h3><StageTimeline ticket={ticket}/></div>
                <div>
                  <h3>Contractor</h3>
                  <p className="mt-text">{ticket.vendor_name || "Not assigned"}{ticket.scheduled_date ? ` · scheduled ${ticket.scheduled_date}${ticket.scheduled_time ? `, ${ticket.scheduled_time}` : ""}` : ""}</p>
                </div>
              </div>
              <div className="mt-actions">
                {costing ? <CostForm ticket={ticket} onSave={onSaveCost} onClose={() => setCosting(false)}/> : (<>
                  {status === "open" && !ticket.vendor_name && <button type="button" className="mt-btn mt-primary" onClick={onAssign}>Assign contractor</button>}
                  {status === "quote_submitted" && <button type="button" className="mt-btn mt-primary" onClick={onOpen}>Review quote</button>}
                  {status === "in_progress" && <button type="button" className="mt-btn mt-primary" onClick={onResolve}>Mark resolved</button>}
                  {status === "pending_review" && (<><button type="button" className="mt-btn mt-primary" onClick={onApprove}>Approve & close</button><button type="button" className="mt-btn" onClick={onMoreWork}>More work</button></>)}
                  <button type="button" className="mt-btn" onClick={() => setCosting(true)}>{ticket.cost == null ? "Log cost" : "Edit cost"}</button>
                  {ticket.tenant_id && <button type="button" className="mt-btn" onClick={onMessage}><MessageSquare size={15} aria-hidden="true"/>Message tenant</button>}
                  {tenantTel && <a className="mt-btn" href={tenantTel} aria-label={`Call tenant ${displayName(field(ticket, "tenant"))}`}><Phone size={15} aria-hidden="true"/>Tenant</a>}
                  {vendorTel && <a className="mt-btn" href={vendorTel} aria-label={`Call contractor ${ticket.vendor_name}`}><Phone size={15} aria-hidden="true"/>{ticket.vendor_name}</a>}
                  <button type="button" className="mt-btn mt-link" onClick={onOpen}>Open details</button>
                </>)}
              </div>
            </div>
          )}
        </div>
      </div>
    </article>
  );
}

// Resolved tickets per month: six small bars, the current month last.
function MonthBars({ months }) {
  const top = Math.max(1, ...months.map((m) => m.count));
  return (
    <span className="mt-bars" role="img" aria-label={`Resolved by month: ${months.map((m) => `${m.label} ${m.count}`).join(", ")}`}>
      {months.map((m, i) => <span key={i} title={`${m.label}: ${m.count}`} style={{ height: m.count ? `${Math.max(25, (m.count / top) * 100)}%` : 2, background: m.count ? C.greenFill : C.borderStrong }}/>)}
    </span>
  );
}

const MT_CSS = `
  .mt{color:${C.text};font-family:var(--m-font);}
  @media (min-width:2000px){.mt{zoom:1.2;}} @media (min-width:2400px){.mt{zoom:1.4;}} @media (min-width:2800px){.mt{zoom:1.6;}}
  .mt button,.mt a,.mt input,.mt select{font-family:inherit;}
  .mt :is(button,a,select,input):focus-visible{outline:2px solid ${C.focus};outline-offset:2px;}
  .mt-kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:16px;margin:18px 0 22px;}
  .mt-kpi{display:flex;flex-direction:column;background:${C.surface};border:none;border-radius:14px;box-shadow:${C.shadow};padding:16px 18px;text-align:left;color:inherit;cursor:pointer;transition:box-shadow .15s,transform .15s;}
  .mt-kpi:hover{box-shadow:${C.shadowHover};}
  .mt-kpi-top{display:flex;align-items:center;gap:8px;font-size:13px;color:${C.textSub};}
  .mt-dot{width:7px;height:7px;border-radius:50%;flex-shrink:0;}
  .mt-num{font-size:26px;font-weight:600;line-height:1.2;margin-top:8px;font-variant-numeric:tabular-nums;letter-spacing:-.01em;}
  .mt-sub{font-size:12.5px;color:${C.textMuted};margin-top:2px;}
  .mt-foot{display:flex;align-items:flex-end;gap:8px;height:22px;margin-top:12px;font-size:12px;color:${C.textMuted};white-space:nowrap;overflow:hidden;}
  .mt-calm{display:inline-flex;align-items:center;gap:5px;color:${C.green};font-weight:500;}
  .mt-track{flex:1;height:4px;border-radius:2px;background:${C.raised};overflow:hidden;margin-bottom:6px;}
  .mt-track span{display:block;height:100%;border-radius:2px;background:${C.blue};transition:width .15s;}
  .mt-bars{display:inline-flex;align-items:flex-end;gap:3px;height:20px;flex-shrink:0;} .mt-bars span{width:7px;border-radius:1.5px;}
  .mt-more{display:inline-flex;align-items:center;gap:4px;font-weight:500;color:${C.text};opacity:0;transition:opacity .15s;}
  .mt-kpi:hover .mt-more,.mt-kpi:focus-visible .mt-more{opacity:1;}
  @media (hover:none){.mt-more{opacity:1;}}
  .mt-tabs{display:flex;gap:22px;border-bottom:1px solid ${C.hairline};}
  .mt-tab{min-height:42px;padding:0;background:none;border:none;border-bottom:2px solid transparent;margin-bottom:-1px;font-size:14px;font-weight:500;color:${C.textMuted};cursor:pointer;transition:color .15s;}
  .mt-tab:hover{color:${C.text};} .mt-tab[aria-selected="true"]{color:${C.text};font-weight:600;border-bottom-color:${C.text};}
  .mt-strip{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:14px 0 12px;padding:6px;border-radius:12px;background:${C.raised};}
  .mt-seg{display:flex;gap:2px;}
  .mt-seg button{min-height:34px;padding:0 13px;border:none;border-radius:8px;background:transparent;font-size:13px;font-weight:500;color:${C.textSub};cursor:pointer;transition:background .15s,color .15s;white-space:nowrap;}
  .mt-seg button:hover{color:${C.text};} .mt-seg button[aria-pressed="true"]{background:${C.surface};color:${C.text};box-shadow:${C.shadow};}
  .mt-seg i{font-style:normal;margin-left:6px;color:${C.textMuted};font-variant-numeric:tabular-nums;}
  .mt-select{position:relative;display:inline-flex;align-items:center;color:${C.textSub};}
  .mt-select select{appearance:none;-webkit-appearance:none;field-sizing:content;min-height:34px;padding:0 32px 0 12px;border:none;border-radius:8px;background:transparent;color:inherit;font-size:13px;font-weight:500;cursor:pointer;}
  .mt-select select:hover{background:rgba(${C.veil},0.05);} .mt-select select option{background:${C.surface};color:${C.text};}
  .mt-select.on select{background:${C.surface};color:${C.text};box-shadow:${C.shadow};}
  .mt-select svg{position:absolute;right:10px;pointer-events:none;}
  .mt-search{display:flex;align-items:center;gap:8px;flex:0 1 340px;margin-left:auto;min-height:36px;padding:0 12px;border-radius:9px;background:${C.surface};color:${C.textMuted};}
  .mt-search:focus-within{box-shadow:0 0 0 2px ${C.focus};}
  .mt-search input{flex:1;min-width:0;border:none;outline:none!important;background:transparent;color:${C.text};font-size:13.5px;}
  .mt-ticket{background:${C.surface};border-radius:12px;box-shadow:${C.shadow};margin-bottom:8px;overflow:hidden;transition:background .15s,box-shadow .15s;}
  .mt-ticket:not(.open):hover{background:${C.scheme === "light" ? "#F9F8F4" : C.raised};box-shadow:${C.shadowHover};}
  .mt-line{display:flex;align-items:center;}
  .mt-head{flex:1;min-width:0;display:grid;grid-template-columns:minmax(0,6fr) minmax(0,3fr) auto;gap:20px;align-items:center;min-height:64px;padding:12px 8px 12px 18px;border:none;background:transparent;text-align:left;color:inherit;cursor:pointer;border-radius:12px;}
  .mt .mt-head:focus-visible{outline-offset:-3px;}
  .mt-main{display:flex;gap:12px;min-width:0;} .mt-main .mt-dot{margin-top:7px;}
  .mt-title{display:block;font-size:14.5px;font-weight:600;overflow-wrap:anywhere;}
  .mt-place{display:block;font-size:13px;color:${C.textMuted};margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
  .mt-flag{margin-left:8px;font-size:12px;font-weight:600;color:${C.red};}
  .mt-tags{display:flex;gap:6px;min-width:0;}
  .mt-tag{font-size:12px;color:${C.textSub};background:${C.raised};border-radius:6px;padding:3px 8px;white-space:nowrap;} .mt-vendor{overflow:hidden;text-overflow:ellipsis;}
  .mt-facts{display:grid;grid-template-columns:112px 68px 72px;gap:12px;align-items:center;font-size:13px;color:${C.textMuted};font-variant-numeric:tabular-nums;}
  .mt-when,.mt-cost{text-align:right;white-space:nowrap;}
  .mt-pill{justify-self:end;font-size:12px;font-weight:500;padding:3px 9px;border-radius:999px;white-space:nowrap;}
  .mt-green{background:${C.greenSoft};color:${C.green};} .mt-amber{background:${C.amberSoft};color:${C.amber};} .mt-blue{background:${C.scheme === "light" ? "#E8EDFB" : "rgba(74,154,232,0.16)"};color:${C.blue};}
  .mt-quick{flex-shrink:0;min-height:32px;padding:0 10px;border:none;border-radius:8px;background:transparent;font-size:12.5px;font-weight:500;color:${C.text};cursor:pointer;opacity:0;transition:opacity .15s,background .15s;}
  .mt-ticket:hover .mt-quick,.mt-quick:focus-visible{opacity:1;} .mt-quick:hover{background:rgba(${C.veil},0.06);} .mt-ticket.open .mt-quick{visibility:hidden;}
  .mt-chev{flex-shrink:0;display:flex;align-items:center;justify-content:center;width:32px;height:32px;margin:0 12px 0 4px;border:none;border-radius:8px;background:transparent;color:${C.textMuted};cursor:pointer;transition:background .15s,color .15s;}
  .mt-chev svg{transition:transform .15s;} .mt-ticket.open .mt-chev svg{transform:rotate(180deg);} .mt-ticket:hover .mt-chev{color:${C.text};} .mt-chev:hover{background:rgba(${C.veil},0.06);}
  .mt-panel{display:grid;grid-template-rows:0fr;opacity:0;transition:grid-template-rows .15s ease-out,opacity .15s;} .mt-panel>div{overflow:hidden;min-height:0;}
  .mt-ticket.open .mt-panel{grid-template-rows:1fr;opacity:1;animation:mt-open .15s ease-out;}
  @keyframes mt-open{from{grid-template-rows:0fr;opacity:0;}}
  .mt-body{display:grid;grid-template-columns:minmax(0,7fr) minmax(0,5fr);gap:20px 32px;margin:0 18px;padding:18px 0;border-top:1px solid ${C.hairline};}
  .mt-col{display:flex;flex-direction:column;gap:16px;min-width:0;}
  .mt-body h3{margin:0 0 6px;font-size:12px;font-weight:500;color:${C.textMuted};}
  .mt-text{margin:0;font-size:13.5px;line-height:1.55;overflow-wrap:anywhere;white-space:pre-line;}
  .mt-next{margin:0;font-size:13.5px;line-height:1.5;padding:10px 12px;border-radius:9px;background:${C.raised};} .mt-next b{font-weight:600;font-size:12.5px;margin-right:8px;}
  .mt-actions{grid-column:1/-1;display:flex;gap:8px;flex-wrap:wrap;align-items:center;padding-top:16px;border-top:1px solid ${C.hairline};}
  .mt-btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:36px;padding:0 13px;border:none;border-radius:9px;background:${C.raised};color:${C.text};font-size:13px;font-weight:500;text-decoration:none;cursor:pointer;transition:background .15s;}
  .mt-btn:hover{background:${C.border};} .mt-btn:disabled{opacity:.6;cursor:default;} .mt-primary{background:${C.primary};color:${C.onPrimary};} .mt-primary:hover{background:${C.primary};opacity:.88;}
  .mt-link{background:transparent;margin-left:auto;}
  .mt-cost-form{display:flex;gap:8px;flex-wrap:wrap;align-items:center;}
  .mt-money{display:flex;align-items:center;gap:4px;min-height:36px;width:130px;padding:0 12px;border-radius:9px;background:${C.raised};font-size:14px;} .mt-money input{width:100%;min-width:0;border:none;outline:none!important;background:transparent;color:${C.text};font-size:14px;font-variant-numeric:tabular-nums;} .mt-money:focus-within{box-shadow:0 0 0 2px ${C.focus};}
  .mt-hint{margin:0;font-size:12.5px;color:${C.textMuted};}
  .mt-empty{text-align:center;padding:36px 20px;border-radius:12px;background:${C.surface};box-shadow:${C.shadow};font-size:14px;color:${C.textSub};}
  .m-chip{display:inline-flex;align-items:center;gap:7px;min-height:40px;padding:0 14px;border-radius:9px;background:${C.raised};color:${C.text};font-size:13px;font-weight:500;text-decoration:none;} .m-chip:hover{background:${C.border};}
  .m-row:hover td{background:${C.raised}!important;}
  @media (max-width:1100px){ .mt-kpis{grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;} .mt-quick{display:none;} }
  @media (max-width:1024px){ .mt-tab,.mt-seg button,.mt-select select,.mt-search,.mt-btn,.mt-money,.m-chip{min-height:44px;} .mt-chev{width:44px;height:44px;margin:0 4px 0 0;} }
  @media (max-width:767px){
    .mt-kpi{padding:14px;} .mt-num{font-size:22px;} .mt-strip{gap:6px;} .mt-seg{flex:1 1 100%;} .mt-seg button{flex:1;padding:0 6px;} .mt-select{flex:1 1 100%;} .mt-select select{width:100%;} .mt-search{flex:1 1 100%;margin-left:0;} .mt-search input{font-size:16px;}
    .mt-head{grid-template-columns:minmax(0,1fr);gap:8px;padding:14px 4px 14px 16px;} .mt-tags{display:none;} .mt-facts{display:flex;gap:10px;padding-left:19px;} .mt-place{white-space:normal;}
    .mt-body{grid-template-columns:minmax(0,1fr);margin:0 16px;} .mt-actions .mt-btn{flex:1 1 auto;} .mt-link{margin-left:0;} .mt-money input{font-size:16px;}
  }
  @media (prefers-reduced-motion:reduce){ .mt *{transition:none!important;animation:none!important;} }
`;

function field(ticket, key) {
  const map = {
    submittedAt: ticket.created_at ? new Date(ticket.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "—",
    updatedAt:   ticket.updated_at ? new Date(ticket.updated_at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "—",
    property:    ticket.units?.properties?.name || "—",
    unit:        ticket.units?.unit_number || "—",
    tenant:      ticket.tenants?.name || "Unknown",
    category:    ticket.category || "other",
    title:       ticket.title || "Untitled",
    description: ticket.description || "",
    priority:    ticket.priority || "normal",
    status:      ticket.status || "open",
    vendor:      ticket.vendor_name || null,
    scheduled:   ticket.scheduled_date || null,
    cost:        ticket.cost || null,
    notes:       ticket.notes || "",
  };
  return map[key];
}

export default function LandlordMaintenance() {
  const width    = useWindowWidth();
  const isMobile = width < 768;
  const navigate = useNavigate();
  const { id: routeTicketId } = useParams();
  const { selectedPropertyId, selectedName: scopeName, isAll: scopeAll, options } = usePropertyScope();
  // With one property there is nothing to choose: the top bar shows its name, so this page does too.
  const only = scopeAll && options.length === 1 ? options[0] : null;
  const isAll = scopeAll && !only, selectedName = only ? only.name : scopeName;
  const scopedLoad = useScopedLoad("maintenance", loadTickets);

  const [activeTab, setActiveTab]       = useState("Requests");
  const [statusFilter, setStatusFilter] = useState("all");
  const [search, setSearch]             = useState("");
  const [selected, setSelected]         = useState(null);
  const [expandedId, setExpandedId]     = useState(null);
  // Local optimistic edits sit on top of the loaded list and are dropped when a fresh load (or another scope) arrives.
  const [override, setOverride]         = useState(null);   // { base, list }
  const tickets = override && override.base === scopedLoad.data ? override.list : (scopedLoad.data?.tickets || []);
  const setTickets = (fn) => setOverride((o) => {
    const current = o && o.base === scopedLoad.data ? o.list : (scopedLoad.data?.tickets || []);
    return { base: scopedLoad.data, list: typeof fn === "function" ? fn(current) : fn };
  });
  const loading    = scopedLoad.loading && !scopedLoad.data;
  const fetchError = scopedLoad.error;
  const fetchTickets = scopedLoad.reload;
  const vendorsByName = new Map((scopedLoad.data?.vendors || []).map((v) => [String(v.name || "").trim().toLowerCase(), v]));
  const [notes, setNotes]               = useState("");
  const [saving, setSaving]             = useState(false);
  const [lightbox, setLightbox]         = useState(null);
  const [comments, setComments]         = useState([]);
  const [newComment, setNewComment]     = useState("");
  const [visibility, setVisibility]     = useState("hidden");
  const [posting, setPosting]           = useState(false);
  const [showConfirm, setShowConfirm]   = useState(false);
  const [vendorTicket, setVendorTicket]   = useState(null);
  const [rejectTicket, setRejectTicket]   = useState(null);
  const [rejectNotes, setRejectNotes]     = useState("");
  const [rejecting, setRejecting]         = useState(false);
  // Escape closes the top-most layer only: the dialogs and photo viewer sit above the drawer.
  const showConfirmRef = useRef(false), otherOpenRef = useRef(false);
  useEffect(() => { showConfirmRef.current = showConfirm; otherOpenRef.current = !!(rejectTicket || vendorTicket || lightbox); }, [showConfirm, rejectTicket, vendorTicket, lightbox]);

  // Missed-alert safety net: LandlordLayout runs the safety sweep on every management page.
  // The scoped loader fetches on mount and on every scope change; local edits update `tickets` optimistically.

  // Scope change: close the drawer and collapse cards (a ticket from the old scope must not stay open); keep the status
  // filter and search, which mean the same thing in every scope.
  const firstScope = useRef(true);
  useEffect(() => {
    if (firstScope.current) { firstScope.current = false; return; }
    setSelected(null); setExpandedId(null);
    if (routeTicketId) navigate("/landlord/maintenance", { replace: true });
  }, [selectedPropertyId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Deep link /landlord/maintenance/:id (from the dashboard) opens that ticket's drawer once it is loaded.
  useEffect(() => {
    if (!routeTicketId || !tickets.length) return;
    const t = tickets.find((x) => x.id === routeTicketId);
    if (t && selected?.id !== t.id) openDetail(t, { fromRoute: true });
  }, [routeTicketId, tickets]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (selected) fetchComments(selected.id); }, [selected?.id]);

  // Drawer: Escape closes; focus moves into it and back to the card that opened it; list position is untouched
  // because the list stays mounted underneath.
  const drawerRef = useRef(null), openerRef = useRef(null);
  function openDetail(ticket, { fromRoute } = {}) {
    if (!fromRoute) openerRef.current = document.activeElement;
    setSelected(ticket); setNotes(field(ticket, "notes")); setNewComment(""); setVisibility("hidden");
  }
  function closeDetail() {
    setSelected(null);
    if (routeTicketId) navigate("/landlord/maintenance", { replace: true });
    const el = openerRef.current; openerRef.current = null;
    if (el?.isConnected) setTimeout(() => el.focus(), 0);
  }
  useEffect(() => {
    if (!selected) return;
    drawerRef.current?.focus();
    const onKey = (e) => { if (e.key === "Escape" && !showConfirmRef.current && !otherOpenRef.current) closeDetail(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Vendor link + PIN are not readable from the ticket row (tenants share the database role): landlord-only RPC.
  const [vendorAccess, setVendorAccess] = useState(null);
  useEffect(() => {
    let live = true;
    if (!selected?.id || !(selected.vendor_token_expires_at || selected.vendor_name)) return;
    supabase.rpc("landlord_vendor_access", { p_request: selected.id }).then(({ data }) => {
      const row = Array.isArray(data) ? data[0] : data;
      if (live && row?.vendor_token) setVendorAccess({ ticketId: selected.id, ...row });
    });
    return () => { live = false; };
  }, [selected?.id, selected?.vendor_token_expires_at, selected?.vendor_name]);

  async function fetchComments(requestId) {
    const { data } = await supabase.from("maintenance_comments").select("*").eq("request_id", requestId).order("created_at", { ascending: true });
    setComments(data || []);
  }

  async function approveQuote(ticket) {
    await supabase.from("maintenance_requests").update({
      status: "in_progress",
      quote_approved_at: new Date().toISOString(),
      quote_approved_by: "Property Manager",
      nte_amount: ticket.quote_amount,
    }).eq("id", ticket.id);
    setTickets(prev => prev.map(t => t.id === ticket.id ? { ...t, status: "in_progress", quote_approved_at: new Date().toISOString(), nte_amount: ticket.quote_amount } : t));
    if (selected?.id === ticket.id) setSelected(prev => ({ ...prev, status: "in_progress", quote_approved_at: new Date().toISOString() }));
    // The server emails the vendor on record (or skips if there is none).
    notifyVendorApproved({ ticketId: ticket.id, stage: "quote" });
  }

  async function approveTicket(ticket) {
    await updateStatus(ticket.id, "resolved");
    if (selected?.id === ticket.id) setSelected(prev => ({ ...prev, status: "resolved" }));

    // Re-fetch ticket fresh to get latest vendor_email and invoice data
    const { data: freshRow } = await supabase
      .from("maintenance_requests")
      .select(`${STAFF_TICKET_COLUMNS}, units(property_id, properties(name))`)
      .eq("id", ticket.id)
      .single();

    const freshTicket = withPrivate(freshRow);

    // Auto-log expense
    const invoiceAmount = freshTicket?.invoice_notes ? parseFloat(freshTicket.invoice_notes) : (freshTicket?.invoice_amount || freshTicket?.quote_amount || null);
    if (invoiceAmount && freshTicket?.units?.property_id) {
      await supabase.from("expenses").insert({
        property_id:            freshTicket.units.property_id,
        unit_id:                freshTicket.unit_id,
        maintenance_request_id: freshTicket.id,
        category:               "maintenance",
        description:            freshTicket.title,
        amount:                 invoiceAmount,
        vendor_name:            freshTicket.vendor_name,
        date:                   new Date().toISOString().split("T")[0],
      });
    }

    // The server emails the vendor on record (ticket vendor_email, else the vendors table), or skips.
    if (freshTicket?.vendor_name || freshTicket?.vendor_token_expires_at) notifyVendorApproved({ ticketId: ticket.id, stage: "work" });
  }

  async function submitRejection() {
    if (!rejectTicket) return;
    setRejecting(true);
    await supabase.from("maintenance_requests").update({ status: "in_progress" }).eq("id", rejectTicket.id);
    const { data: rework } = await supabase.from("maintenance_comments").insert({
      request_id:        rejectTicket.id,
      body:              `PM requested more work: ${rejectNotes}`,
      author_name:       "Property Manager",
      author_type:       "pm_to_vendor", // hidden from the tenant, shown to the vendor (api/vendor-ticket.js)
      visible_to_tenant: false,
    }).select("id").single();
    setTickets(prev => prev.map(t => t.id === rejectTicket.id ? { ...t, status: "in_progress" } : t));
    // The server emails the vendor the saved request with the vendor link it builds itself.
    if (rework?.id) notifyVendorMoreWork({ ticketId: rejectTicket.id, commentId: rework.id });
    setRejecting(false);
    setRejectTicket(null);
    setRejectNotes("");
    if (selected?.id === rejectTicket.id) setSelected(prev => ({ ...prev, status: "in_progress" }));
  }

  async function updateStatus(id, newStatus) {
    const now = new Date().toISOString();
    // The resolved date is what "Resolved in <month>" and the average time to close are counted from.
    const patch = { status: newStatus, updated_at: now, resolved_at: newStatus === "resolved" ? now : null };
    const { error } = await supabase.from("maintenance_requests").update(patch).eq("id", id);
    if (!error) {
      setTickets(prev => prev.map(t => t.id === id ? { ...t, ...patch } : t));
      if (selected?.id === id) setSelected(prev => ({ ...prev, ...patch }));
      const ticket = tickets.find(t => t.id === id);
      if (ticket?.tenant_id) notifyTicketStatusUpdate({ ticketId: id });
    }
  }

  // The ticket's own cost. updated_at is left alone: it stands in for the resolved date on older tickets.
  async function saveCost(id, cost) {
    const { data, error } = await supabase.from("maintenance_private").upsert([{ request_id: id, cost, updated_at: new Date().toISOString() }], { onConflict: "request_id" }).select("request_id");
    if (error || !data?.length) return true;
    setTickets(prev => prev.map(t => t.id === id ? { ...t, cost } : t));
    return false;
  }

  function handlePostComment() {
    if (!newComment.trim()) return;
    if (visibility === "visible") setShowConfirm(true);
    else postComment();
  }

  async function postComment() {
    setShowConfirm(false); setPosting(true);
    const { data: { user } } = await supabase.auth.getUser();
    const { data: saved } = await supabase.from("maintenance_comments").insert({
      request_id: selected.id, author_id: user.id,
      author_name: "Property Manager", body: newComment.trim(),
      visible_to_tenant: visibility === "visible",
    }).select("id").single();
    if (visibility === "visible" && saved?.id && selected.tenant_id) notifyTenantNewComment({ ticketId: selected.id, commentId: saved.id });
    setNewComment("");
    await fetchComments(selected.id);
    setPosting(false);
  }

  const now             = new Date();
  const openCount       = tickets.filter(t => t.status === "open").length;
  const pendingReviewCount = tickets.filter(t => t.status === "pending_review").length;
  const quoteCount      = tickets.filter(t => t.status === "quote_submitted").length;
  const inProgressCount = tickets.filter(t => t.status === "in_progress").length;
  const resolvedCount   = tickets.filter(t => t.status === "resolved").length;
  const months          = resolvedByMonth(tickets, now);
  const resolvedMonth   = months[months.length - 1].count;
  const needsYou        = tickets.filter(t => ticketGroup(t) === "you").length;
  const withContractor  = tickets.filter(t => ticketGroup(t) === "contractor").length;
  const costRows        = tickets.filter(t => Number(t.cost) > 0);
  const totalCost       = costRows.reduce((sum, t) => sum + Number(t.cost || 0), 0);
  const yearCost        = costRows.filter(t => (resolvedOn(t) || new Date(t.updated_at || t.created_at)).getFullYear() === now.getFullYear()).reduce((sum, t) => sum + Number(t.cost || 0), 0);
  const activeCount     = tickets.length - resolvedCount;

  const q = search.trim().toLowerCase();
  const filtered = tickets.filter(t => {
    const matchStatus = statusFilter === "all" || (statusFilter === "active" ? t.status !== "resolved" : ["you", "contractor"].includes(statusFilter) ? ticketGroup(t) === statusFilter : t.status === statusFilter);
    const matchSearch = !q || [field(t, "title"), field(t, "tenant"), field(t, "unit"), field(t, "property"), t.vendor_name || ""].some(v => String(v).toLowerCase().includes(q));
    return matchStatus && matchSearch;
  });

  // Under the status menu: only what is still active can be narrowed further.
  const REFINE = [["you", "Needs you", needsYou], ["contractor", "With contractor", withContractor], ["open", "Open", openCount], ["quote_submitted", "Quote in", quoteCount], ["in_progress", "In progress", inProgressCount], ["pending_review", "Waiting for review", pendingReviewCount]];
  const refined = REFINE.some(([k]) => k === statusFilter);
  const segment = refined ? "active" : statusFilter;
  const showFilter = (f) => { setActiveTab("Requests"); setStatusFilter(f); };
  const mine = (st) => tickets.filter((t) => t.status === st && ticketGroup(t) === "you").length;
  const yourTurn = [[mine("open"), "to assign"], [mine("quote_submitted"), "to approve"], [mine("pending_review"), "to review"]].filter(([n]) => n).map(([n, label]) => `${n} ${label}`).join(" · ");
  const stats = [
    { label: "Needs you", value: needsYou, sub: "To assign, approve or review", dot: C.amberFill, go: () => showFilter("you"),
      foot: needsYou === 0 ? <span className="mt-calm"><Check size={14} aria-hidden="true"/>All clear</span> : yourTurn },
    { label: "In progress", value: withContractor, sub: "Contractor working", dot: C.blue, go: () => showFilter("contractor"),
      foot: <span className="mt-track" aria-hidden="true"><span style={{ width: `${activeCount ? (withContractor / activeCount) * 100 : 0}%` }}/></span> },
    { label: "Resolved", value: resolvedMonth, sub: `in ${now.toLocaleDateString("en-US", { month: "long" })}`, dot: C.greenFill, go: () => showFilter("resolved"),
      foot: <><MonthBars months={months}/><span>{resolvedCount} all time</span></> },
    { label: "Recorded cost", value: money(yearCost), sub: `YTD ${now.getFullYear()}`, dot: C.gold, go: () => setActiveTab("Cost Tracker"),
      foot: <span className="mt-more">View Cost Tracker <ArrowRight size={13} aria-hidden="true"/></span> },
  ];

  function exportCostsCsv() {
    const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const rows = [["Property", "Unit", "Issue", "Contractor", "Cost (USD)", "Status", "Updated"]]
      .concat(costRows.map(t => [field(t, "property"), field(t, "unit"), field(t, "title"), t.vendor_name || "", Number(t.cost).toFixed(2), t.status, (t.updated_at || t.created_at || "").slice(0, 10)]));
    const blob = new Blob([rows.map(r => r.map(esc).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `maintenance-costs-${isAll ? "all-properties" : selectedName.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}-${now.toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  return (
    <LandlordLayout openMaintenance={activeCount} unreadMessages={0}>
      <style>{`
        ${MT_CSS}
      `}</style>

      <div className="m-page">
      <div className="mt">

        <div>
          <h1 style={{ fontFamily: "var(--m-font)", fontSize: "var(--m-fs-title)", fontWeight: 600, margin: 0 }}>Maintenance</h1>
          <div style={{ fontSize: 13, color: C.textSub, marginTop: 3 }}>
            {loading ? <span className="m-late">Loading…</span> : `${activeCount} active ticket${activeCount === 1 ? "" : "s"} · ${selectedName}`}
          </div>
        </div>

        {fetchError && (
          <div role="alert" style={{ background: "rgba(240,112,112,0.1)", border: "1px solid rgba(240,112,112,0.35)", borderRadius: 10, padding: "12px 16px", marginBottom: 20, fontSize: 13, color: C.red, display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
            Tickets couldn't load: {fetchError}
            <button type="button" onClick={fetchTickets} className="m-btn m-btn-ghost m-btn-small" style={{ color: C.red, borderColor: "rgba(240,112,112,0.4)" }}>Retry</button>
          </div>
        )}

        {/* Each card opens what it counts */}
        <div className="mt-kpis">
          {stats.map((s) => (
            <button key={s.label} type="button" className="mt-kpi" onClick={s.go}>
              <span className="mt-kpi-top"><span aria-hidden="true" className="mt-dot" style={{ background: s.dot }}/>{s.label}</span>
              <span className="mt-num">{loading ? "—" : s.value}</span>
              <span className="mt-sub">{s.sub}</span>
              <span className="mt-foot">{!loading && s.foot}</span>
            </button>
          ))}
        </div>

        <div role="tablist" aria-label="Maintenance views" className="mt-tabs">
          {["Requests", "Cost Tracker"].map(tab => (
            <button key={tab} role="tab" aria-selected={activeTab === tab} type="button" className="mt-tab" onClick={() => setActiveTab(tab)}>{tab}</button>
          ))}
        </div>

        {/* ── Requests tab ── */}
        {activeTab === "Requests" && (
          <>
            <div className="mt-strip">
              <div className="mt-seg" role="group" aria-label="Show tickets">
                {[["all", "All", tickets.length], ["active", "Active", activeCount], ["resolved", "Resolved", resolvedCount]].map(([f, label, n]) => (
                  <button key={f} type="button" aria-pressed={segment === f} onClick={() => setStatusFilter(f)}>{label}{!loading && <i>{n}</i>}</button>
                ))}
              </div>
              <span className={`mt-select${refined ? " on" : ""}`}>
                <select aria-label="Filter by status" value={refined ? statusFilter : ""} onChange={(e) => setStatusFilter(e.target.value || "active")}>
                  <option value="">{refined ? "Any status" : "Status"}</option>
                  {REFINE.map(([k, label, n]) => <option key={k} value={k}>{label} ({n})</option>)}
                </select>
                <ChevronDown size={14} aria-hidden="true"/>
              </span>
              <label className="mt-search">
                <Search size={15} aria-hidden="true"/>
                <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search issue, tenant, unit…" aria-label="Search tickets by issue, tenant, unit or contractor"/>
              </label>
            </div>

            {loading && (
              <>
                <style>{`@keyframes m-shimmer{0%{opacity:.25}50%{opacity:.5}100%{opacity:.25}}`}</style>
                {[1,2,3,4].map(i=>(
                  <div key={i} style={{ display:"flex",alignItems:"center",gap:12,padding:"14px 16px",borderBottom:`1px solid ${C.border}`,animation:`m-shimmer 1.5s ease-in-out infinite`,animationDelay:`${i*.08}s` }}>
                    <div style={{ width:36,height:36,borderRadius:8,background:C.raised,flexShrink:0 }}/>
                    <div style={{ flex:1 }}>
                      <div style={{ height:13,width:"50%",borderRadius:4,background:C.raised,marginBottom:6 }}/>
                      <div style={{ height:11,width:"30%",borderRadius:4,background:C.raised }}/>
                    </div>
                    <div style={{ height:22,width:70,borderRadius:20,background:C.raised }}/>
                  </div>
                ))}
              </>
            )}
            {!loading && filtered.length === 0 && (
              <div className="mt-empty">
                {tickets.length === 0 ? `No maintenance requests${isAll ? "" : " for this property"} yet.` : q ? "No tickets match your search." : segment === "active" ? "Nothing here. No tickets are waiting." : "No tickets match these filters."}
              </div>
            )}

            {!loading && filtered.map(ticket => (
              <TicketCard key={ticket.id} ticket={ticket} expanded={expandedId === ticket.id} showProperty={isAll}
                vendorPhone={vendorsByName.get(String(ticket.vendor_name || "").trim().toLowerCase())?.phone}
                onToggle={() => setExpandedId(expandedId === ticket.id ? null : ticket.id)}
                onOpen={() => openDetail(ticket)}
                onAssign={() => setVendorTicket(ticket)}
                onResolve={() => updateStatus(ticket.id, "resolved")}
                onApprove={() => approveTicket(ticket)}
                onMoreWork={() => { setRejectTicket(ticket); setRejectNotes(""); }}
                onMessage={() => navigate("/landlord/messages", { state: { tenantId: ticket.tenant_id } })}
                onSaveCost={(cost) => saveCost(ticket.id, cost)} onPhoto={setLightbox} />
            ))}
          </>
        )}

        {/* ── Cost Tracker tab ── */}
        {activeTab === "Cost Tracker" && (
          <div style={{ background: C.surface, boxShadow: C.shadow, borderRadius: 14, overflow: "hidden", marginTop: 14 }}>
            <div style={{ padding: "12px 16px", borderBottom: `1px solid ${C.border}`, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
              <div>
                <div style={{ fontSize: 14, fontWeight: 600, color: C.text }}>Recorded cost by ticket</div>
                <div style={{ fontSize: 12, color: C.textSub, marginTop: 2 }}>{selectedName} · costs entered on tickets, not a ledger</div>
              </div>
              <button type="button" className="mt-btn" onClick={exportCostsCsv}><Download size={15} aria-hidden="true"/>Export CSV</button>
            </div>
            {costRows.length === 0 && <div style={{ padding: 24, fontSize: 13, color: C.textSub, textAlign: "center" }}>No costs recorded{isAll ? "" : " for this property"} yet.</div>}
            {costRows.length > 0 && (isMobile ? (
              <div>
                {costRows.map(t => (
                  <div key={t.id} style={{ padding: "12px 16px", borderBottom: `1px solid ${C.border}`, display: "flex", justifyContent: "space-between", gap: 12 }}>
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 14, fontWeight: 600, color: C.text, overflowWrap: "anywhere" }}>{field(t, "title")}</div>
                      <div style={{ fontSize: 12, color: C.textSub, marginTop: 2 }}>{[isAll ? field(t, "property") : null, `Unit ${field(t, "unit")}`, t.vendor_name, field(t, "updatedAt")].filter(Boolean).join(" · ")}</div>
                    </div>
                    <div style={{ fontSize: 14, fontWeight:600, color: C.text, whiteSpace: "nowrap" }}>{money(t.cost)}</div>
                  </div>
                ))}
                <div style={{ padding: "12px 16px", display: "flex", justifyContent: "space-between", background: C.raised, fontWeight:600 }}>
                  <span>Total</span><span style={{ color: C.gold }}>{money(totalCost)}</span>
                </div>
              </div>
            ) : (
              <div style={{ overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse" }}>
                  <thead>
                    <tr>
                      {["Property", "Unit", "Issue", "Contractor", "Cost", "Updated"].map(h => (
                        <th key={h} scope="col" style={{ fontSize:12, fontWeight: 600, color: C.textSub, padding: "10px 16px", textAlign: h === "Cost" ? "right" : "left", borderBottom: `1px solid ${C.border}`, background: C.raised, whiteSpace: "nowrap" }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {costRows.map(t => (
                      <tr key={t.id} className="m-row">
                        <td style={{ padding: "11px 16px", fontSize: 13, color: C.text, borderBottom: `1px solid ${C.border}` }}>{field(t, "property")}</td>
                        <td style={{ padding: "11px 16px", fontSize: 13, color: C.textSub, borderBottom: `1px solid ${C.border}` }}>Unit {field(t, "unit")}</td>
                        <td style={{ padding: "11px 16px", fontSize: 13, color: C.text, borderBottom: `1px solid ${C.border}` }}>{field(t, "title")}</td>
                        <td style={{ padding: "11px 16px", fontSize: 13, color: C.textSub, borderBottom: `1px solid ${C.border}` }}>{field(t, "vendor") || "—"}</td>
                        <td style={{ padding: "11px 16px", fontSize: 13, color: C.text, fontWeight: 600, borderBottom: `1px solid ${C.border}`, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{money(t.cost)}</td>
                        <td style={{ padding: "11px 16px", fontSize: 13, color: C.textSub, borderBottom: `1px solid ${C.border}` }}>{field(t, "updatedAt")}</td>
                      </tr>
                    ))}
                    <tr>
                      <td colSpan={4} style={{ padding: "11px 16px", fontSize: 13, fontWeight:600, color: C.text, background: C.raised }}>Total</td>
                      <td style={{ padding: "11px 16px", fontSize: 14, fontWeight:600, color: C.gold, background: C.raised, textAlign: "right" }}>{money(totalCost)}</td>
                      <td style={{ background: C.raised }} />
                    </tr>
                  </tbody>
                </table>
              </div>
            ))}
          </div>
        )}
      </div>
      </div>

      {/* ── Detail drawer: slide-over on desktop, full-height sheet on phones ── */}
      {selected && (
        <>
        <div className="m-scrim" onClick={closeDetail} />
        <div ref={drawerRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="ticket-drawer-title" className="m-drawer"
          style={{ background: C.surface, borderLeft: `1px solid ${C.border}`, outline: "none" }}>
          <div style={{ position: "relative" }}>

            <div style={{ background: C.raised, borderBottom: `1px solid ${C.border}`, padding: "16px 20px", position: "sticky", top: 0, zIndex: 2 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
                <div style={{ minWidth: 0 }}>
                  <h2 id="ticket-drawer-title" style={{ fontSize: 17, fontWeight: 600, color: C.text, margin: "0 0 4px", overflowWrap: "anywhere" }}>{field(selected, "title")}</h2>
                  <div style={{ fontSize: 12, color: C.textSub }}>{field(selected, "property")} · Unit {field(selected, "unit")} · {field(selected, "tenant")}</div>
                </div>
                <button type="button" onClick={closeDetail} aria-label="Close ticket details" style={{ flexShrink: 0, width: 44, height: 44, background: C.surface, border: `1px solid ${C.border}`, color: C.textSub, borderRadius: 10, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center" }}><X size={18} aria-hidden="true"/></button>
              </div>
              <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
                <Badge type="priority" value={field(selected, "priority")} />
                <Badge type="status" value={field(selected, "status")} />
                {field(selected, "vendor") && <span style={{ fontSize: 11, fontWeight: 600, padding: "3px 8px", borderRadius: 5, background: `${C.blue}18`, color: C.blue }}>{field(selected, "vendor")}</span>}
              </div>
              {vendorAccess?.ticketId === selected.id && vendorAccess.vendor_token && (
                <div style={{ marginTop: 12, padding: "10px 14px", background: C.raised, border: `1px solid ${C.border}`, borderRadius: 8, display: "flex", alignItems: "center", gap: 10 }}>
                  <div style={{ flex: 1, fontSize: 11, color: C.textSub, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    🔗 {window.location.origin}/vendor/{vendorAccess.vendor_token} · PIN: <strong style={{ color: C.gold }}>{vendorAccess.vendor_pin}</strong>
                  </div>
                  <button onClick={() => navigator.clipboard.writeText(`${window.location.origin}/vendor/${vendorAccess.vendor_token}`)} style={{ fontSize: 11, padding: "4px 10px", background: "transparent", border: `1px solid ${C.border}`, borderRadius: 5, color: C.textSub, cursor: "pointer", fontFamily: "var(--m-font)", whiteSpace: "nowrap" }}>Copy link</button>
                </div>
              )}
            </div>

            <div style={{ padding: "20px" }}>
              <div style={{ marginBottom: 18 }}><StageTimeline ticket={selected} /></div>
              {nextAction(selected) && (
                <div style={{ padding: "10px 12px", borderRadius: 10, background: C.raised, border: `1px solid ${C.border}`, marginBottom: 18, fontSize: 13, color: C.text, lineHeight: 1.45 }}>
                  <span style={{ fontSize:12, fontWeight:600, color: nextAction(selected).owner === "you" ? C.gold : C.textSub, marginRight: 8 }}>{nextAction(selected).owner === "you" ? "Next · you" : `Waiting · ${nextAction(selected).owner}`}</span>
                  {nextAction(selected).label}
                </div>
              )}
              {(telHref(selected.tenants?.phone) || telHref(vendorsByName.get(String(selected.vendor_name || "").trim().toLowerCase())?.phone)) && (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 18 }}>
                  {telHref(selected.tenants?.phone) && <a className="m-chip" href={telHref(selected.tenants?.phone)} aria-label={`Call tenant ${field(selected, "tenant")}`}><Phone size={15} aria-hidden="true"/>Call tenant</a>}
                  {telHref(vendorsByName.get(String(selected.vendor_name || "").trim().toLowerCase())?.phone) && <a className="m-chip" href={telHref(vendorsByName.get(String(selected.vendor_name || "").trim().toLowerCase())?.phone)} aria-label={`Call contractor ${selected.vendor_name}`}><Phone size={15} aria-hidden="true"/>Call {selected.vendor_name}</a>}
                </div>
              )}

              {field(selected, "description") && (
                <div style={{ marginBottom: 20 }}>
                  <div style={{ fontSize:12, fontWeight: 600, color: C.textSub, marginBottom: 8 }}>Description</div>
                  <p style={{ fontSize: 13, color: C.textSub, lineHeight: 1.6, margin: 0 }}>{field(selected, "description")}</p>
                </div>
              )}

              {selected.availability && (selected.availability.days?.length > 0 || selected.availability.times?.length > 0) && (
                <div style={{ marginBottom: 20, background: `${C.blue}08`, border: `1px solid ${C.blue}22`, borderRadius: 8, padding: "14px 16px" }}>
                  <div style={{ fontSize:12, fontWeight: 600, color: C.blue, marginBottom: 10 }}>Tenant availability</div>
                  {selected.availability.days?.length > 0 && (
                    <div style={{ marginBottom: 8 }}>
                      <div style={{ fontSize: 11, color: C.textSub, marginBottom: 5 }}>Available days</div>
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                        {selected.availability.days.map(d => (
                          <span key={d} style={{ fontSize: 11, fontWeight: 600, padding: "3px 8px", borderRadius: 5, background: `${C.blue}18`, color: C.blue }}>{d}</span>
                        ))}
                      </div>
                    </div>
                  )}
                  {selected.availability.times?.length > 0 && (
                    <div style={{ marginBottom: 8 }}>
                      <div style={{ fontSize: 11, color: C.textSub, marginBottom: 5 }}>Available times</div>
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                        {selected.availability.times.map(t => (
                          <span key={t} style={{ fontSize: 11, fontWeight: 600, padding: "3px 8px", borderRadius: 5, background: `${C.blue}18`, color: C.blue }}>{t}</span>
                        ))}
                      </div>
                    </div>
                  )}
                  {selected.availability.entry_allowed && (
                    <div style={{ fontSize: 11, color: C.green, marginTop: 4 }}>✓ Vendor may enter when tenant is not home</div>
                  )}
                  {selected.availability.has_pets && (
                    <div style={{ fontSize: 11, color: C.amber, marginTop: 4 }}>🐾 Pets on premises{selected.availability.pet_details ? `: ${selected.availability.pet_details}` : ""}</div>
                  )}
                  {selected.availability.access_notes && (
                    <div style={{ fontSize: 11, color: C.textSub, marginTop: 4 }}>📝 {selected.availability.access_notes}</div>
                  )}
                </div>
              )}

              {!selected.photos?.length && <div style={{ fontSize: 12, color: C.amber, marginBottom: 12 }}>{missingPhotosNote(selected)}</div>}
              {selected.photos?.length > 0 && (
                <div style={{ marginBottom: 20 }}>
                  <div style={{ fontSize:12, fontWeight: 600, color: C.textSub, marginBottom: 8 }}>Photos ({selected.photos.length})</div>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    {selected.photos.map((urlOrPath, i) => (
                      <SignedMaintenancePhoto key={i} urlOrPath={urlOrPath}
                        onClick={src => setLightbox({ paths: selected.photos, src, index: i })}
                        style={{ width: 80, height: 80, objectFit: "cover", borderRadius: 7, border: `1px solid ${C.border}`, cursor: "pointer" }} />
                    ))}
                  </div>
                </div>
              )}

              {/* Invoice */}
              {(selected.invoice_url || selected.invoice_notes) && (
                <div style={{ marginBottom: 20 }}>
                  <div style={{ fontSize:12, fontWeight: 600, color: C.textSub, marginBottom: 8 }}>Invoice</div>
                  {selected.invoice_notes && (
                    <div style={{ padding: "10px 14px", background: C.raised, border: `1px solid ${C.border}`, borderRadius: 8, marginBottom: 8 }}>
                      <div style={{ fontSize: 11, color: C.textSub, marginBottom: 2 }}>Amount</div>
                      <div style={{ fontFamily: "var(--m-font)", fontSize:"var(--m-fs-stat)", fontWeight: 600, color: C.gold }}>${parseFloat(selected.invoice_notes).toLocaleString()}</div>
                    </div>
                  )}
                  {selected.invoice_url && (
                    <SignedInvoiceLink urlOrPath={selected.invoice_url} style={{ display: "flex", alignItems: "center", gap: 8, padding: "10px 14px", background: `${C.blue}08`, border: `1px solid ${C.blue}22`, borderRadius: 8, fontSize: 13, color: C.blue, textDecoration: "none" }}>
                      📄 View invoice photo →
                    </SignedInvoiceLink>
                  )}
                </div>
              )}

              <div style={{ marginBottom: 20 }}>
                <div style={{ fontSize:12, fontWeight: 600, color: C.textSub, marginBottom: 8 }}>Details</div>
                {[
                  ["Submitted",    field(selected, "submittedAt")],
                  ["Last updated", field(selected, "updatedAt")],
                  ["Category",     field(selected, "category")],
                  ["Vendor",       field(selected, "vendor") || "—"],
                  ["Scheduled",    field(selected, "scheduled") || "—"],
                  ["Cost",         field(selected, "cost") ? money(field(selected, "cost")) : "—"],
                ].map(([k, v]) => (
                  <div key={k} style={{ display: "flex", justifyContent: "space-between", padding: "7px 0", borderBottom: `1px solid ${C.border}` }}>
                    <span style={{ fontSize: 13, color: C.textSub }}>{k}</span>
                    <span style={{ fontSize: 13, fontWeight: 500, color: C.text }}>{v}</span>
                  </div>
                ))}
              </div>

              {field(selected, "status") !== "resolved" && (
                <div style={{ marginBottom: 20 }}>
                  <div style={{ fontSize:12, fontWeight: 600, color: C.textSub, marginBottom: 10 }}>Actions</div>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    {field(selected, "status") === "open" && (
                      <PrimaryBtn onClick={() => setVendorTicket(selected)}>Assign vendor</PrimaryBtn>
                    )}
                    {field(selected, "status") === "open" && (
                      <GhostBtn onClick={() => updateStatus(selected.id, "in_progress")}>→ In Progress</GhostBtn>
                    )}
                    {selected.status === "quote_submitted" && (
                      <div style={{ width:"100%" }}>
                        <div style={{ padding:"12px 14px", background:`${C.amber}0A`, border:`1px solid ${C.amber}33`, borderRadius:8, marginBottom:10 }}>
                          <div style={{ fontSize:11, fontWeight:600, color:C.amber, marginBottom:4 }}>Quote received</div>
                          <div style={{ fontSize:"var(--m-fs-stat)", fontWeight:600, color:C.text, fontFamily:"var(--m-font)", fontVariantNumeric:"tabular-nums" }}>${selected.quote_amount?.toLocaleString()}</div>
                          {selected.quote_notes && <div style={{ fontSize:12, color:C.textSub, marginTop:4 }}>{selected.quote_notes}</div>}
                        </div>
                        <div style={{ display:"flex", gap:8 }}>
                          <PrimaryBtn color={C.green} onClick={() => approveQuote(selected)}>✓ Approve quote</PrimaryBtn>
                          <GhostBtn onClick={() => updateStatus(selected.id, "in_progress")}>✗ Decline</GhostBtn>
                        </div>
                      </div>
                    )}
                    {field(selected, "status") === "in_progress" && (
                      <PrimaryBtn color={C.green} onClick={() => updateStatus(selected.id, "resolved")}>✓ Mark Resolved</PrimaryBtn>
                    )}
                    {field(selected, "status") === "pending_review" && (
                      <div style={{ width:"100%" }}>
                        {selected.invoice_url && (
                          <SignedInvoiceLink urlOrPath={selected.invoice_url} style={{ display:"block", marginBottom:8, padding:"8px 14px", background:`${C.blue}0F`, border:`1px solid ${C.blue}33`, borderRadius:7, fontSize:12, color:C.blue, textDecoration:"none" }}>
                            📄 View invoice →
                          </SignedInvoiceLink>
                        )}
                        {selected.invoice_notes && (
                          <div style={{ marginBottom:8, padding:"8px 14px", background:C.raised, border:`1px solid ${C.border}`, borderRadius:7, fontSize:12, color:C.textSub }}>
                            {selected.invoice_notes}
                          </div>
                        )}
                        <div style={{ display:"flex", gap:8, marginTop:8 }}>
                          <PrimaryBtn color={C.green} onClick={() => approveTicket(selected)}>✓ Approve & close</PrimaryBtn>
                          <GhostBtn onClick={() => { setRejectTicket(selected); setRejectNotes(""); }}>↩ Request more work</GhostBtn>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}

              <div style={{ marginBottom: 20 }}>
                <div style={{ fontSize:12, fontWeight: 600, color: C.textSub, marginBottom: 10 }}>Comments</div>
                <div style={{ maxHeight: 260, overflowY: "auto", marginBottom: 12 }}>
                  {comments.length === 0 && <div style={{ textAlign: "center", padding: "16px 0", color: C.textMuted, fontSize: 13 }}>No comments yet.</div>}
                  {comments.map(c => {
                    const isMe = c.author_name === "Property Manager";
                    const displayName = isMe ? "Property Manager" : (c.author_name || "Tenant");
                    const initials = displayName.split(" ").map(w => w[0]).join("").slice(0, 2).toUpperCase();
                    const date = new Date(c.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric" });
                    return (
                      <div key={c.id} style={{ marginBottom: 14, display: "flex", flexDirection: "column", alignItems: isMe ? "flex-end" : "flex-start" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 5, flexDirection: isMe ? "row-reverse" : "row" }}>
                          <div style={{ width: 26, height: 26, borderRadius: "50%", background: isMe ? "rgba(201,169,110,0.18)" : C.raised, border: `1px solid ${isMe ? C.gold : C.border}`, color: isMe ? C.gold : C.textSub, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11, fontWeight:600, flexShrink: 0 }}>{initials}</div>
                          <span style={{ fontSize: 11, fontWeight: 600, color: C.textSub }}>{displayName}</span>
                          {!c.visible_to_tenant && <span style={{ fontSize: 11, padding: "1px 6px", borderRadius: 5, background: "rgba(240,164,48,0.13)", color: C.amber, fontWeight: 600 }}>🔒 Internal</span>}
                          {c.visible_to_tenant  && <span style={{ fontSize: 11, padding: "1px 6px", borderRadius: 5, background: "rgba(114,176,42,0.13)", color: C.green, fontWeight: 600 }}>👁 Visible</span>}
                          <span style={{ fontSize: 11, color: C.textMuted }}>{date}</span>
                        </div>
                        <div style={{ maxWidth: "82%", background: isMe ? "rgba(201,169,110,0.15)" : C.raised, border: `1px solid ${isMe ? C.gold : C.border}`, borderRadius: isMe ? "14px 4px 14px 14px" : "4px 14px 14px 14px", padding: "10px 14px" }}>
                          <p style={{ fontSize: 13, color: isMe ? C.text : C.textSub, lineHeight: 1.5, margin: 0 }}>{c.body}</p>
                        </div>
                      </div>
                    );
                  })}
                </div>
                <textarea value={newComment} onChange={e => setNewComment(e.target.value)} aria-label="Add a comment" placeholder="Add a comment…" rows={3}
                  style={{ width: "100%", padding: "10px 12px", fontSize: 13, border: `1px solid ${C.border}`, borderRadius: 7, resize: "none", fontFamily: "var(--m-font)", outline: "none", boxSizing: "border-box", color: C.text, background: C.raised, lineHeight: 1.5, marginBottom: 8 }} />
                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <select aria-label="Who can see this comment" value={visibility} onChange={e => setVisibility(e.target.value)} style={{ flex: 1, minHeight: 44, padding: "8px 10px", fontSize: 12, border: `1px solid ${C.border}`, borderRadius: 7, background: C.raised, fontFamily: "var(--m-font)", outline: "none", color: C.textSub }}>
                    <option value="hidden">🔒 Internal only</option>
                    <option value="visible">👁 Visible to tenant</option>
                  </select>
                  <button onClick={handlePostComment} disabled={posting || !newComment.trim()} style={{ minHeight: 44, padding: "8px 18px", background: newComment.trim() ? "rgba(201,169,110,0.12)" : C.raised, color: newComment.trim() ? C.gold : C.textMuted, border: `1px solid ${newComment.trim() ? C.gold : C.border}`, borderRadius: 7, fontSize: 12, fontWeight: 600, cursor: newComment.trim() ? "pointer" : "default", fontFamily: "var(--m-font)", whiteSpace: "nowrap" }}>
                    {posting ? "Posting…" : "Post"}
                  </button>
                </div>
              </div>

              <div>
                <div style={{ fontSize:12, fontWeight: 600, color: C.textSub, marginBottom: 10 }}>Activity</div>
                {[
                  { color: C.amber, text: `Submitted by ${field(selected, "tenant")}`, time: field(selected, "submittedAt") },
                  field(selected, "vendor")    && { color: C.blue,  text: `Assigned to ${field(selected, "vendor")}`, time: field(selected, "updatedAt") },
                  field(selected, "scheduled") && { color: C.blue,  text: `Scheduled for ${field(selected, "scheduled")}`, time: field(selected, "updatedAt") },
                  field(selected, "status") === "resolved" && { color: C.green, text: "Ticket resolved", time: resolvedOn(selected)?.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) || "—" },
                ].filter(Boolean).map((item, i) => (
                  <div key={i} style={{ display: "flex", gap: 10, marginBottom: 12 }}>
                    <div style={{ width: 8, height: 8, borderRadius: "50%", background: item.color, flexShrink: 0, marginTop: 5 }} />
                    <div>
                      <div style={{ fontSize: 12, color: C.textSub, lineHeight: 1.5 }}>{item.text}</div>
                      <div style={{ fontSize: 11, color: C.textMuted, marginTop: 2 }}>{item.time}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
        </>
      )}

      {/* Lightbox */}
      {lightbox && (
        <LightboxView lightbox={lightbox} setLightbox={setLightbox} />
      )}

      {/* Confirm comment */}
      {showConfirm && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.7)", zIndex: 300, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
          <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 14, width: "100%", maxWidth: 400, padding: "32px 28px", textAlign: "center" }}>
            <div style={{ fontSize: 17, fontWeight: 600, color: C.text, marginBottom: 10 }}>Your tenant will see this message.</div>
            <div style={{ background: C.raised, border: `1px solid ${C.border}`, borderRadius: 8, padding: "12px 14px", marginBottom: 24, textAlign: "left" }}>
              <p style={{ fontSize: 13, color: C.text, margin: 0, lineHeight: 1.5 }}>{newComment}</p>
            </div>
            <div style={{ display: "flex", gap: 10 }}>
              <GhostBtn onClick={() => setShowConfirm(false)}>Cancel</GhostBtn>
              <PrimaryBtn onClick={postComment}>Send message</PrimaryBtn>
            </div>
          </div>
        </div>
      )}

      {/* Assign vendor modal */}
      {/* Rejection modal */}
      {rejectTicket && (
        <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.75)", zIndex:300, display:"flex", alignItems:"center", justifyContent:"center", padding:20 }}>
          <div style={{ background:C.surface, border:`1px solid ${C.border}`, borderRadius:12, width:"100%", maxWidth:440, padding:"28px 24px" }}>
            <div style={{ fontSize:15, fontWeight:600, color:C.text, marginBottom:6 }}>Request more work</div>
            <div style={{ fontSize:13, color:C.textSub, marginBottom:16 }}>Tell the vendor what still needs to be done. They'll be notified via email.</div>
            <textarea value={rejectNotes} onChange={e => setRejectNotes(e.target.value)}
              placeholder="e.g. The leak is still present under the sink. Please return to complete the repair."
              rows={4} style={{ width:"100%", padding:"11px 14px", fontSize:13, border:`1px solid ${C.border}`, borderRadius:8, background:C.raised, color:C.text, outline:"none", resize:"none", fontFamily:"var(--m-font)", lineHeight:1.5, boxSizing:"border-box", marginBottom:16 }}/>
            <div style={{ display:"flex", gap:10 }}>
              <button onClick={() => { setRejectTicket(null); setRejectNotes(""); }} style={{ padding:"9px 18px", background:"transparent", border:`1px solid ${C.border}`, borderRadius:7, fontSize:13, color:C.textSub, cursor:"pointer", fontFamily:"var(--m-font)" }}>Cancel</button>
              <button onClick={submitRejection} disabled={rejecting || !rejectNotes.trim()} style={{ flex:1, padding:"9px 18px", background:"transparent", border:`1px solid ${C.borderStrong}`, borderRadius:7, fontSize:13, fontWeight:500, color:C.gold, cursor:rejectNotes.trim()?"pointer":"not-allowed", fontFamily:"var(--m-font)", opacity:rejectNotes.trim()?1:0.5 }}>
                {rejecting ? "Sending…" : "↩ Send to vendor"}
              </button>
            </div>
          </div>
        </div>
      )}

      {vendorTicket && (
        <AssignVendorModal
          requestId={vendorTicket.id}
          requestTitle={field(vendorTicket, "title")}
          requestCategory={field(vendorTicket, "category")}
          propertyId={vendorTicket.units?.property_id || null}
          propertyAddress={vendorTicket.units?.properties?.address ? `${vendorTicket.units.properties.address}, ${vendorTicket.units.properties.city} ${vendorTicket.units.properties.state}` : ""}
          unitId={vendorTicket.unit_id || null}
          availability={vendorTicket.availability || null}
          onClose={() => setVendorTicket(null)}
          onAssigned={() => { fetchTickets(); }}
        />
      )}
    </LandlordLayout>
  );
}