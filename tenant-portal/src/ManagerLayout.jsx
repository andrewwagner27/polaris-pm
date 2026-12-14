/**
 * Layout shell for the Manager workspace — 7-destination consolidated nav.
 * Home · Inbox · Maintenance · Leasing · Portfolio · Rent · Tasks & Approvals
 */
import { useState, useEffect, useCallback } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { supabase } from "./supabase";
import { DARK as C } from "./lib/tokens";
import { usePropertyScope, ALL } from "./lib/propertyScope";
import { PropertyScopeSelect } from "./LandlordLayout";

function ModusMark({ size = 32 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <path d="M6 33V10L20 27L34 10V33" stroke={C.gold} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"/>
      <path d="M6 10L20 27L34 10" stroke={C.goldDim} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/>
    </svg>
  );
}

const NAV = [
  { label: "Home",              path: "/manager",           exact: true,  iconD: "M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1v-9.5Z" },
  { label: "Inbox",             path: "/manager/inbox",                   iconD: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10Z", badgeKey: "msgs" },
  { label: "Maintenance",       path: "/manager/maintenance",             iconD: "M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4 2.6-2.6Z", badgeKey: "maint" },
  { label: "Leasing",           path: "/manager/leasing",                 iconD: "M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9Z M9 22V12h6v10" },
  { label: "Portfolio",         path: "/manager/portfolio",               iconD: "M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16Z" },
  { label: "Rent",              path: "/manager/rent",                    iconD: "M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" },
  { label: "Tasks & Approvals", path: "/manager/tasks",                   iconD: "M9 11l3 3L22 4M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11", badgeKey: "approvals" },
];

function NavIcon({ d, size = 18 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ flexShrink: 0 }}>
      <path d={d} stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"/>
    </svg>
  );
}

