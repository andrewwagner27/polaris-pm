import { useState, useEffect, useRef } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { PortalShell, usePortalPage, useMenuNavigation } from "./ui/PortalShell";
import { supabase, sessionUser } from "./supabase";
import { usePageState } from "./lib/pageState";
import { runSafetySweep } from "./notifications";
import { C, themeMode, setLandlordTheme } from "./lib/landlordTheme";
import { monthChoices } from "./lib/overview";
import { QuickActions, CommandSearch } from "./ui/LandlordCommands";
import { Home, MessageSquare, Wrench, Users, Building2, KeyRound, CircleDollarSign, Settings, Sparkles, ChartLine, FileText, ShieldCheck,
  Ellipsis, PanelLeftOpen, PanelLeftClose, Sun, Moon, LogOut, User } from "lucide-react";
import { usePropertyScope, ALL, clearScopedCache } from "./lib/propertyScope";

function ModusMark({ size = 32 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <rect width="40" height="40" rx="10" fill={C.primary}/>
      <path d="M10.5 29V12.5L20 24L29.5 12.5V29" stroke={C.onPrimary} strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round"/>
    </svg>
  );
}

// Main pages, in the order an owner uses them day to day. The slim rail shows these as icons. Related pages (children)
// appear under them once the rail is open, so opening it never moves a main page.
// Hidden for now (unused, no records): Applications, Inspections and Budgets. Their pages still open by address;
// add them back here to show them again.
export const HIDDEN_PAGES = ["/landlord/applications", "/landlord/inspections", "/landlord/budgets"];
export const NAV = [
  { label: "Home",        path: "/landlord", icon: Home },
  { label: "Messages",    path: "/landlord/messages", icon: MessageSquare, children: [
    { label: "AI assistant",  path: "/landlord/agent", icon: Sparkles },
  ]},
  { label: "Maintenance", path: "/landlord/maintenance", icon: Wrench },
  { label: "Tenants",     path: "/landlord/tenants", icon: Users },
  { label: "Properties",  path: "/landlord/properties", icon: Building2 },
  { label: "Leasing",     path: "/landlord/leasing", icon: KeyRound },
  { label: "Money",       path: "/landlord/financials", icon: CircleDollarSign, children: [
    { label: "Money overview", path: "/landlord/snapshot", icon: ChartLine },
    { label: "Reports",       path: "/landlord/reports", icon: FileText },
    { label: "Insurance & taxes", path: "/landlord/bills", icon: ShieldCheck },
  ]},
  { label: "Settings",    path: "/landlord/settings", icon: Settings },
];
const RELATED = NAV.flatMap((i) => i.children || []);
const ALL_ITEMS = [...NAV, ...RELATED];

// Phone bottom bar: the four destinations used most, plus More for everything else.
const BOTTOM = [
  { label: "Home",        path: "/landlord",             icon: Home},
  { label: "Messages",    path: "/landlord/messages",    icon: MessageSquare, badgeKey: "msgs" },
  { label: "Maintenance", path: "/landlord/maintenance", icon: Wrench, badgeKey: "maint" },
  { label: "Money",       path: "/landlord/financials",  icon: CircleDollarSign},
];
// The More sheet: every menu page not on the bottom bar, grouped under its main page.
const BOTTOM_PATHS = BOTTOM.map((t) => t.path);
const MORE_GROUPS = [
  { label: null, items: NAV.filter((i) => !BOTTOM_PATHS.includes(i.path)) },
  ...NAV.filter((i) => i.children).map((i) => ({ label: i.label, items: i.children })),
];
const SECONDARY = MORE_GROUPS.flatMap((g) => g.items.map((i) => i.path));

