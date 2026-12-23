// Save a report as a file. Both formats come from the same table the screen draws (lib/reports.js).
import { RIGHT, cellText, reportCSV } from "./reports.js";

const slug = (s) => String(s).replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "");
const nameFor = (report, ext) => `${["Modus", slug(report.title), report.scope && slug(report.scope), slug(report.stamp)].filter(Boolean).join("_")}.${ext}`;

export function saveCSV(report) {
  const url = URL.createObjectURL(new Blob(["\uFEFF", reportCSV(report)], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a"); a.href = url; a.download = nameFor(report, "csv"); a.click();
  URL.revokeObjectURL(url);
}

const plain = (s) => String(s).replace(/→/g, "to").replace(/\u2212/g, "-");   // not in the PDF's built-in font

export async function savePDF(report) { (await buildPDF(report)).save(nameFor(report, "pdf")); }

export async function buildPDF(report) {
  // The PDF tools are large, so they download only when someone makes a PDF.
  const [{ jsPDF }, { autoTable }] = await Promise.all([import("jspdf"), import("jspdf-autotable")]);
  const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "letter" });
  const ink = [24, 22, 19], muted = [107, 102, 94], line = [233, 229, 221], W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), M = 14;
  doc.setFont("helvetica", "bold"); doc.setFontSize(17); doc.setTextColor(...ink); doc.text(plain(report.title), M, 18);
  doc.setFont("helvetica", "normal"); doc.setFontSize(9); doc.setTextColor(...muted);
  doc.text(plain((report.meta || []).map(([k, v]) => `${k}: ${v}`).join("   |   ")), M, 24.5);
  let y = 32;
  const kpis = report.kpis || [], w = (W - 2 * M) / Math.max(kpis.length, 1);
  kpis.forEach((k, i) => {
    doc.setFontSize(8); doc.setTextColor(...muted); doc.text(plain(k.label), M + i * w, y);
    doc.setFont("helvetica", "bold"); doc.setFontSize(13); doc.setTextColor(...ink); doc.text(plain(k.value), M + i * w, y + 6.5); doc.setFont("helvetica", "normal");
  });
  if (kpis.length) y += 13;
  for (const t of report.tables) {
    if (t.heading) {
      if (y > H - 35) { doc.addPage(); y = 18; }
      doc.setFont("helvetica", "bold"); doc.setFontSize(10.5); doc.setTextColor(...ink); doc.text(plain(t.heading), M, y + 3); y += 6;
    }
    const rows = [...t.rows, ...(t.total ? [{ ...t.total, _total: true }] : [])];
    autoTable(doc, {
      startY: y, margin: { left: M, right: M, bottom: 16 }, theme: "plain",
      head: [t.columns.map((c) => plain(c.label))],
      body: rows.length ? rows.map((r) => t.columns.map((c) => (r._section ? (c === t.columns[0] ? plain(r._section) : "") : r._total && r[c.key] == null ? "" : plain(cellText(c, r))))) : [[{ content: plain(t.empty || "Nothing to show."), colSpan: t.columns.length }]],
      styles: { font: "helvetica", fontSize: 8.5, cellPadding: { top: 2.2, bottom: 2.2, left: 1.5, right: 1.5 }, textColor: ink, lineColor: line, lineWidth: { bottom: 0.2 } },
      headStyles: { textColor: muted, fontStyle: "bold", fontSize: 8 },
      columnStyles: Object.fromEntries(t.columns.map((c, i) => [i, { halign: RIGHT.has(c.type) ? "right" : "left" }])),
      didParseCell: (d) => {
        if (d.section === "head" && RIGHT.has(t.columns[d.column.index]?.type)) d.cell.styles.halign = "right";
        if (d.section === "body" && (rows[d.row.index]?._total || rows[d.row.index]?._section)) d.cell.styles.fontStyle = "bold";
      },
    });
    y = doc.lastAutoTable.finalY + 9;
  }
  doc.setFontSize(8); doc.setTextColor(...muted); doc.setFont("helvetica", "normal");
  for (const n of report.notes || []) for (const part of doc.splitTextToSize(plain(n), W - 2 * M)) { if (y > H - 16) { doc.addPage(); y = 18; } doc.text(part, M, y); y += 4; }
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) { doc.setPage(i); doc.setFontSize(7.5); doc.setTextColor(...muted); doc.text("Prepared with Modus", M, H - 8); doc.text(`Page ${i} of ${pages}`, W - M, H - 8, { align: "right" }); }
  return doc;
}
