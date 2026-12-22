/**
 * conversationExport.js — PDF export of a conversation thread.
 *
 * Uses jspdf + jspdf-autotable (already in dependencies) to produce a
 * landlord-branded transcript PDF. No data is sent to any external service;
 * the PDF is generated client-side and downloaded directly.
 *
 * Usage:
 *   import { exportConversationPDF } from "./lib/conversationExport";
 *   await exportConversationPDF(tenant, messages, { legalHold: true });
 */

const BRAND = "Modus Property Management";
const ACCENT = [201, 169, 110]; // gold

/**
 * @param {object} tenant  - { name, unit_number, property_name }
 * @param {Array}  messages - rows from the messages table (sorted ascending)
 * @param {object} [opts]
 * @param {boolean} [opts.legalHold] - stamp "LEGAL HOLD" in header
 * @param {string}  [opts.exportedBy] - name/email of exporting landlord
 */
export async function exportConversationPDF(tenant, messages, opts = {}) {
  // The PDF tools are large, so they download only when someone makes a PDF.
  const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([import("jspdf"), import("jspdf-autotable")]);
  const doc = new jsPDF({ orientation: "portrait", unit: "pt", format: "letter" });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 40;

  // ── Header ──────────────────────────────────────────────────────────────
  doc.setFillColor(...ACCENT);
  doc.rect(0, 0, pageW, 48, "F");

  doc.setTextColor(255, 255, 255);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(14);
  doc.text(BRAND, margin, 30);

  if (opts.legalHold) {
    doc.setTextColor(255, 80, 80);
    doc.setFontSize(10);
    doc.setFont("helvetica", "bold");
    doc.text("LEGAL HOLD", pageW - margin, 30, { align: "right" });
  }

  // ── Sub-header ───────────────────────────────────────────────────────────
  doc.setTextColor(40, 40, 40);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(12);
  doc.text(
    `Conversation: ${tenant.name} — Unit ${tenant.unit_number}`,
    margin,
    68
  );

  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.setTextColor(100, 100, 100);
  doc.text(tenant.property_name || "", margin, 82);

  const exportTs = new Date().toLocaleString("en-US", {
    dateStyle: "medium", timeStyle: "short",
  });
  doc.text(
    `Exported: ${exportTs}${opts.exportedBy ? `  ·  By: ${opts.exportedBy}` : ""}`,
    margin,
    94
  );

  if (opts.legalHold) {
    doc.setTextColor(180, 0, 0);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8);
    doc.text(
      "This record is under legal hold. Deletion is blocked until hold is released.",
      margin,
      106
    );
  }

  // ── Message table ─────────────────────────────────────────────────────────
  const rows = messages.map((m) => {
    const isAI = m.sender_id === null || !!m.agent_name;
    const sender = isAI
      ? (m.agent_name ? `${m.agent_name} (AI)` : "Modus AI")
      : m._senderLabel || (m.sender_id ? "Management" : "Tenant");

    const ts = m.created_at
      ? new Date(m.created_at).toLocaleString("en-US", {
          month: "short", day: "numeric",
          hour: "numeric", minute: "2-digit",
        })
      : "";

    const bodyLines = [m.body || ""];
    if (m.edited_at) {
      bodyLines.push(`[Edited: ${new Date(m.edited_at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}]`);
    }
    if (m.legal_hold) {
      bodyLines.push("[LEGAL HOLD]");
    }

    return [ts, sender, bodyLines.join("\n")];
  });

  const startY = opts.legalHold ? 120 : 108;

  autoTable(doc, {
    startY,
    head: [["Time", "Sender", "Message"]],
    body: rows,
    margin: { left: margin, right: margin },
    styles: {
      fontSize: 9,
      cellPadding: 5,
      valign: "top",
      lineColor: [220, 220, 220],
      lineWidth: 0.5,
      textColor: [40, 40, 40],
    },
    headStyles: {
      fillColor: ACCENT,
      textColor: [255, 255, 255],
      fontStyle: "bold",
      fontSize: 9,
    },
    columnStyles: {
      0: { cellWidth: 90 },
      1: { cellWidth: 95 },
      2: { cellWidth: "auto" },
    },
    alternateRowStyles: { fillColor: [252, 250, 246] },
    didDrawPage: (data) => {
      // Footer on every page
      doc.setFontSize(8);
      doc.setTextColor(160, 160, 160);
      doc.setFont("helvetica", "normal");
      const pageNum = doc.internal.getCurrentPageInfo().pageNumber;
      const totalPages = doc.internal.getNumberOfPages();
      doc.text(
        `${BRAND}  ·  Page ${pageNum} of ${totalPages}  ·  ${exportTs}`,
        pageW / 2,
        pageH - 18,
        { align: "center" }
      );
    },
  });

  // ── Summary row ───────────────────────────────────────────────────────────
  const finalY = doc.lastAutoTable?.finalY ?? startY;
  if (finalY + 40 < pageH - 40) {
    doc.setFontSize(8);
    doc.setTextColor(120, 120, 120);
    doc.setFont("helvetica", "italic");
    doc.text(
      `${messages.length} message${messages.length !== 1 ? "s" : ""} · Thread exported in full`,
      margin,
      finalY + 20
    );
  }

  const slug = tenant.name.replace(/[^a-zA-Z0-9]+/g, "-").toLowerCase();
  const dateStr = new Date().toISOString().slice(0, 10);
  const holdTag = opts.legalHold ? "-LEGALHOLD" : "";
  doc.save(`conversation-${slug}-${dateStr}${holdTag}.pdf`);
}

/**
 * Augment message rows with a human-readable _senderLabel before export.
 * Pass tenantName for the tenant side, landlordName for the management side.
 */
export function labelMessages(messages, { tenantName, landlordName } = {}) {
  return messages.map((m) => {
    const isAI = m.sender_id === null || !!m.agent_name;
    if (isAI) return m;
    return {
      ...m,
      _senderLabel: m._isFromTenant ? (tenantName || "Tenant") : (landlordName || "Management"),
    };
  });
}