// The global property selector. A UI filter only: RLS still decides what each query may return.
export function PropertyScopeSelect() {
  const { selectedPropertyId, setSelectedPropertyId, options, loading } = usePropertyScope();
  if (!loading && options.length <= 1) {
    // One property: nothing to choose. Show its name so the page context is still clear.
    return options[0] ? <span className="l-scope-static" title="Property">{options[0].name}</span> : null;
  }
  return (
    <label className="l-scope">
      <select value={selectedPropertyId} disabled={loading} onChange={(e) => setSelectedPropertyId(e.target.value)} aria-label="Property scope">
        <option value={ALL}>All Properties</option>
        {options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
      </select>
    </label>
  );
}

// The Overview's month (this one or the last), kept in the address so Back and refresh keep it.
function MonthSelect() {
  const [params, setParams] = useSearchParams();
  const months = monthChoices(new Date());
  const value = params.get("month") === months[1].key ? months[1].key : months[0].key;
  return (
    <label className="l-scope l-month">
      <select value={value} aria-label="Month shown for rent" onChange={(e) => setParams(e.target.value === months[0].key ? {} : { month: e.target.value }, { replace: true })}>
        {months.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
      </select>
    </label>
  );
}

function RailLink({ item, active, badge, onNavigate, small }) {
  const Icon = item.icon;
  return (
    <a href={item.path} className={`l-nav${small ? " l-nav-sub" : ""}`} aria-current={active ? "page" : undefined} aria-label={badge > 0 ? `${item.label}, ${badge} ${item.path === "/landlord/messages" ? "unread" : "open"}` : item.label}
      onClick={(e) => { e.preventDefault(); onNavigate(item.path); }}>
      <span className="l-nav-icon"><Icon size={small ? 16 : 19} strokeWidth={active ? 2 : 1.75} aria-hidden="true"/>{badge > 0 && <span className="l-nav-dot" aria-hidden="true"/>}</span>
      <span className="l-nav-label">{item.label}</span>
      {badge > 0 && <span className="l-nav-count" aria-hidden="true">{badge}</span>}
    </a>
  );
}

function RailContents({ isActive, onNavigate, openMaintenance, unreadMessages, landlordName, initials, showPopover, setShowPopover, signOut, pinned, setPinned }) {
  const PinIcon = pinned ? PanelLeftClose : PanelLeftOpen;
  // While the rail is slim, a related page lights up its main page.
  const parentActive = (item) => (item.children || []).some((c) => isActive(c.path));
  return (
    <>
      <a href="/landlord" className="l-brand" aria-label="Modus home" onClick={(e) => { e.preventDefault(); onNavigate("/landlord"); }}><ModusMark size={28}/></a>
      <nav aria-label="Main navigation" className="l-rail-nav">
        {NAV.map((item) => (
          <div key={item.path} className={parentActive(item) ? "l-has-active" : undefined}>
            <RailLink item={item} active={isActive(item.path)} onNavigate={onNavigate}
              badge={item.path === "/landlord/maintenance" ? openMaintenance : item.path === "/landlord/messages" ? unreadMessages : 0}/>
          </div>
        ))}
        <div className="l-related">
          {RELATED.map((item) => <RailLink key={item.path} item={item} small active={isActive(item.path)} onNavigate={onNavigate}/>)}
        </div>
      </nav>
      <div style={{ padding: "8px 10px 12px", position: "relative" }}>
        <button type="button" className="l-nav" aria-pressed={pinned} aria-label={pinned ? "Collapse menu" : "Keep menu open"} onClick={() => setPinned(!pinned)}>
          <span className="l-nav-icon"><PinIcon size={18} strokeWidth={1.75} aria-hidden="true"/></span>
          <span className="l-nav-label">{pinned ? "Collapse" : "Keep open"}</span>
        </button>
        {showPopover && (
          <div role="menu" className="l-menu" style={{ bottom: "calc(100% + 4px)", left: 10, width: 180 }}>
            <button role="menuitem" type="button" className="l-menu-item" onClick={() => { onNavigate("/landlord/settings"); setShowPopover(false); }}><Settings size={16} aria-hidden="true"/>Settings</button>
            <button role="menuitem" type="button" className="l-menu-item" onClick={() => setLandlordTheme(themeMode === "light" ? "dark" : "light")}>
              {themeMode === "light" ? <Moon size={16} aria-hidden="true"/> : <Sun size={16} aria-hidden="true"/>}{themeMode === "light" ? "Dark theme" : "Light theme"}
            </button>
            <button role="menuitem" type="button" className="l-menu-item" style={{ color: C.red }} onClick={signOut}><LogOut size={16} aria-hidden="true"/>Sign out</button>
          </div>
        )}
        <button type="button" className="l-nav" onClick={() => setShowPopover((p) => !p)} aria-haspopup="menu" aria-expanded={showPopover} aria-label={`Account${landlordName ? `: ${landlordName}` : ""}`}>
          <span className="l-nav-icon"><span className="l-avatar">{initials || <User size={15} strokeWidth={2.25} aria-hidden="true"/>}</span></span>
          <span className="l-nav-label m-truncate">{landlordName}</span>
        </button>
      </div>
    </>
  );
}

// Every management screen renders <LandlordLayout>. The shell itself is mounted once (LandlordShell) around all of them;
// this only hands it the page's badge counts and renders the page.
export default function LandlordLayout({ children, openMaintenance = 0, unreadMessages = 0 }) {
  const inShell = usePortalPage({ openMaintenance, unreadMessages });
  return inShell ? children : <Shell openMaintenance={openMaintenance} unreadMessages={unreadMessages}>{children}</Shell>;
}

export function LandlordShell() { return <PortalShell Shell={Shell}/>; }

function Shell({ children, openMaintenance = 0, unreadMessages = 0 }) {
  const { shownPath, navigate } = useMenuNavigation();
  const location  = useLocation();
  const [landlordName, setLandlordName] = usePageState("l.name", "");
  const [showPopover,  setShowPopover]  = useState(false);
  const [moreOpen,     setMoreOpen]     = useState(false);   // phone "More" sheet
  const [pinned,       setPinnedState]  = useState(() => { try { return localStorage.getItem("modus.railOpen") === "1"; } catch { return false; } });
  const setPinned = (on) => { setPinnedState(on); try { localStorage.setItem("modus.railOpen", on ? "1" : "0"); } catch { /* not remembered */ } };
  const railRef = useRef(null);
  useEffect(() => {
    if (!showPopover) return;
    const away = (e) => { if (!railRef.current?.contains(e.target)) setShowPopover(false); };
    const esc = (e) => { if (e.key === "Escape") setShowPopover(false); };
    document.addEventListener("mousedown", away); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [showPopover]);

  useEffect(() => {
    sessionUser().then(({ user }) => {
      const name = user?.user_metadata?.full_name || user?.email;
      if (name) setLandlordName(name);
    });
  }, []);

  // Safety net on every management page (throttled per tab): missed new-ticket alerts and unfinished tenant messages.
  useEffect(() => { runSafetySweep(); }, []);

  const moreBtnRef = useRef(null), sheetRef = useRef(null);

  // More sheet: focus moves in, Tab stays inside, Escape/scrim/link close it, focus returns to the More button.
  useEffect(() => {
    if (!moreOpen) return;
    const focusables = () => [...(sheetRef.current?.querySelectorAll("button, a[href]") || [])];
    focusables()[0]?.focus();
    const onKey = (e) => {
      if (e.key === "Escape") { e.preventDefault(); setMoreOpen(false); return; }
      if (e.key !== "Tab") return;
      const f = focusables(); if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (!sheetRef.current.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    const mq = window.matchMedia("(min-width: 1024px)");
    const onMq = (e) => { if (e.matches) setMoreOpen(false); };
    const prev = document.body.style.overflow;
    const btn = moreBtnRef.current;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    mq.addEventListener("change", onMq);
    return () => {
      document.body.style.overflow = prev; window.removeEventListener("keydown", onKey); mq.removeEventListener("change", onMq);
      if (btn?.isConnected && btn.offsetParent !== null) btn.focus();
    };
  }, [moreOpen]);

  function isActive(path) {
    if (path === "/landlord") return shownPath === "/landlord";
    return shownPath.startsWith(path);
  }
  const go = (path) => { setMoreOpen(false); setShowPopover(false); navigate(path); };
  const openPage = (path, options) => { setMoreOpen(false); setShowPopover(false); navigate(path, options); };
  const signOut = async () => { clearScopedCache(); await supabase.auth.signOut(); navigate("/landlord/login"); };

  // No name on the account: the email is the label and the picture is a person icon.
  const initials = landlordName.includes("@") ? "" : landlordName.split(" ").map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  // Messages fits the viewport: the shell never scrolls, only the conversation list and the message history do.
  const fit = location.pathname.startsWith("/landlord/messages");
  const current = ALL_ITEMS.filter((i) => isActive(i.path)).sort((a, b) => b.path.length - a.path.length)[0];
  const secondaryActive = SECONDARY.some((p) => isActive(p));
  const contents = { isActive, openMaintenance, unreadMessages, landlordName, initials, showPopover, setShowPopover, signOut, pinned, setPinned };

  return (
    <div className={`l-shell${C.scheme === "light" ? " l-light" : ""}${fit ? " m-fit" : ""}`} style={{ display: "flex", fontFamily: "var(--m-font)", fontSize: 14, color: C.text, background: C.bg }}>
      <style>{`
        
        body{background:${C.bg};}
        /* Every page starts at the same place: --l-x in from the menu (level with the header's text) and --l-top below the
           header. The scrollbar's space is always kept, so short and long pages line up too. */
        .l-shell{min-height:100vh;min-height:100dvh;--l-x:32px;--l-top:20px;}
        .l-shell .l-page,.l-shell .m-page{max-width:none;padding:var(--l-top) var(--l-x) 48px!important;}
        /* A wait shorter than this shows nothing, instead of flashing a placeholder. */
        .l-main :is(.m-late,.ov-skel,[style*="m-shimmer"]){animation:l-late .2s ease-out .4s both!important;}
        @keyframes l-late{from{opacity:0;}to{opacity:1;}}
        @media (min-width:1024px){html{scrollbar-gutter:stable;}}
        .m-fit .l-side{height:100%!important;min-height:0!important;}
        .l-side{width:${pinned ? 200 : 64}px;flex-shrink:0;position:sticky;top:0;height:100vh;z-index:96;transition:width .18s ease;}
        .l-rail{position:absolute;inset:0 auto 0 0;width:64px;display:flex;flex-direction:column;background:${C.rail};overflow:hidden auto;scrollbar-width:none;transition:width .18s ease,box-shadow .18s ease;}
        .l-rail::-webkit-scrollbar{display:none;}
        .l-rail.l-open,.l-rail:has(:focus-visible){width:200px;}
        @media (hover:hover){.l-rail:hover{width:200px;transition-delay:.08s;}}
        .l-side:not(.l-pinned) .l-rail:is(:hover,.l-open,:has(:focus-visible)){box-shadow:${C.overlay};}
        .l-brand{display:flex;align-items:center;width:44px;height:44px;margin:10px 10px 14px;padding-left:8px;border-radius:10px;flex-shrink:0;}
        .l-rail-nav{padding:0 10px;flex:1;display:flex;flex-direction:column;gap:2px;}
        .l-nav{position:relative;display:flex;align-items:center;width:100%;min-height:40px;padding:0;border:none;border-radius:10px;background:transparent;color:${C.textMuted};font:inherit;font-size:13.5px;font-weight:500;text-align:left;text-decoration:none;cursor:pointer;transition:background .15s,color .15s;}
        .l-nav:hover{background:rgba(${C.veil},0.05);color:${C.text};}
        .l-nav[aria-current="page"],.l-has-active .l-nav{background:rgba(${C.veil},0.08);color:${C.text};font-weight:600;}
        .l-nav[aria-current="page"]::before,.l-has-active .l-nav::before{content:"";position:absolute;left:4px;top:50%;width:4px;height:4px;margin-top:-2px;border-radius:50%;background:${C.text};}
        .l-nav-icon{position:relative;width:44px;flex-shrink:0;display:flex;align-items:center;justify-content:center;}
        .l-nav-dot{position:absolute;top:-3px;right:9px;width:8px;height:8px;border-radius:50%;background:${C.amberFill};border:2px solid ${C.rail};box-sizing:content-box;}
        .l-nav-label{flex:1;min-width:0;white-space:nowrap;opacity:0;transition:opacity .15s;}
        .l-nav-count{margin-right:10px;font-size:11px;font-weight:600;font-variant-numeric:tabular-nums;opacity:0;transition:opacity .15s;}
        .l-related{margin-top:10px;padding-top:10px;border-top:1px solid ${C.hairline};visibility:hidden;opacity:0;transition:opacity .15s;}
        .l-nav-sub{min-height:34px;font-size:12.5px;}
        .l-rail:is(.l-open,:has(:focus-visible)) :is(.l-nav-label,.l-nav-count,.l-related){opacity:1;visibility:visible;}
        @media (hover:hover){.l-rail:hover :is(.l-nav-label,.l-nav-count,.l-related){opacity:1;visibility:visible;}}
        .l-avatar{width:28px;height:28px;border-radius:50%;background:${C.primary};color:${C.onPrimary};display:flex;align-items:center;justify-content:center;font-size:10.5px;font-weight:600;}
        .l-menu{position:absolute;z-index:120;padding:6px;background:${C.surface};border-radius:12px;box-shadow:${C.overlay},0 0 0 1px ${C.hairline};}
        .l-menu-item{display:flex;align-items:center;gap:10px;width:100%;min-height:44px;padding:6px 10px;border:none;border-radius:8px;background:transparent;color:${C.text};font:inherit;font-size:13px;text-align:left;cursor:pointer;}
        .l-menu-item:hover,.l-menu-item:focus-visible{background:${C.raised};}
        .l-quick{display:inline-flex;align-items:center;gap:6px;min-height:36px;padding:0 14px 0 11px;border:none;border-radius:9px;background:${C.primary};color:${C.onPrimary};font:inherit;font-size:13px;font-weight:600;white-space:nowrap;cursor:pointer;transition:filter .15s;}
        .l-quick:hover{filter:brightness(${C.scheme === "light" ? 1.35 : 1.08});}
        .l-search{display:inline-flex;align-items:center;gap:8px;min-height:36px;padding:0 8px 0 11px;border:none;border-radius:9px;background:rgba(${C.veil},0.05);color:${C.textMuted};font:inherit;font-size:13px;cursor:pointer;transition:background .15s,color .15s;}
        .l-search:hover{background:rgba(${C.veil},0.08);color:${C.text};}
        .l-search kbd{font:inherit;font-size:11px;padding:2px 6px;border-radius:5px;background:${C.surface};color:${C.textMuted};}
        .l-cmd-scrim{position:fixed;inset:0;z-index:360;background:rgba(24,22,19,0.28);display:flex;justify-content:center;align-items:flex-start;padding:min(16vh,140px) 16px 16px;}
        .l-cmd{width:min(560px,100%);background:${C.surface};border-radius:14px;box-shadow:${C.overlay};overflow:hidden;}
        .l-cmd input{display:block;width:100%;min-height:54px!important;padding:0 18px;border:none!important;border-bottom:1px solid ${C.border}!important;outline:none!important;background:transparent;color:${C.text};font-size:16px;}
        .l-cmd-list{max-height:min(380px,50vh);overflow-y:auto;padding:6px;}
        .l-cmd-row{display:flex;align-items:center;gap:12px;min-height:44px;padding:0 12px;border-radius:8px;cursor:pointer;}
        .l-cmd-row[aria-selected="true"]{background:${C.raised};}
        .l-scope{position:relative;display:inline-flex;align-items:center;min-height:36px;min-width:0;max-width:min(320px,52vw);padding:0 10px;border-radius:9px;cursor:pointer;transition:background .15s;}
        .l-scope:hover{background:rgba(${C.veil},0.05);}
        .l-scope:focus-within{outline:2px solid ${C.focus};outline-offset:2px;}
        .l-scope select{appearance:none;-webkit-appearance:none;align-self:stretch;min-height:34px;background:transparent;border:none;outline:none;color:${C.text};font:inherit;font-size:14.5px;font-weight:600;padding-right:18px;min-width:0;max-width:100%;text-overflow:ellipsis;cursor:pointer;color-scheme:${C.scheme};}
        .l-scope select option{background:${C.surface};color:${C.text};font-weight:400;}
        .l-month select{color:${C.textMuted};font-size:13px;font-weight:500;font-variant-numeric:tabular-nums;}
        .l-scope select:focus-visible{outline:none;}
        .l-scope::after{content:"";position:absolute;right:12px;top:50%;width:6px;height:6px;border-right:1.5px solid ${C.textSub};border-bottom:1.5px solid ${C.textSub};transform:translateY(-70%) rotate(45deg);pointer-events:none;}
        .l-scope-static{padding:0 10px;font-size:14.5px;font-weight:600;color:${C.text};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:320px;}
        .l-header{position:sticky;top:0;z-index:95;display:flex;align-items:center;gap:6px;height:56px;padding:0 32px 0 22px;background:${C.bg};}
        .l-head-mark{display:none;line-height:0;}
        .l-page-name{font-size:13px;color:${C.textMuted};white-space:nowrap;}
        .l-bottom{display:none;}
        .l-content{flex:1;min-width:0;display:flex;flex-direction:column;}
        /* Big monitors: the menu and top bar grow with the Overview. */
        @media (min-width:2400px){ .l-shell{--l-x:41.6px;} .l-side,.l-header{zoom:1.3;} .l-side{height:calc(100vh / 1.3);} }
        @media (pointer:coarse){ .l-nav{min-height:44px;} .l-search,.l-quick,.l-scope{min-height:44px;} .l-scope select{min-height:42px;} }
        @media (max-width:1023px){
          .l-shell{--l-x:16px;--l-top:12px;}
          .l-shell{flex-direction:column;position:fixed;inset:0;min-height:0;overflow:hidden;padding-bottom:var(--m-bar-space);}
          .l-content{min-height:0;}
          .l-side{display:none!important;}
          .l-header{height:auto;min-height:56px;padding:6px 16px 6px 14px;padding-top:max(6px, env(safe-area-inset-top));}
          .l-head-mark{display:block;}
          .l-search{min-width:44px;min-height:44px;justify-content:center;} .l-search span,.l-search kbd{display:none;}
          .l-quick{min-height:44px;}
          .l-scope{min-height:44px;} .l-scope select{min-height:42px;}
          .l-main{min-height:0;overflow-x:hidden;overflow-y:auto;overscroll-behavior:contain;padding-bottom:12px;}
          .m-fit .l-main{padding-bottom:0;overflow:hidden;}
          @media (max-width:720px){ .l-quick{width:44px;padding:0;justify-content:center;} .l-quick span,.l-month,.l-page-name{display:none;} }
          .l-bottom{display:grid;grid-template-columns:repeat(5,1fr);position:fixed;left:0;right:0;bottom:0;height:var(--m-bar-space);z-index:90;background:${C.surface};border-top:1px solid ${C.border};padding:4px 4px calc(4px + env(safe-area-inset-bottom));}
          .l-tab{position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;min-height:56px;border:none;background:transparent;color:${C.textSub};font:inherit;font-size:11px;font-weight:500;text-decoration:none;border-radius:10px;cursor:pointer;}
          .l-tab[aria-current="page"],.l-tab.l-tab-on{color:${C.text};font-weight:600;}
          .l-tab[aria-current="page"]::before,.l-tab.l-tab-on::before{content:"";position:absolute;top:0;left:28%;right:28%;height:3px;border-radius:0 0 3px 3px;background:${C.text};}
          .l-tab-badge{position:absolute;top:6px;left:calc(50% + 6px);min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:${C.amber};color:${C.scheme === "light" ? "#FFFFFF" : C.bg};font-size:10px;font-weight:600;display:flex;align-items:center;justify-content:center;}
        }
        @keyframes l-sheet-in{from{transform:translateY(100%);}to{transform:none;}}
        @keyframes l-fade-in{from{opacity:0;}to{opacity:1;}}
        @media (prefers-reduced-motion:reduce){.l-sheet,.l-scrim{animation:none!important;} .l-side,.l-rail,.l-rail *{transition:none!important;}}
      `}</style>

      {/* Slim rail (1024px and up): icons, opening over the page on hover or keyboard focus; the pin keeps it open */}
      <div className={`l-side${pinned ? " l-pinned" : ""}`}>
        <div ref={railRef} className={`l-rail${pinned || showPopover ? " l-open" : ""}`}><RailContents {...contents} onNavigate={openPage}/></div>
      </div>

      <div className="l-content m-fit-col">
        {/* Header: page context + global property scope, on every size */}
        <header className="l-header">
          <span className="l-head-mark"><ModusMark size={22}/></span>
          <PropertyScopeSelect/>
          {current?.path === "/landlord" ? <MonthSelect/> : <span className="l-page-name">{current?.label || ""}</span>}
          <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 8 }}>
            <CommandSearch pages={ALL_ITEMS} navigate={openPage}/>
            <QuickActions navigate={openPage}/>
          </div>
        </header>
        <main data-page-scroll className="l-main m-fit-col" style={{ flex: 1, minWidth: 0 }}>{children}</main>
      </div>

      {/* Bottom navigation (phones) */}
      <nav className="l-bottom" aria-label="Main navigation">
        {BOTTOM.map((t) => {
          const active = isActive(t.path);
          const badge = t.badgeKey === "maint" && openMaintenance > 0 ? openMaintenance
                      : t.badgeKey === "msgs" && unreadMessages > 0 ? unreadMessages : 0;
          return (
            <a key={t.path} href={t.path} className="l-tab" aria-current={active ? "page" : undefined}
              onClick={(e) => { e.preventDefault(); go(t.path); }}>
              <t.icon size={22} strokeWidth={1.75} aria-hidden="true"/>
              <span>{t.label}</span>
              {badge > 0 && <span className="l-tab-badge" style={t.badgeKey === "msgs" ? { background: C.blue } : undefined} aria-label={t.badgeKey === "msgs" ? `${badge} unread messages` : `${badge} open`}>{badge}</span>}
            </a>
          );
        })}
        <button ref={moreBtnRef} type="button" className={`l-tab${secondaryActive ? " l-tab-on" : ""}`} aria-haspopup="dialog" aria-expanded={moreOpen} onClick={() => setMoreOpen(true)}>
          <Ellipsis size={22} aria-hidden="true"/>
          <span>More</span>
        </button>
      </nav>

      {/* More sheet (phones): every secondary page plus account actions */}
      {moreOpen && (
        <>
          <div className="l-scrim" onClick={() => setMoreOpen(false)} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", zIndex: 340, animation: "l-fade-in .15s ease-out" }}/>
          <div ref={sheetRef} className="l-sheet" role="dialog" aria-modal="true" aria-label="More pages"
            style={{ position: "fixed", left: 0, right: 0, bottom: 0, zIndex: 350, maxHeight: "85dvh", overflowY: "auto", background: C.surface, borderTop: `1px solid ${C.border}`, borderRadius: "16px 16px 0 0", padding: "8px 12px calc(12px + env(safe-area-inset-bottom))", animation: "l-sheet-in .2s ease-out" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "8px 6px 10px" }}>
              <div style={{ fontSize: 15, fontWeight: 600 }}>More</div>
              <button type="button" onClick={() => setMoreOpen(false)} aria-label="Close" style={{ width: 44, height: 44, background: "transparent", border: "none", color: C.textSub, fontSize: 18, cursor: "pointer", borderRadius: 10 }}>✕</button>
            </div>
            {MORE_GROUPS.map((g) => (
              <div key={g.items[0].path} style={{ marginBottom: 10 }}>
                {g.label && <div style={{ fontSize: 11, fontWeight: 600, color: C.textMuted, letterSpacing: "0.08em", textTransform: "uppercase", padding: "4px 6px 6px" }}>{g.label}</div>}
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                  {g.items.map((item) => {
                    const active = isActive(item.path);
                    return (
                      <a key={item.path} href={item.path} aria-current={active ? "page" : undefined} onClick={(e) => { e.preventDefault(); go(item.path); }}
                        style={{ display: "flex", alignItems: "center", minHeight: 48, padding: "0 14px", borderRadius: 10, border: `1px solid ${active ? C.text : C.border}`, background: C.raised, color: C.text, fontSize: 14, fontWeight: active ? 600 : 500, textDecoration: "none" }}>
                        {item.label}
                      </a>
                    );
                  })}
                </div>
              </div>
            ))}
            <button type="button" onClick={() => setLandlordTheme(themeMode === "light" ? "dark" : "light")} style={{ marginTop: 12, width: "100%", minHeight: 48, borderRadius: 10, border: `1px solid ${C.border}`, background: "transparent", color: C.text, fontSize: 14, fontWeight: 500, cursor: "pointer", fontFamily: "inherit" }}>
              {themeMode === "light" ? "Switch to dark theme" : "Switch to light theme"}
            </button>
            <button type="button" onClick={signOut} style={{ marginTop: 12, width: "100%", minHeight: 48, borderRadius: 10, border: `1px solid ${C.border}`, background: "transparent", color: C.red, fontSize: 14, fontWeight: 500, cursor: "pointer", fontFamily: "inherit" }}>
              Sign out{landlordName ? ` (${landlordName})` : ""}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
