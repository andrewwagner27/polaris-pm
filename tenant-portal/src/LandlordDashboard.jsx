import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Wrench, Check, ArrowRight, TrendingUp, TrendingDown } from "lucide-react";
import { supabase } from "./supabase";
import { STAFF_TICKET_COLUMNS, withPrivateRows } from "./lib/maintenanceColumns";
import LandlordLayout from "./LandlordLayout";
import JobHealth from "./JobHealth";
import { MoneyReviewNotice } from "./MoneyReview";
import { paymentCents, isCollected, todayNY } from "./lib/accounting";
import { fetchLandlordBalances, pendingByObligation } from "./lib/tenantFinancials";
import { useScopedLoad, ALL, preloadScoped } from "./lib/propertyScope";
import { registerPreload } from "./lib/preload";
import { buildAttention } from "./lib/attention";
import { C } from "./lib/landlordTheme";
import { fetchCharges, buildRequests, unitsWithoutRent } from "./lib/rentRequests";
import { monthKey, monthChoices, receivedOn, billedRent, viewDate, rentPace, ticketTrend, leaseEnds } from "./lib/overview";
import { functionErrorMessage } from "./lib/functionError";

// ─── Data loading ─────────────────────────────────────────────────────────────
registerPreload("landlord", ({ propertyId }) => preloadScoped("dashboard", loadDashboard, propertyId));
async function loadDashboard(propertyId) {
  const scoped = propertyId !== ALL;
  const q = {
    properties: supabase.from("properties").select("id, name, address, city, state"),
    units:      supabase.from("units").select("id, property_id, unit_number, rent_amount"),
    tenants:    supabase.from("tenants").select(`id, name, email, unit_id, lease_start, lease_end, lease_end_action, insurance_expires, invite_sent_at, user_id, archived, units${scoped ? "!inner" : ""}(unit_number, property_id)`),
    payments:   supabase.from("payments").select(`id, amount_cents, amount, status, category, paid_at, created_at, voided_at, unit_id, lease_id, tenant_id, tenants(name), units${scoped ? "!inner" : ""}(unit_number, property_id, properties(name))`).is("voided_at", null).gte("created_at", new Date(Date.now() - 62 * 864e5).toISOString()),
    tickets:    supabase.from("maintenance_requests").select(`${STAFF_TICKET_COLUMNS}, units${scoped ? "!inner" : ""}(unit_number, property_id, properties(name))`).neq("status", "resolved").order("created_at", { ascending: false }),
    incidents:  supabase.from("incident_logs").select("id, category, status, created_at, property_id, details_json, properties(name), tenants(name)").neq("status", "resolved").order("created_at", { ascending: false }).limit(50),
    // Requests of the last 90 days, closed ones included: the weekly line and the average time to close.
    recentTickets: supabase.from("maintenance_requests").select(`id, title, category, status, created_at, resolved_at, units${scoped ? "!inner" : ""}(unit_number, property_id)`).gte("created_at", new Date(Date.now() - 90 * 864e5).toISOString()),
  };
  if (scoped) {
    q.properties = q.properties.eq("id", propertyId);
    q.units      = q.units.eq("property_id", propertyId);
    q.tenants    = q.tenants.eq("units.property_id", propertyId);
    q.payments   = q.payments.eq("units.property_id", propertyId);
    q.tickets    = q.tickets.eq("units.property_id", propertyId);
    q.recentTickets = q.recentTickets.eq("units.property_id", propertyId);
    q.incidents  = q.incidents.eq("property_id", propertyId);
  }
  // The month's bills, read as soon as the tenants are known. A failure only costs the rent card its exact figures.
  q.tenants = q.tenants.then((r) => r);
  const today = todayNY();
  // Only through this month: a credit set aside for a later month (rent paid ahead) must not count toward this one.
  const asOf = `${monthKey(new Date())}-${new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0).getDate()}`;
  const charges = q.tenants.then((r) => fetchCharges(supabase, { tenants: (r.data || []).filter((t) => !t.archived), today, asOf })).catch(() => null);
  q.tickets = q.tickets.then(withPrivateRows);
  const keys = Object.keys(q);
  const read = await Promise.all(keys.map((k) => q[k]));
  const out = {};
  keys.forEach((k, i) => { out[k] = read[i].data || []; out[`${k}Error`] = read[i].error?.message || null; });
  out.tenants = out.tenants.filter((t) => !t.archived);
  out.balances = await fetchLandlordBalances(supabase);
  const results = await charges;
  out.requests = results && buildRequests(results, { units: out.units, leaseByTenant: out.balances.leaseByTenant, payments: out.payments, today });
  return out;
}

