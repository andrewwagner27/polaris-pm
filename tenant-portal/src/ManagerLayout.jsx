/**
 * Shell of the manager workspace: seven destinations, the property selector and the account.
 * Mounted once around all manager routes, so changing page never rebuilds the sidebar or flashes.
 */
import { useEffect, useRef, useState } from "react";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import { supabase } from "./supabase";
import { DARK as C } from "./lib/tokens";
import { ManagerDataProvider, useManagerData } from "./lib/managerData";
import { Icon, initials } from "./ui/manager";
import "./manager.css";

const NAV = [
  { label: "Home",              path: "/manager",             icon: "home" },
  { label: "Inbox",             path: "/manager/inbox",       icon: "message",     badge: "inbox",       badgeText: "waiting for a reply" },
  { label: "Maintenance",       path: "/manager/maintenance", icon: "maintenance", badge: "maintenance", badgeText: "open" },
  { label: "Leasing",           path: "/manager/leasing",     icon: "leasing" },
  { label: "Portfolio",         path: "/manager/portfolio",   icon: "portfolio" },
  { label: "Rent",              path: "/manager/rent",        icon: "rent" },
  { label: "Tasks & Approvals", short: "Tasks", path: "/manager/tasks", icon: "approval", badge: "tasks", badgeText: "waiting for your answer" },
];
const isActive = (pathname, path) => (path === "/manager" ? /^\/manager\/?$/.test(pathname) : pathname.startsWith(path));

function ModusMark({ size = 28 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <path d="M6 33V10L20 27L34 10V33" stroke={C.gold} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"/>
      <path d="M6 10L20 27L34 10" stroke={C.goldDim} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/>
    </svg>
  );
}

// Show all properties, one, or any combination. Applies to every page and is remembered for this user.
function PropertyPicker() {
  const { options, scope, setScope, scopeName, loading } = useManagerData();
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  useEffect(() => {
    if (!open) return;
    const away = (e) => { if (e.type === "keydown" ? e.key === "Escape" : !box.current?.contains(e.target)) setOpen(false); };
    document.addEventListener("pointerdown", away); document.addEventListener("keydown", away);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", away); };
  }, [open]);
  if (loading || options.length === 0) return <div className="mw-pick-static">{loading ? " " : "No properties assigned"}</div>;
  if (options.length === 1) return <div className="mw-pick-static"><Icon name="portfolio" size={15} color={C.action}/>{options[0].name}</div>;
  const toggle = (id) => setScope(scope.includes(id) ? scope.filter((x) => x !== id) : [...scope, id]);
  return (
    <div className="mw-pick" ref={box}>
      <button type="button" aria-expanded={open} aria-label={`Properties shown: ${scopeName}`} onClick={() => setOpen((o) => !o)}>
        <Icon name="portfolio" size={15} color={C.action}/><span>{scopeName}</span><Icon name="down" size={14} color={C.textSub}/>
      </button>
      {open && (
        <div className="mw-pick-menu" role="group" aria-label="Choose properties">
          <label><input type="checkbox" checked={scope.length === 0} onChange={() => setScope([])}/>All properties</label>
          {options.map((p) => <label key={p.id}><input type="checkbox" checked={scope.includes(p.id)} onChange={() => toggle(p.id)}/>{p.name}</label>)}
        </div>
      )}
    </div>
  );
}

function NavLink({ item, className, onGo, size = 18, short }) {
  const { pathname } = useLocation();
  const { badges } = useManagerData();
  const navigate = useNavigate();
  const n = item.badge ? badges[item.badge] || 0 : 0;
  return (
    <a href={item.path} className={className} aria-current={isActive(pathname, item.path) ? "page" : undefined}
      onClick={(e) => { if (e.ctrlKey || e.metaKey) return; e.preventDefault(); navigate(item.path); onGo?.(); }}>
      <Icon name={item.icon} size={size}/><span>{short ? item.short || item.label : item.label}</span>
      {n > 0 && <b className="mw-badge" aria-label={`${n} ${item.badgeText}`}>{n > 99 ? "99+" : n}</b>}
    </a>
  );
}

function Shell() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { user, badges } = useManagerData();
  const [more, setMore] = useState(false);
  useEffect(() => { window.scrollTo(0, 0); }, [pathname]);
  async function signOut() { await supabase.auth.signOut(); navigate("/manager/login"); }
  const account = (
    <>
      {user?.isOwner && <button type="button" className="mw-foot" onClick={() => navigate("/landlord")}>Back to owner view</button>}
      <button type="button" className="mw-foot" onClick={signOut}>Sign out</button>
    </>
  );
  return (
    <div className="mw">
      <a className="mw-skip" href="#mw-main">Skip to content</a>
      <aside className="mw-side">
        <div className="mw-brand"><ModusMark/><div><b>MODUS</b><span>Manager workspace</span></div></div>
        <PropertyPicker/>
        <nav aria-label="Main navigation">{NAV.map((item) => <NavLink key={item.path} item={item} className="mw-nav"/>)}</nav>
        <div className="mw-user">
          <div>
            <span className="mw-avatar" aria-hidden="true" style={{ width: 32, height: 32, fontSize: 12 }}>{user ? initials(user.name) : ""}</span>
            <p><b>{user?.name || " "}</b><span>{user ? (user.isOwner ? "Owner" : "Property manager") : " "}</span></p>
          </div>
          {account}
        </div>
      </aside>
      <header className="mw-top"><ModusMark size={24}/><PropertyPicker/></header>
      <main id="mw-main" className="mw-main"><Outlet/></main>
      <nav className="mw-bottom" aria-label="Main navigation">
        {NAV.slice(0, 4).map((item) => <NavLink key={item.path} item={item} className="mw-tab" size={20} onGo={() => setMore(false)} short/>)}
        <button type="button" className="mw-tab" aria-expanded={more} aria-current={NAV.slice(4).some((i) => isActive(pathname, i.path)) ? "page" : undefined} onClick={() => setMore((m) => !m)}>
          <Icon name="more" size={20}/><span>More</span>{badges.tasks > 0 && <b className="mw-badge" aria-label={`${badges.tasks} waiting for your answer`}>{badges.tasks}</b>}
        </button>
      </nav>
      {more && (
        <>
          <div className="mw-scrim" onClick={() => setMore(false)}/>
          <div className="mw-sheet" role="dialog" aria-label="More pages">
            {NAV.slice(4).map((item) => <NavLink key={item.path} item={item} className="mw-nav" onGo={() => setMore(false)}/>)}
            {account}
          </div>
        </>
      )}
    </div>
  );
}

export default function ManagerLayout() {
  return <ManagerDataProvider><Shell/></ManagerDataProvider>;
}
