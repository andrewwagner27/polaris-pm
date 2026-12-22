// The two tools in the landlord top bar: search (Ctrl/⌘ K) and "+ Quick Action".
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Search, Plus, UserPlus, Receipt, Megaphone, Banknote, User } from "lucide-react";
import { supabase } from "../supabase";
import { C } from "../lib/landlordTheme";

const isMac = /Mac|iPhone|iPad/.test(navigator.platform || "");

export const QUICK_ACTIONS = [
  { label: "Message tenants",  sub: "Send a reminder or announcement", icon: Megaphone, to: "/landlord/messages",   open: "broadcast" },
  { label: "Record expense",   sub: "Repairs, utilities, supplies",    icon: Receipt,   to: "/landlord/financials", open: "expense" },
  { label: "Record payment",   sub: "Rent paid outside Modus",         icon: Banknote,  to: "/landlord/financials", open: "payment" },
  { label: "Add tenant",       sub: "And send their invitation",       icon: UserPlus,  to: "/landlord/tenants",    open: "add-tenant" },
];

export function QuickActions({ navigate }) {
  const [open, setOpen] = useState(false);
  const box = useRef(null), btn = useRef(null);
  useEffect(() => {
    if (!open) return;
    box.current?.querySelector("[role=menuitem]")?.focus();
    const away = (e) => { if (!box.current?.contains(e.target)) setOpen(false); };
    const key = (e) => {
      if (e.key === "Escape") { setOpen(false); btn.current?.focus(); return; }
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      e.preventDefault();
      const items = [...box.current.querySelectorAll("[role=menuitem]")], at = items.indexOf(document.activeElement);
      items[(at + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length].focus();
    };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", key); };
  }, [open]);
  return (
    <div ref={box} style={{ position: "relative" }}>
      <button ref={btn} type="button" className="l-quick" aria-haspopup="menu" aria-expanded={open} aria-label="Quick Action" onClick={() => setOpen((o) => !o)}>
        <Plus size={16} aria-hidden="true"/><span>Quick Action</span>
      </button>
      {open && (
        <div role="menu" aria-label="Quick actions" className="l-menu" style={{ right: 0, top: "calc(100% + 8px)", width: 272 }}>
          {QUICK_ACTIONS.map((a) => (
            <button key={a.open} role="menuitem" type="button" className="l-menu-item" onClick={() => { setOpen(false); navigate(a.to, { state: { open: a.open } }); }}>
              <a.icon size={17} strokeWidth={1.75} aria-hidden="true" style={{ color: C.textMuted, flexShrink: 0 }}/>
              <span><span style={{ display: "block", fontWeight: 500 }}>{a.label}</span><span style={{ display: "block", fontSize: 12, color: C.textMuted }}>{a.sub}</span></span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// Pages and tenants by name or unit. Opens from the button or Ctrl/⌘ K.
export function CommandSearch({ pages, navigate }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const [tenants, setTenants] = useState([]);
  const input = useRef(null), btn = useRef(null);

  const show = () => { setQ(""); setAt(0); setOpen(true); };
  const close = () => { setOpen(false); btn.current?.focus(); };
  useEffect(() => {
    const key = (e) => { if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") { e.preventDefault(); show(); } };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  useEffect(() => {
    if (!open) return;
    input.current?.focus();
    let live = true;
    supabase.from("tenants").select("id, name, archived, units(unit_number)").order("name").then(({ data }) => { if (live && data) setTenants(data.filter((t) => !t.archived)); });
    return () => { live = false; };
  }, [open]);

  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (text) => words.every((w) => text.toLowerCase().includes(w));
  const results = [
    ...pages.filter((p) => hit(p.label)).map((p) => ({ key: p.path, label: p.label, sub: "Page", icon: p.icon || Search, to: p.path })),
    ...(words.length ? tenants.filter((t) => hit(`${t.name || ""} unit ${t.units?.unit_number || ""}`)).slice(0, 8)
      .map((t) => ({ key: t.id, label: t.name || "Tenant", sub: t.units?.unit_number ? `Unit ${t.units.unit_number}` : "Tenant", icon: User, to: `/landlord/tenants/${t.id}` })) : []),
  ];
  const pick = (r) => { setOpen(false); navigate(r.to); };
  const onKey = (e) => {
    if (e.key === "Escape") { e.preventDefault(); close(); }
    else if (e.key === "Tab") e.preventDefault();   // focus stays in the search while it is open
    else if (e.key === "ArrowDown") { e.preventDefault(); setAt((i) => Math.min(i + 1, results.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setAt((i) => Math.max(i - 1, 0)); }
    else if (e.key === "Enter" && results[at]) { e.preventDefault(); pick(results[at]); }
  };
  return (
    <>
      <button ref={btn} type="button" className="l-search" onClick={show} aria-label="Search pages and tenants">
        <Search size={15} aria-hidden="true"/><span>Search</span><kbd>{isMac ? "⌘K" : "Ctrl K"}</kbd>
      </button>
      {open && createPortal(   // outside the top bar, so the menu is dimmed too
        <div className="l-cmd-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
          <div role="dialog" aria-modal="true" aria-label="Search" className="l-cmd" onKeyDown={onKey}>
            <input ref={input} value={q} onChange={(e) => { setQ(e.target.value); setAt(0); }} placeholder="Search pages, tenants or units"
              role="combobox" aria-expanded="true" aria-controls="l-cmd-list" aria-activedescendant={results[at] ? `l-cmd-${at}` : undefined} aria-label="Search pages, tenants or units"/>
            <div id="l-cmd-list" role="listbox" aria-label="Results" className="l-cmd-list">
              {results.map((r, i) => (
                <div key={r.key} id={`l-cmd-${i}`} role="option" aria-selected={i === at} className="l-cmd-row" onMouseMove={() => setAt(i)} onClick={() => pick(r)}
                  ref={i === at ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}>
                  <r.icon size={16} strokeWidth={1.75} aria-hidden="true" style={{ color: C.textMuted, flexShrink: 0 }}/>
                  <span className="m-truncate" style={{ flex: 1 }}>{r.label}</span>
                  <span style={{ fontSize: 12, color: C.textMuted }}>{r.sub}</span>
                </div>
              ))}
              {!results.length && <div style={{ padding: "18px 14px", color: C.textMuted }}>Nothing matches “{q}”.</div>}
            </div>
          </div>
        </div>, document.querySelector(".l-shell") || document.body)}
    </>
  );
}