// ─── Rent collection aggregation ─────────────────────────────────────────────
// Only for a month without bills in Modus, or when they can't be read; otherwise billedRent (lib/overview.js) is used.
// Isolates current-month rent only. "Processing" = pending ACH not yet settled.
// Gross amounts (before platform fee). Never double-counts co-tenant payments
// on the same lease — each payment row is counted once.
function computeRentCollection(payments, units, tenants, now) {
  const y = now.getFullYear(), mo = now.getMonth();

  // Scheduled = all occupied units' rent on file (gross)
  const occupiedUnitIds = new Set(tenants.filter((t) => t.unit_id).map((t) => t.unit_id));
  const scheduledCents = units
    .filter((u) => occupiedUnitIds.has(u.id))
    .reduce((s, u) => s + Math.round((Number(u.rent_amount) || 0) * 100), 0);

  const isCurrentMonth = (p) => {
    const d = receivedOn(p);
    return d.getFullYear() === y && d.getMonth() === mo;
  };
  // Rent only: a late fee, utility or deposit payment is not rent collected (a deposit is a liability, not revenue).
  // Older records without a category are treated as rent, as before.
  const isRentCategory = (p) => {
    const cat = String(p.category || "").trim().toLowerCase();
    return cat === "" || cat === "rent";
  };

  let collectedCents = 0, processingCents = 0;
  for (const p of payments) {
    if (!isCurrentMonth(p) || !isRentCategory(p)) continue;
    if (isCollected(p))                            collectedCents  += paymentCents(p);
    else if (p.status === "pending" && !p.voided_at) processingCents += paymentCents(p);
  }

  const totalTracked = collectedCents + processingCents;
  const remaining    = Math.max(0, scheduledCents - totalTracked);
  // If overpaid, clamp bar visually but keep raw numbers accurate.
  const pct = scheduledCents > 0 ? Math.min(100, Math.round((totalTracked / scheduledCents) * 100)) : (totalTracked > 0 ? 100 : 0);
  const collectedPct  = scheduledCents > 0 ? Math.min(100, (collectedCents  / scheduledCents) * 100) : 0;
  const processingPct = scheduledCents > 0 ? Math.min(100 - collectedPct, (processingCents / scheduledCents) * 100) : 0;

  // Partial onboarding: units with no rent_amount or units occupied but rent = 0
  const partialOnboarding = units.filter((u) => occupiedUnitIds.has(u.id) && !(Number(u.rent_amount) > 0)).length;

  return { scheduledCents, collectedCents, processingCents, remaining, pct, collectedPct, processingPct, partialOnboarding, occupiedCount: occupiedUnitIds.size };
}