export default function ManagerLayout({ children, openMaintenance = 0, unreadMessages = 0, pendingApprovals = 0 }) {
  const navigate = useNavigate();
  const location = useLocation();
  const [managerName, setManagerName] = useState("Manager");
  const [initials, setInitials]       = useState("M");
  const [showMore, setShowMore]       = useState(false);
  const [isLandlord, setIsLandlord]   = useState(false);

  useEffect(() => {
    supabase.auth.getUser().then(({ data: { user } }) => {
      if (!user) return;
      const meta = user.user_metadata || {};
      const full = [meta.first_name, meta.last_name].filter(Boolean).join(" ") || user.email?.split("@")[0] || "Manager";
      setManagerName(full);
      setInitials(full.split(" ").map(w => w[0]).join("").slice(0, 2).toUpperCase());
      supabase.from("profiles").select("role").eq("id", user.id).maybeSingle()
        .then(({ data }) => setIsLandlord(data?.role === "landlord"));
    });
  }, []);

  const isActive = useCallback((path, exact) => {
    if (exact || path === "/manager") return location.pathname === path || location.pathname === path + "/";
    return location.pathname.startsWith(path);
  }, [location.pathname]);

  async function signOut() {
    await supabase.auth.signOut();
    navigate("/landlord/login");
  }

  const badges = { maint: openMaintenance, msgs: unreadMessages, approvals: pendingApprovals };
  const BOTTOM_NAV = NAV.slice(0, 4); // Home, Inbox, Maintenance, Leasing on mobile

  return (
    <div style={{ display: "flex", minHeight: "100vh", background: C.bg, fontFamily: "var(--m-font)" }}>
      <style>{`
        *, *::before, *::after { box-sizing: border-box; }
        .mgr-nav-item { transition: background 0.12s, color 0.12s; }
        .mgr-nav-item:hover { background: ${C.raised} !important; color: ${C.text} !important; }
        .mgr-nav-active { background: ${C.goldDim} !important; color: ${C.action} !important; border-left-color: ${C.action} !important; }
        @media (max-width: 720px) { .mgr-sidebar { display: none !important; } .mgr-bottombar { display: flex !important; } .mgr-main { margin-left: 0 !important; } }
        @media (min-width: 721px) { .mgr-bottombar { display: none !important; } }
        ::-webkit-scrollbar { width: 4px; } ::-webkit-scrollbar-thumb { background: ${C.border}; border-radius: 2px; }
      `}</style>

      {/* Desktop sidebar */}
      <aside className="mgr-sidebar" style={{
        width: 232, background: C.surface, borderRight: `1px solid ${C.border}`,
        display: "flex", flexDirection: "column", position: "fixed", top: 0, left: 0, bottom: 0, zIndex: 10,
      }}>
        {/* Logo */}
        <div style={{ padding: "20px 18px 14px", borderBottom: `1px solid ${C.border}` }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
            <ModusMark size={28}/>
            <div>
              <div style={{ fontFamily: "var(--m-font-brand)", fontSize: 15, fontWeight: 600, color: C.text, letterSpacing: "0.1em" }}>MODUS</div>
              <div style={{ fontSize: 9, color: C.textMuted, letterSpacing: "0.16em" }}>PROPERTY MGMT</div>
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "7px 10px", background: C.raised, borderRadius: 8, border: `1px solid ${C.border}` }}>
            <div style={{ width: 30, height: 30, borderRadius: "50%", background: "rgba(106,174,240,0.15)", border: "1px solid rgba(106,174,240,0.3)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11, fontWeight: 600, color: C.blue, flexShrink: 0 }}>
              {initials}
            </div>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: C.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{managerName}</div>
              <div style={{ fontSize: 10, color: C.blue, fontWeight: 500 }}>{isLandlord ? "Owner" : "Property Manager"}</div>
            </div>
          </div>
        </div>

        {/* Property scope */}
        <div style={{ padding: "10px 14px", borderBottom: `1px solid ${C.border}` }}>
          <PropertyScopeSelect />
        </div>

        {/* Nav */}
        <nav style={{ flex: 1, padding: "10px 10px", overflowY: "auto" }}>
          {NAV.map((item) => {
            const active = isActive(item.path, item.exact);
            const badge = item.badgeKey ? badges[item.badgeKey] : 0;
            return (
              <div key={item.path}
                className={`mgr-nav-item${active ? " mgr-nav-active" : ""}`}
                style={{ display: "flex", alignItems: "center", gap: 9, padding: "9px 10px", borderRadius: 8, cursor: "pointer", fontSize: 13, fontWeight: active ? 600 : 400, color: active ? C.action : C.textSub, borderLeft: `2px solid transparent`, marginBottom: 2, position: "relative" }}
                onClick={() => navigate(item.path)}
              >
                <NavIcon d={item.iconD} size={17}/>
                <span style={{ flex: 1 }}>{item.label}</span>
                {badge > 0 && (
                  <span style={{ minWidth: 18, height: 18, borderRadius: 9, background: C.red, color: "#fff", fontSize: 10, fontWeight: 700, display: "flex", alignItems: "center", justifyContent: "center", padding: "0 4px" }}>
                    {badge > 9 ? "9+" : badge}
                  </span>
                )}
              </div>
            );
          })}
        </nav>

        {/* Footer */}
        <div style={{ padding: "12px 14px", borderTop: `1px solid ${C.border}` }}>
          {isLandlord && (
            <div className="mgr-nav-item" style={{ padding: "8px 10px", borderRadius: 7, fontSize: 12, color: C.textSub, cursor: "pointer", marginBottom: 4 }}
              onClick={() => navigate("/landlord")}>← Owner view</div>
          )}
          <div className="mgr-nav-item" style={{ padding: "8px 10px", borderRadius: 7, fontSize: 12, color: C.red, cursor: "pointer" }}
            onClick={signOut}>Sign out</div>
        </div>
      </aside>

      {/* Main content */}
      <main className="mgr-main" style={{ flex: 1, marginLeft: 232, minHeight: "100vh", overflowX: "hidden" }}>
        {/* Mobile header */}
        <div className="mgr-bottombar" style={{ display: "none", padding: "12px 16px", background: C.surface, borderBottom: `1px solid ${C.border}`, alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <ModusMark size={24}/>
            <div style={{ fontSize: 10, color: C.textMuted, letterSpacing: "0.14em" }}>MANAGER</div>
          </div>
          <PropertyScopeSelect />
        </div>

        {children}

        {/* Mobile bottom bar */}
        <nav className="mgr-bottombar" aria-label="Bottom navigation" style={{
          display: "none", position: "fixed", bottom: 0, left: 0, right: 0,
          background: C.surface, borderTop: `1px solid ${C.border}`,
          padding: "6px 0 max(6px, env(safe-area-inset-bottom))",
          zIndex: 20,
        }}>
          {BOTTOM_NAV.map((item) => {
            const active = isActive(item.path, item.exact);
            const badge = item.badgeKey ? badges[item.badgeKey] : 0;
            return (
              <button key={item.path}
                style={{ flex: 1, background: "none", border: "none", display: "flex", flexDirection: "column", alignItems: "center", gap: 3, padding: "6px 4px", cursor: "pointer", position: "relative", color: active ? C.action : C.textSub }}
                onClick={() => navigate(item.path)}
                aria-label={item.label} aria-current={active ? "page" : undefined}
              >
                {badge > 0 && (
                  <div style={{ position: "absolute", top: 2, right: "calc(50% - 14px)", width: 16, height: 16, borderRadius: "50%", background: C.red, color: "#fff", fontSize: 9, fontWeight: 600, display: "flex", alignItems: "center", justifyContent: "center" }}>
                    {badge > 9 ? "9+" : badge}
                  </div>
                )}
                <NavIcon d={item.iconD} size={20}/>
                <span style={{ fontSize: 9, fontWeight: 500, letterSpacing: "0.04em" }}>{item.label.split(" ")[0]}</span>
              </button>
            );
          })}
          <button style={{ flex: 1, background: "none", border: "none", display: "flex", flexDirection: "column", alignItems: "center", gap: 3, padding: "6px 4px", cursor: "pointer", color: showMore ? C.action : C.textSub }}
            onClick={() => setShowMore(m => !m)} aria-label="More navigation" aria-expanded={showMore}>
            <svg width={20} height={20} viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M5 12h.01M12 12h.01M19 12h.01" stroke="currentColor" strokeWidth="3" strokeLinecap="round"/></svg>
            <span style={{ fontSize: 9, fontWeight: 500 }}>More</span>
          </button>
        </nav>

        {/* Mobile "More" drawer */}
        {showMore && (
          <div style={{ position: "fixed", bottom: 60, left: 0, right: 0, background: C.surface, borderTop: `1px solid ${C.border}`, zIndex: 19, padding: "8px 0" }}
            onClick={() => setShowMore(false)}>
            {NAV.slice(4).map(item => (
              <div key={item.path} style={{ padding: "12px 20px", fontSize: 14, color: isActive(item.path) ? C.action : C.textSub, cursor: "pointer", display: "flex", alignItems: "center", gap: 10 }}
                onClick={() => navigate(item.path)}>
                <NavIcon d={item.iconD} size={18}/>
                {item.label}
              </div>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
