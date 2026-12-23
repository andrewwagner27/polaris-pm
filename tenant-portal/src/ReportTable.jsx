import { Fragment, useState } from "react";
import { ChevronDown, Download, FileText } from "lucide-react";
import { cellText, RIGHT } from "./lib/reports";
import { saveCSV, savePDF } from "./lib/reportExport";
import { INK, TONE } from "./lib/landlordPage";

export function Dot({ tone, children }) {
  return <span className="pg-status"><span className="pg-dot" aria-hidden="true" style={{ background: TONE[tone] || TONE.muted }}/>{children}</span>;
}
export function PageSelect({ children, ...props }) {
  return <span className="pg-select"><select {...props}>{children}</select><ChevronDown size={14} aria-hidden="true"/></span>;
}

function Cell({ column, row, onOpen, open }) {
  const v = row[column.key], blank = v == null || v === "" || (column.blankZero && v === 0);
  const text = blank ? (row._total ? "" : "—") : cellText(column, row);
  const cls = [RIGHT.has(column.type) && "r", (column.type === "unit" || column.lead || column.strong) && "b", (column.type === "unit" || column.lead) && "lead", blank && "none"].filter(Boolean).join(" ");
  const color = column.tone && !blank && v !== 0 && !row._total ? INK[column.tone] : undefined;
  return (
    <td className={cls} data-label={column.label} style={color ? { color, fontWeight: 600 } : undefined}>
      {column.type === "status" && !blank ? <Dot tone={row[`${column.key}Tone`]}>{text}</Dot>
        : column.type === "unit" ? (onOpen && !row._total
          ? <button type="button" className="pg-sort" aria-expanded={open} onClick={(e) => { e.stopPropagation(); onOpen(); }}>Unit {text} <ChevronDown size={13} aria-hidden="true" style={{ verticalAlign: "-2px", transform: open ? "rotate(180deg)" : "none" }}/></button>
          : row._total || blank ? text : `Unit ${text}`)
        : text}
    </td>
  );
}

// detail(row) → what opens under a row; action(row) → a button at the end of it (neither is exported).
export function ReportTable({ table, detail, action }) {
  const [openId, setOpen] = useState(null);
  const { columns, rows, total } = table;
  if (!rows.length) return <div className="pg-empty">{table.empty || "Nothing to show."}</div>;
  const span = columns.length + (action ? 1 : 0);
  return (
    <div className="pg-tablewrap">
      <table className="pg-table cards">
        <thead><tr>{columns.map((c) => <th key={c.key} scope="col" className={RIGHT.has(c.type) ? "r" : ""}>{c.label}</th>)}{action && <th aria-label="Actions"/>}</tr></thead>
        <tbody>
          {rows.map((r) => {
            const open = openId === r.id, toggle = detail ? () => setOpen(open ? null : r.id) : undefined;
            return (
              <Fragment key={r.id}>
                <tr className={r._total ? "total" : ""} onClick={toggle} style={toggle ? { cursor: "pointer" } : undefined}>
                  {columns.map((c) => <Cell key={c.key} column={c} row={r} onOpen={toggle} open={open}/>)}
                  {action && <td className="r" data-label="">{action(r)}</td>}
                </tr>
                {open && <tr className="plain detail"><td colSpan={span} data-label="">{detail(r)}</td></tr>}
              </Fragment>
            );
          })}
          {total && <tr className="total plain">{columns.map((c) => <Cell key={c.key} column={c} row={{ ...total, _total: true }}/>)}{action && <td className="none" data-label=""/>}</tr>}
        </tbody>
      </table>
    </div>
  );
}

export function ExportButtons({ report }) {
  const [state, setState] = useState("");
  async function pdf() {
    setState("busy");
    try { await savePDF(report); setState(""); } catch { setState("failed"); }
  }
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
      {state === "failed" && <span role="alert" style={{ fontSize: 12.5, color: INK.red }}>The PDF couldn’t be made. Try again.</span>}
      <button type="button" className="pg-btn" disabled={!report} onClick={() => saveCSV(report)}><Download size={14} aria-hidden="true"/>CSV</button>
      <button type="button" className="pg-btn" disabled={!report || state === "busy"} onClick={pdf}><FileText size={14} aria-hidden="true"/>{state === "busy" ? "Making PDF…" : "PDF"}</button>
    </div>
  );
}

// One report: title and exports, its figures, then its tables and notes.
// report: { title, meta, scope, stamp, kpis: [{ label, value, note, tone }], tables, notes }
export function ReportView({ title, sub, report, controls, children, detail, action, error, onRetry }) {
  const kpis = report?.kpis || [];
  return (
    <section aria-label={title}>
      <div className="pg-head" style={{ marginBottom: 14, alignItems: "center" }}>
        <div><h2 style={{ fontSize: 18, fontWeight: 600, margin: 0 }}>{title}</h2><p>{sub}</p></div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>{controls}<ExportButtons report={report}/></div>
      </div>
      {error && <div role="alert" className="pg-card pg-empty">This report couldn’t load: {error} <button type="button" className="pg-btn" onClick={onRetry}>Try again</button></div>}
      {!error && !report && <div className="pg-card pg-empty m-late">Loading…</div>}
      {!error && kpis.length > 0 && (
        <div className="pg-kpis" style={{ "--n": kpis.length }}>
          {kpis.map((k) => (
            <div key={k.label} className="pg-card pg-kpi">
              <span className="pg-kpi-label">{k.label}</span>
              <span className="pg-kpi-value" style={k.tone ? { color: INK[k.tone] } : undefined}>{k.value}</span>
              <span className="pg-kpi-note">{k.note}</span>
            </div>
          ))}
        </div>
      )}
      {!error && report && (children || report.tables.map((t, i) => (
        <div key={t.heading || i} style={{ marginTop: i ? 20 : 0 }}>
          {t.heading && <h3 style={{ fontSize: 14, fontWeight: 600, margin: "0 0 10px" }}>{t.heading}</h3>}
          <div className="pg-card pg-stick">
            <ReportTable table={t} detail={detail} action={action}/>
            {i === report.tables.length - 1 && report.notes?.length > 0 && <div className="pg-notes">{report.notes.map((n) => <p key={n}>{n}</p>)}</div>}
          </div>
        </div>
      )))}
    </section>
  );
}