// ─── Recent activity feed ──────────────────────────────────────────────────────
function buildRecentActivity(payments, tickets) {
  const events = [];

  for (const p of payments) {
    const loc = [p.units?.properties?.name, p.units?.unit_number && `Unit ${p.units.unit_number}`].filter(Boolean).join(" · ");
    const name = p.tenants?.name || "";
    const cents = paymentCents(p);
    const amt  = cents ? `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : null;
    const st   = String(p.status || "").toLowerCase();
    const to   = p.tenant_id ? `/landlord/financials/${p.tenant_id}` : "/landlord/financials";
    if (st === "paid") {
      events.push({ id: `pay-${p.id}`, at: p.paid_at || p.created_at, label: `Payment received${name ? ` · ${name}` : ""}`, who: name, loc, badge: amt, badgeTone: "green", to });
    } else if (st === "pending") {
      events.push({ id: `pnd-${p.id}`, at: p.created_at, label: `Payment processing${name ? ` · ${name}` : ""}`, who: name, loc, badge: amt, badgeTone: "gold", to });
    } else if (st === "failed" || st === "returned") {
      events.push({ id: `fai-${p.id}`, at: p.created_at, label: `Payment failed${name ? ` · ${name}` : ""}`, who: name, loc, badge: amt, badgeTone: "red", to });
    }
  }

  for (const t of tickets) {
    const loc = [t.units?.properties?.name, t.units?.unit_number && `Unit ${t.units.unit_number}`].filter(Boolean).join(" · ");
    const urgent = t.is_emergency || t.priority === "urgent";
    events.push({ id: `tkt-${t.id}`, at: t.created_at, label: `${urgent ? "Urgent: " : ""}${t.title || "Maintenance request"}`, loc, badge: t.status === "resolved" ? "Resolved" : urgent ? "Urgent" : "Open", badgeTone: urgent ? "red" : "muted", to: `/landlord/maintenance/${t.id}` });
  }

  return events
    .sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")))
    .slice(0, 6);
}

// ─── Formatting helpers ───────────────────────────────────────────────────────
const usd = (cents) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const shortDate = (iso) => (iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "");
const initialsOf = (name) => name.split(/\s+/).filter(Boolean).map((w) => w[0]).slice(0, 2).join("").toUpperCase();

// ─── Styles ───────────────────────────────────────────────────────────────────
const CSS = `
  .ov{--z:1;padding:calc(var(--l-top) / var(--z)) calc(var(--l-x) / var(--z)) 40px;display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:20px;color:${C.text};font-variant-numeric:tabular-nums;}
  /* Big monitors: everything grows with the screen. The page's edges stay where every other page has them. */
  @media (min-width:2000px){.ov{--z:1.2;zoom:1.2;}}
  @media (min-width:2400px){.ov{--z:1.4;zoom:1.4;}}
  @media (min-width:2800px){.ov{--z:1.6;zoom:1.6;}}
  .ov-hide{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;}
  .ov-card{background:${C.surface};border-radius:16px;box-shadow:${C.shadow};min-width:0;}
  .ov-title{font-size:14px;font-weight:600;color:${C.text};}
  .ov-muted{color:${C.textMuted};}
  .ov-12{grid-column:span 12;} .ov-4{grid-column:span 4;} .ov-5{grid-column:span 5;} .ov-7{grid-column:span 7;}
  .ov-hero{padding:26px 28px 24px;min-height:312px;display:flex;flex-direction:column;}
  .ov-hero-top{display:flex;justify-content:space-between;align-items:flex-end;gap:16px;flex-wrap:wrap;margin:18px 0 26px;}
  .ov-big{font-size:46px;font-weight:600;letter-spacing:-0.035em;line-height:1;}
  .ov-pill{display:inline-flex;align-items:center;gap:5px;padding:4px 10px;border-radius:999px;font-size:12.5px;font-weight:600;white-space:nowrap;}
  .ov-bar{position:relative;height:22px;border-radius:999px;background:${C.raised};box-shadow:inset 0 1px 2px rgba(24,22,19,0.07);}
  .ov-bar-fill{position:absolute;inset:0;border-radius:999px;overflow:hidden;display:flex;gap:2px;}
  .ov-bar-fill>div{height:100%;transition:width .4s ease;}
  .ov-tick{position:absolute;top:7px;bottom:7px;width:1px;background:rgba(${C.veil},0.16);}
  .ov-day{position:absolute;top:-5px;bottom:-5px;width:2px;margin-left:-1px;border-radius:2px;background:${C.text};box-shadow:0 0 0 2px ${C.surface};}
  .ov-day-label{position:relative;height:18px;margin-top:9px;font-size:12px;color:${C.textMuted};}
  .ov-day-label span{position:absolute;white-space:nowrap;}
  .ov-metrics{display:flex;gap:56px;margin-top:auto;padding-top:16px;flex-wrap:wrap;}
  .ov-metric{font-size:13px;color:${C.textMuted};} .ov-metric b{display:block;margin-top:4px;font-size:19px;font-weight:600;letter-spacing:-0.015em;color:${C.text};}
  .ov-dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:7px;flex-shrink:0;}
  .ov-kpi{display:flex;flex-direction:column;height:176px;padding:20px 22px;border:none;font:inherit;color:inherit;text-align:left;cursor:pointer;font-variant-numeric:tabular-nums;transition:box-shadow .18s,transform .18s;}
  .ov-kpi:hover{box-shadow:${C.shadowHover};transform:translateY(-1px);}
  .ov-kpi-num{margin-top:8px;font-size:34px;font-weight:600;letter-spacing:-0.03em;line-height:1.1;}
  .ov-kpi-sub{margin-top:4px;font-size:13px;color:${C.textMuted};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%;}
  .ov-viz{margin-top:auto;height:28px;width:100%;display:flex;align-items:flex-end;}
  .ov-kpi-top{display:flex;justify-content:space-between;align-items:baseline;gap:10px;width:100%;} .ov-kpi-note{font-size:12px;font-weight:400;color:${C.textMuted};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
  .ov-tips{position:relative;display:flex;align-items:flex-end;width:100%;height:100%;}
  .ov-tip-dot{position:absolute;width:9px;height:9px;margin:-4.5px 0 0 -4.5px;border-radius:50%;background:${C.greenFill};box-shadow:0 0 0 2px ${C.surface};pointer-events:none;}
  .ov-tip{position:absolute;bottom:calc(100% + 8px);z-index:5;display:grid;gap:2px;width:max-content;max-width:min(300px,100%);padding:8px 11px;border-radius:9px;background:${C.primary};color:${C.onPrimary};font-size:12.5px;line-height:1.4;pointer-events:none;}
  .ov-feed{padding:22px 14px 14px;min-height:340px;}
  .ov-feed-head{display:flex;justify-content:space-between;align-items:center;padding:0 8px 14px;font-size:13px;}
  .ov-row{position:relative;display:flex;align-items:center;gap:12px;width:100%;min-height:60px;padding:10px 12px;border:none;border-radius:12px;background:transparent;color:inherit;font:inherit;text-align:left;transition:background .15s;}
  button.ov-row{cursor:pointer;}
  .ov-row:hover{background:${C.scheme === "light" ? "#F9F8F5" : C.raised};}
  .ov-actions .ov-row{background:${C.scheme === "light" ? "#F9F8F5" : C.raised};margin-bottom:8px;align-items:flex-start;padding:13px 14px;}
  .ov-actions .ov-row:hover{background:${C.raised};}
  .ov-row-title{font-size:14px;font-weight:500;line-height:1.4;} .ov-row-meta{margin-top:2px;font-size:12.5px;color:${C.textMuted};line-height:1.45;}
  .ov-btns{display:flex;gap:6px;flex-shrink:0;align-self:center;}
  .ov-btn{min-height:32px;padding:0 12px;border:none;border-radius:8px;background:${C.surface};box-shadow:0 0 0 1px ${C.border};color:${C.text};font:inherit;font-size:12.5px;font-weight:500;white-space:nowrap;cursor:pointer;}
  .ov-btn:hover:not(:disabled){box-shadow:0 0 0 1px ${C.borderStrong};}
  .ov-btn-dark{background:${C.primary};color:${C.onPrimary};box-shadow:none;}
  .ov-badge{width:36px;height:36px;border-radius:50%;flex-shrink:0;display:flex;align-items:center;justify-content:center;background:${C.raised};color:${C.textSub};font-size:12px;font-weight:600;}
  .ov-view{display:inline-flex;align-items:center;gap:4px;font-size:12.5px;font-weight:500;color:${C.textMuted};white-space:nowrap;}
  .ov-skel{display:block;border-radius:8px;background:${C.raised};}
  /* With a mouse, row actions wait for hover or keyboard focus. On touch screens they are always there. */
  @media (hover:hover) and (min-width:1024px){
    .ov-reveal{opacity:0;transition:opacity .15s;}
    .ov-row:hover .ov-reveal,.ov-row:focus-within .ov-reveal,.ov-row:focus-visible .ov-reveal,.ov-reveal.ov-stay{opacity:1;}
  }
  @media (pointer:coarse){.ov-btn{min-height:44px;}}
  @media (max-width:1023px){
    .ov{padding-bottom:24px;gap:14px;}
    .ov-4,.ov-5,.ov-7{grid-column:span 12;}
    .ov-kpi{height:160px;} .ov-feed{min-height:0;} .ov-btn{min-height:44px;}
  }
  @media (max-width:600px){
    .ov-hero{padding:20px 18px;} .ov-big{font-size:36px;} .ov-metrics{gap:14px 28px;}
    .ov-row{flex-wrap:wrap;} .ov-actions .ov-btns{width:100%;padding-left:20px;} .ov-view{display:none;}
    .ov-feed .ov-row{flex-wrap:nowrap;} .ov-feed.ov-actions .ov-row{flex-wrap:wrap;}
  }
  @media (prefers-reduced-motion:reduce){.ov *{transition:none!important;}}
`;

function Skeleton({ w = "100%", h = 16, style }) {
  return <span aria-hidden="true" className="ov-skel" style={{ width: w, height: h, ...style }}/>;
}

// ─── Rent collection ──────────────────────────────────────────────────────────
function RentHero({ data, billed, unbilled, billsFailed, loading, view, isCurrent, pace }) {
  const { scheduledCents, collectedCents, processingCents, remaining, collectedPct, processingPct, partialOnboarding } = data;
  const days = new Date(view.getFullYear(), view.getMonth() + 1, 0).getDate();
  const dayPct = ((view.getDate() - 0.5) / days) * 100;
  const month = view.toLocaleDateString("en-US", { month: "long", year: "numeric" });
  const Trend = pace < 0 ? TrendingDown : TrendingUp;
  const metrics = [
    { label: "Collected",  value: collectedCents,  dot: C.greenFill },
    { label: "Processing", value: processingCents, dot: C.amberFill },
    { label: "Remaining",  value: remaining,       dot: C.borderStrong },
  ];
  return (
    <section className="ov-card ov-12 ov-hero" aria-label="Rent collection">
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
        <h2 className="ov-title">Rent Collection</h2>
        <span className="ov-muted" style={{ fontSize: 13 }}>{month}</span>
      </div>
      <div className="ov-hero-top">
        <div>
          <div className="ov-muted" style={{ fontSize: 13, marginBottom: 8 }}>Scheduled rent</div>
          {loading ? <Skeleton w={230} h={46}/> : <div className="ov-big">{usd(scheduledCents)}</div>}
        </div>
        {loading ? <Skeleton w={150} h={26}/> : (
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span className="ov-pill" style={{ background: C.greenSoft, color: C.green }}>{Math.floor(collectedPct)}% collected</span>
            {isCurrent && pace !== null && (
              <span className="ov-pill" style={{ background: C.raised, color: C.textSub }}>
                <Trend size={14} aria-hidden="true"/>{pace < 0 ? "−" : "+"}{usd(Math.abs(pace))} vs this day last month
              </span>
            )}
          </div>
        )}
      </div>
      {loading ? <Skeleton h={22} style={{ borderRadius: 999, marginBottom: 27 }}/> : (
        <>
          <div className="ov-bar" role="img" aria-label={`${usd(collectedCents)} collected, ${usd(processingCents)} processing, ${usd(remaining)} remaining`}>
            <div className="ov-bar-fill">
              {collectedPct > 0 && <div style={{ width: `${collectedPct}%`, background: C.greenFill }}/>}
              {processingPct > 0 && <div style={{ width: `${processingPct}%`, background: C.amberFill }}/>}
            </div>
            {[25, 50, 75].map((t) => <span key={t} className="ov-tick" style={{ left: `${t}%`, background: t < collectedPct + processingPct ? "rgba(255,255,255,0.4)" : undefined }}/>)}
            {isCurrent && <span className="ov-day" style={{ left: `${dayPct}%` }}/>}
          </div>
          <div className="ov-day-label">
            {isCurrent && <span style={dayPct > 50 ? { right: `${100 - dayPct}%` } : { left: `${dayPct}%` }}>Day {view.getDate()} of {days}</span>}
          </div>
        </>
      )}
      <div className="ov-metrics">
        {metrics.map((m) => (
          <div key={m.label} className="ov-metric">
            <span className="ov-dot" style={{ background: m.dot }} aria-hidden="true"/>{m.label}
            {loading ? <Skeleton w={96} h={22} style={{ marginTop: 5 }}/> : <b>{usd(m.value)}</b>}
          </div>
        ))}
      </div>
      {!loading && !billed && billsFailed && (
        <p className="ov-muted" style={{ fontSize: 12.5, marginTop: 14 }}>This month's bills couldn't be loaded, so this is estimated from rents on file and payments received this month.</p>
      )}
      {!loading && billed && unbilled.length > 0 && (
        <p className="ov-muted" style={{ fontSize: 12.5, marginTop: 14 }}>No rent bill this month for Unit{unbilled.length > 1 ? "s" : ""} {unbilled.join(", ")}, so {unbilled.length > 1 ? "they aren't" : "it isn't"} counted here.</p>
      )}
      {!loading && !billed && !billsFailed && !isCurrent && (
        <p className="ov-muted" style={{ fontSize: 12.5, marginTop: 14 }}>
          {collectedCents + processingCents === 0 ? `Modus has no rent payments on record for ${month}. ` : ""}Scheduled rent uses today's tenants and rents.
        </p>
      )}
      {!loading && partialOnboarding > 0 && (
        <p className="ov-muted" style={{ fontSize: 12.5, marginTop: 14 }}>
          {partialOnboarding} occupied unit{partialOnboarding > 1 ? "s have" : " has"} no rent on file, so the scheduled total may be low.
        </p>
      )}
    </section>
  );
}

// ─── Key figures ──────────────────────────────────────────────────────────────
function Kpi({ label, note, value, sub, tone, onClick, loading, children }) {
  return (
    <button type="button" className="ov-card ov-4 ov-kpi" onClick={onClick}>
      <span className="ov-title ov-kpi-top">{label}{note && <span className="ov-kpi-note">{note}</span>}</span>
      {loading ? <Skeleton w={84} h={34} style={{ marginTop: 10 }}/> : <span className="ov-kpi-num" style={{ color: tone || C.text }}>{value}</span>}
      {loading ? <Skeleton w="70%" h={14} style={{ marginTop: 9 }}/> : <span className="ov-kpi-sub">{sub}</span>}
      <span className="ov-viz" aria-hidden="true">{!loading && children}</span>
    </button>
  );
}

// What the mark under the cursor stands for. points: [{ at: 0-100 across the chart, top: dot height, lines: [text] }].
// Works for thin marks too: it picks the nearest one. Touch opens the page instead, like the rest of the card.
function Tips({ points, children }) {
  const [active, setActive] = useState(null);
  const onMove = (e) => {
    if (e.pointerType === "touch" || !points.length) return;
    const box = e.currentTarget.getBoundingClientRect(), at = ((e.clientX - box.left) / box.width) * 100;
    setActive(points.reduce((best, p) => (Math.abs(p.at - at) < Math.abs(best.at - at) ? p : best)));
  };
  return (
    <span className="ov-tips" onPointerMove={onMove} onPointerLeave={() => setActive(null)}>
      {children}
      {active && <>
        {active.top !== undefined && <span className="ov-tip-dot" style={{ left: `${active.at}%`, top: active.top }}/>}
        <span className="ov-tip" style={{ left: `${active.at}%`, transform: `translateX(-${active.at}%)` }}>
          {active.lines.map((l, i) => <span key={i} style={{ fontWeight: i ? 400 : 600 }}>{l}</span>)}
        </span>
      </>}
    </span>
  );
}

// One block per unit: filled when someone lives there.
function UnitBlocks({ units, occupied }) {
  const points = units.map((u, i) => ({ at: ((i + 0.5) / units.length) * 100, lines: [`Unit ${u.unit_number}`, occupied.has(u.id) ? "Occupied" : "Vacant"] }));
  return (
    <Tips points={points}><span style={{ display: "flex", gap: 4, width: "100%" }}>
      {units.map((u) => <span key={u.id} style={{ flex: 1, height: 10, borderRadius: 3, background: occupied.has(u.id) ? C.greenFill : C.raised, boxShadow: occupied.has(u.id) ? "none" : `inset 0 0 0 1px ${C.borderStrong}` }}/>)}
    </span></Tips>
  );
}

// Requests reported per week, oldest to newest. Flat when there were none.
const shortDay = (d) => d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
function WeekLine({ weeks }) {
  const counts = weeks.map((w) => w.tickets.length);
  const max = Math.max(1, ...counts), x = (i) => 2 + (i / (counts.length - 1)) * 236, y = (n) => 24 - (n / max) * 19;
  const points = weeks.map((w, i) => ({ at: (x(i) / 240) * 100, top: y(counts[i]), lines: [
    `${shortDay(w.from)} – ${shortDay(w.to)}: ${counts[i] || "no"} new request${counts[i] === 1 ? "" : "s"}`,
    ...w.tickets.slice(0, 3).map((t) => [t.title || t.category || "Request", t.units?.unit_number && `Unit ${t.units.unit_number}`, t.status === "resolved" ? "closed" : "open"].filter(Boolean).join(" · ")),
    ...(counts[i] > 3 ? [`and ${counts[i] - 3} more`] : []),
  ] }));
  return (
    <Tips points={points}><svg viewBox="0 0 240 28" preserveAspectRatio="none" width="100%" height="28">
      <polyline points={counts.map((n, i) => `${x(i)},${y(n)}`).join(" ")} fill="none" stroke={C.greenFill} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke"/>
    </svg></Tips>
  );
}

// The next 12 months: the shaded part is the 60-day window, each mark is a lease ending.
function LeaseLine({ ends }) {
  // Leases ending on the same day share one mark, so they share one tip.
  const byDay = new Map();
  for (const e of ends) if (e.days <= 365) byDay.set(e.days, [...(byDay.get(e.days) || []), e.unit]);
  const points = [...byDay].map(([days, list]) => ({ at: (days / 365) * 99.5, lines: [`Unit${list.length > 1 ? "s" : ""} ${list.join(", ")}`, `Lease ends in ${days} day${days === 1 ? "" : "s"}`] }));
  return (
    <Tips points={points}><span style={{ position: "relative", width: "100%", height: 14 }}>
      <span style={{ position: "absolute", inset: "4px 0", borderRadius: 999, background: C.raised }}/>
      <span style={{ position: "absolute", top: 4, bottom: 4, left: 0, width: `${(60 / 365) * 100}%`, borderRadius: 999, background: C.borderStrong }}/>
      {ends.filter((e) => e.days <= 365).map((e, i) => <span key={i} style={{ position: "absolute", top: 0, bottom: 0, left: `${(e.days / 365) * 99.5}%`, width: 3, borderRadius: 2, background: e.days <= 60 ? C.amberFill : C.textMuted }}/>)}
    </span></Tips>
  );
}

// ─── Action Center ────────────────────────────────────────────────────────────
const SEVERITY = [{ dot: C.red, name: "Urgent" }, { dot: C.amberFill, name: "Needs action" }, { dot: C.amberFill, name: "Follow up" }];
const SHOWN = 5;

// Emails the invitation again. The first click only asks, because this contacts the tenant.
function RemindButton({ onSend, onBusy }) {
  const [step, setStep] = useState("idle");   // idle | ask | sending | sent
  const [error, setError] = useState("");
  const go = (next) => { setStep(next); onBusy(next !== "idle"); };
  async function send() {
    go("sending"); setError("");
    const failed = await onSend();
    if (failed) { setError(failed); go("ask"); } else go("sent");
  }
  if (step === "sent") return <span role="status" className="ov-view" style={{ color: C.green, minHeight: 32 }}><Check size={14} aria-hidden="true"/>Invitation sent</span>;
  if (step === "idle") return <button type="button" className="ov-btn" onClick={() => go("ask")}>Remind</button>;
  return (
    <>
      {error && <span role="alert" style={{ fontSize: 12.5, color: C.red, alignSelf: "center" }}>{error}</span>}
      <button type="button" className="ov-btn ov-btn-dark" disabled={step === "sending"} onClick={send}>{step === "sending" ? "Sending…" : "Email invitation"}</button>
      {step === "ask" && <button type="button" className="ov-btn" onClick={() => { setError(""); go("idle"); }}>Cancel</button>}
    </>
  );
}

function ActionRow({ item, navigate, onRemind }) {
  const [busy, setBusy] = useState(false);
  const sev = SEVERITY[item.severity] || SEVERITY[2];
  return (
    <div className="ov-row">
      <span className="ov-dot" style={{ background: sev.dot, margin: "6px 0 0" }} role="img" aria-label={sev.name}/>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div className="ov-row-title m-wrap">{item.title}</div>
        {item.detail && <div className="ov-row-meta m-wrap">{item.detail}</div>}
      </div>
      <div className={`ov-btns ov-reveal${busy ? " ov-stay" : ""}`}>
        {item.inviteTenantId && <RemindButton onSend={() => onRemind(item.inviteTenantId)} onBusy={setBusy}/>}
        {!busy && <button type="button" className="ov-btn" aria-label={`${item.action.label}: ${item.title}`} onClick={() => navigate(item.action.to)}>{item.inviteTenantId ? "Open" : item.action.label}</button>}
      </div>
    </div>
  );
}

function ActionCenter({ attention, loading, navigate, onRemind }) {
  const [all, setAll] = useState(false);
  const items = all ? attention : attention.slice(0, SHOWN);
  return (
    <section className="ov-card ov-5 ov-feed ov-actions" aria-label="Action Center">
      <div className="ov-feed-head">
        <h2 className="ov-title">Action Center</h2>
        {!loading && attention.length > 0 && <span className="ov-muted">{attention.length} waiting on you</span>}
      </div>
      {loading ? [0, 1, 2].map((i) => <Skeleton key={i} h={66} style={{ borderRadius: 12, marginBottom: 8 }}/>)
        : !attention.length ? (
          <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "14px 10px" }}>
            <span className="ov-badge" style={{ background: C.greenSoft, color: C.green }}><Check size={18} aria-hidden="true"/></span>
            <div><div className="ov-row-title">You're all caught up</div><div className="ov-row-meta">New requests, balances and lease dates show up here.</div></div>
          </div>
        ) : items.map((a) => <ActionRow key={a.id} item={a} navigate={navigate} onRemind={onRemind}/>)}
      {attention.length > SHOWN && <button type="button" className="ov-btn" style={{ margin: "4px 8px" }} onClick={() => setAll((v) => !v)}>{all ? "Show fewer" : `Show all ${attention.length}`}</button>}
    </section>
  );
}

// ─── Recent Activity ──────────────────────────────────────────────────────────
const BADGE = {
  green: { background: C.greenSoft, color: C.green },
  gold:  { background: C.amberSoft, color: C.amber },
  red:   { background: C.redSoft,   color: C.red },
  muted: { background: C.raised,    color: C.textSub },
};

function RecentActivity({ events, loading, navigate }) {
  return (
    <section className="ov-card ov-7 ov-feed" aria-label="Recent Activity">
      <div className="ov-feed-head"><h2 className="ov-title">Recent Activity</h2></div>
      {loading && [0, 1, 2, 3].map((i) => <Skeleton key={i} h={52} style={{ borderRadius: 12, marginBottom: 8 }}/>)}
      {!loading && !events.length && <p className="ov-muted" style={{ padding: "8px 10px", fontSize: 13.5 }}>Payments and maintenance requests show up here.</p>}
      {!loading && events.map((ev) => (
        <button key={ev.id} type="button" className="ov-row" onClick={() => navigate(ev.to)}>
          <span className="ov-badge" aria-hidden="true">{ev.who ? initialsOf(ev.who) : <Wrench size={16}/>}</span>
          <span style={{ flex: 1, minWidth: 0 }}>
            <span className="ov-row-title m-truncate" style={{ display: "block" }}>{ev.label}</span>
            <span className="ov-row-meta m-truncate" style={{ display: "block" }}>{[ev.loc, shortDate(ev.at)].filter(Boolean).join(" · ")}</span>
          </span>
          <span className="ov-view ov-reveal" aria-hidden="true">{ev.who !== undefined ? "View payments" : "View request"}<ArrowRight size={14}/></span>
          {ev.badge && <span className="ov-pill" style={BADGE[ev.badgeTone] || BADGE.muted}>{ev.badge}</span>}
        </button>
      ))}
    </section>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────
const EMPTY = { properties: [], units: [], tenants: [], payments: [], tickets: [], recentTickets: [], incidents: [], requests: [], balances: { mode: "loading", byTenant: new Map(), coTenantIds: new Set(), leaseByTenant: new Map() } };

export default function LandlordDashboard() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { data, loading: loadingAny, error, reload } = useScopedLoad("dashboard", loadDashboard);
  const loading = loadingAny && !data;
  const d = data || EMPTY;

  const now  = new Date();
  const view = viewDate(params.get("month"), now);   // the month picked in the top bar
  const billed   = billedRent(d.requests, monthKey(view));
  const rentData = billed || computeRentCollection(d.payments, d.units, d.tenants, view);
  const unbilled = billed ? unitsWithoutRent(d.requests, { tenants: d.tenants, units: d.units, month: monthKey(view) }) : [];
  // Compared only when last month is complete in Modus; a half-recorded month would make this one look better than it is.
  const pace     = billedRent(d.requests, monthChoices(now)[1].key) ? rentPace(d.payments, now) : null;

  const occupied      = new Set(d.tenants.filter((t) => t.unit_id).map((t) => t.unit_id));
  const totalUnits    = d.units.length;
  const occupiedCount = d.units.filter((u) => occupied.has(u.id)).length;
  const vacantCount   = totalUnits - occupiedCount;
  const occupancyPct  = totalUnits > 0 ? Math.round((occupiedCount / totalUnits) * 100) : null;
  const unitsInOrder  = [...d.units].sort((a, b) => String(a.unit_number).localeCompare(String(b.unit_number), undefined, { numeric: true }));

  const activeMaint = d.tickets.length;
  const urgentMaint = d.tickets.filter((t) => t.is_emergency || t.priority === "urgent").length;
  const trend       = ticketTrend(d.recentTickets, now);

  const ends   = leaseEnds(d.tenants, now);
  const soon60 = ends.filter((e) => e.days <= 60).length;

  const attention = loading ? [] : buildAttention({
    tickets: d.tickets, incidents: d.incidents, tenants: d.tenants,
    balances: d.balances, pendingByLease: pendingByObligation(d.payments), leaseByTenant: d.balances?.leaseByTenant, now,
  });

  // Same request as "Resend Invite" on the tenant's page. → an error message, or null when it was sent.
  async function remind(tenantId) {
    const t = d.tenants.find((x) => x.id === tenantId);
    if (!t?.email) return "No email on file";
    const property = d.properties.find((p) => p.id === t.units?.property_id);
    const { error: failed } = await supabase.functions.invoke("invite-tenant", {
      body: { tenant_id: t.id, tenant_name: t.name, tenant_email: t.email, unit_number: t.units?.unit_number || "—", property_name: property?.name || "—", landlord_name: "Modus Property Management" },
    });
    return failed ? await functionErrorMessage(failed) : null;
  }

  return (
    <LandlordLayout openMaintenance={activeMaint}>
      <style>{CSS}</style>
      <div className="ov" aria-busy={loading}>
        <h1 className="ov-hide">Portfolio overview</h1>
        <JobHealth className="ov-12"/>
        <MoneyReviewNotice className="ov-12"/>
        {error && (
          <div role="alert" className="ov-12" style={{ background: C.redSoft, color: C.red, borderRadius: 12, padding: "12px 16px", fontSize: 13.5, display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            The overview couldn't load: {error}
            <button type="button" className="ov-btn" onClick={reload}>Retry</button>
          </div>
        )}

        <RentHero data={rentData} billed={!!billed} unbilled={unbilled} billsFailed={d.requests === null} loading={loading} view={view} isCurrent={view === now} pace={pace}/>

        <Kpi label="Occupancy" loading={loading} onClick={() => navigate("/landlord/properties")}
          value={occupancyPct != null ? `${occupancyPct}%` : "—"} sub={totalUnits ? `${occupiedCount} of ${totalUnits} occupied${vacantCount ? ` · ${vacantCount} vacant` : ""}` : "No units yet"}>
          <UnitBlocks units={unitsInOrder} occupied={occupied}/>
        </Kpi>
        <Kpi label="Open Maintenance" note="New requests, last 8 weeks" loading={loading} onClick={() => navigate("/landlord/maintenance")} tone={urgentMaint ? C.red : undefined}
          value={activeMaint} sub={[urgentMaint ? `${urgentMaint} urgent` : activeMaint ? "None urgent" : "All clear", trend.avgDays !== null && `avg ${trend.avgDays.toFixed(1)}d to close`].filter(Boolean).join(" · ")}>
          <WeekLine weeks={trend.weeks}/>
        </Kpi>
        <Kpi label="Leases Expiring" note="Next 12 months" loading={loading} onClick={() => navigate("/landlord/tenants")} tone={soon60 ? C.amber : undefined}
          value={soon60} sub={`Within 60 days${ends[0] ? ` · Next: Unit ${ends[0].unit} in ${ends[0].days} days` : ""}`}>
          <LeaseLine ends={ends}/>
        </Kpi>

        <ActionCenter attention={attention} loading={loading} navigate={navigate} onRemind={remind}/>
        <RecentActivity events={buildRecentActivity(d.payments, d.tickets)} loading={loading} navigate={navigate}/>
      </div>
    </LandlordLayout>
  );
}
