// Shared pieces of the manager workspace: one page header, one card, one list row, one status tag.
/* eslint-disable react-refresh/only-export-components -- shared kit: small components plus the icon and severity tables they use */
import { DARK as C } from "../lib/tokens";
import { SOURCE_LABEL, useManagerData } from "../lib/managerData";
import { GhostBtn } from "./Button";

export const ICON = {
  home: "M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1v-9.5Z",
  message: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10Z",
  maintenance: "M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4 2.6-2.6Z",
  leasing: "M15.5 7.5a4 4 0 1 1-3.8 5.2L4 20.5V21h3v-2h2v-2h2l1.7-1.7M16.5 10.5h.01",
  portfolio: "M4 21V5a1 1 0 0 1 1-1h8a1 1 0 0 1 1 1v16M14 9h5a1 1 0 0 1 1 1v11M2 21h20M8 8h2M8 12h2M8 16h2",
  rent: "M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6",
  approval: "M9 11l3 3L22 4M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11",
  lease: "M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8l-5-5ZM14 3v5h5M9 13h6M9 17h6",
  insurance: "M12 3l8 3v6c0 4.5-3.2 7.8-8 9-4.8-1.2-8-4.5-8-9V6l8-3Z",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM20 20l-4-4",
  chevron: "M9 18l6-6-6-6", down: "M6 9l6 6 6-6", check: "M5 12l5 5L20 7", more: "M5 12h.01M12 12h.01M19 12h.01",
};
export function Icon({ name, size = 18, color = "currentColor", width = 1.7 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" style={{ flexShrink: 0 }}>
      <path d={ICON[name]} stroke={color} strokeWidth={name === "more" ? 3 : width} strokeLinecap="round" strokeLinejoin="round"/>
    </svg>
  );
}

export const SEVERITY = [{ label: "Now", color: C.red }, { label: "Today", color: C.amber }, { label: "Soon", color: C.textSub }, { label: "", color: C.textMuted }];

export function Tag({ children, color = C.textSub }) {
  return <span className="mw-tag" style={{ color, background: `color-mix(in srgb, ${color} 13%, transparent)` }}>{children}</span>;
}

export function Page({ title, sub, actions, children, wide }) {
  return (
    <div className={`mw-page${wide ? " mw-page-home" : ""}`} style={wide ? { maxWidth: 1360 } : undefined}>
      <header className="mw-head">
        <div style={{ minWidth: 0 }}>
          <h1>{title}</h1>
          {sub && <p>{sub}</p>}
        </div>
        {actions && <div className="mw-actions">{actions}</div>}
      </header>
      <LoadProblems/>
      {children}
    </div>
  );
}

// Sources that failed to load are named, so an empty list is never mistaken for "all clear".
export function LoadProblems() {
  const { errors, reload } = useManagerData();
  const failed = Object.keys(errors);
  if (!failed.length) return null;
  return (
    <div role="alert" className="mw-alert">
      <span>Couldn’t load {failed.map((f) => SOURCE_LABEL[f]).join(", ")}. Those items are missing from this page.</span>
      <GhostBtn small onClick={() => reload(...failed)}>Try again</GhostBtn>
    </div>
  );
}

export function Card({ title, count, link, onLink, children, label }) {
  return (
    <section className="mw-card" aria-label={label || title}>
      {title && (
        <div className="mw-card-head">
          <h2>{title}{count > 0 && <span className="mw-count">{count}</span>}</h2>
          {link && <button type="button" className="mw-link" onClick={onLink}>{link}</button>}
        </div>
      )}
      {children}
    </section>
  );
}

// A list row. With onClick it is a real button (keyboard and screen readers), otherwise plain content.
export function Row({ lead, title, sub, tag, tagColor, right, onClick, bar, selected }) {
  const inner = (
    <>
      {bar && <span className="mw-bar" style={{ background: bar }}/>}
      {lead}
      <span className="mw-row-text">
        <span className="mw-row-title">{title}</span>
        {sub && <span className="mw-row-sub">{sub}</span>}
      </span>
      {right}
      {tag && <Tag color={tagColor}>{tag}</Tag>}
      {onClick && <Icon name="chevron" size={15} color={C.textMuted}/>}
    </>
  );
  return onClick
    ? <button type="button" className={`mw-row mw-row-btn${selected ? " mw-row-on" : ""}`} onClick={onClick}>{inner}</button>
    : <div className="mw-row">{inner}</div>;
}

export function Tabs({ tabs, active, onChange, label }) {
  return (
    <div role="tablist" aria-label={label} className="mw-tabs">
      {tabs.map((t) => (
        <button key={t.key} type="button" role="tab" aria-selected={active === t.key} onClick={() => onChange(t.key)}>
          {t.label}{t.count > 0 && <span>{t.count}</span>}
        </button>
      ))}
    </div>
  );
}
export function Chips({ options, active, onChange, label }) {
  return (
    <div role="group" aria-label={label} className="mw-chips">
      {options.map((o) => (
        <button key={o.key} type="button" aria-pressed={active === o.key} onClick={() => onChange(o.key)}>{o.label}{o.count != null && <span>{o.count}</span>}</button>
      ))}
    </div>
  );
}

export function Empty({ children }) { return <p className="mw-empty">{children}</p>; }
export function Skeleton({ rows = 4 }) {
  return (
    <div className="mw-card" role="status" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => <div key={i} className="mw-skel"><i/><b style={{ width: `${62 - (i % 3) * 11}%` }}/></div>)}
    </div>
  );
}
export function Facts({ items }) {
  return <dl className="mw-facts">{items.filter(([, v]) => v).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>;
}
export const initials = (name) => (name || "?").split(" ").map((w) => w[0]).join("").slice(0, 2).toUpperCase();
export function Avatar({ name, size = 34 }) {
  return <span aria-hidden="true" className="mw-avatar" style={{ width: size, height: size, fontSize: Math.round(size * 0.36) }}>{initials(name)}</span>;
}
