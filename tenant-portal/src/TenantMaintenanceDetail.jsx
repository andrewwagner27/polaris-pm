import { useState, useEffect } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { supabase } from "./supabase";
import { usePageState, usePageLoading } from "./lib/pageState";
import { TICKET_COLUMNS } from "./lib/maintenanceColumns";
import TenantLayout from "./TenantLayout";
import { MAX_PHOTOS, PHOTO_HELP, uploadTicketPhotos } from "./lib/ticketPhotos";
import { useTenant } from "./useTenant";
import { notifyLandlordTenantComment } from "./notifications";
import { getSignedStorageUrl } from "./storageUtils";

const C = {
  bg:       "#F5F3EE",
  surface:  "#FFFFFF",
  raised:   "#F8F7F4",
  border:   "#EAE6DE",
  text:     "#18181B",
  textSub:  "#52525B",
  textMuted:"#6B6B73",
  gold:     "#7A5C12",
  goldBg:   "#FBF6EC",
  goldDim:  "#C9A96E",
  blue:     "#1D4ED8",
  green:    "#15803D",
  red:      "#B91C1C",
  amber:    "#92400E",
};

const STATUS = {
  open:        { label: "Open",        color: "#92400E", bg: "rgba(240,164,48,0.13)" },
  in_progress: { label: "In Progress", color: "#1D4ED8", bg: "rgba(74,154,232,0.13)" },
  resolved:    { label: "Resolved",    color: "#166534", bg: "rgba(114,176,42,0.13)" },
};

const PRIORITY = {
  low:    { label: "Low",    color: "#166534", bg: "rgba(114,176,42,0.13)" },
  normal: { label: "Normal", color: "#1D4ED8", bg: "rgba(74,154,232,0.13)" },
  high:   { label: "High",   color: "#92400E", bg: "rgba(240,164,48,0.13)" },
  urgent: { label: "Urgent", color: "#B91C1C", bg: "rgba(224,85,85,0.13)" },
};

const CATEGORY_ICONS = {
  plumbing: "🚿", electrical: "⚡", hvac: "🌡️",
  appliance: "🍳", pest: "🐛", other: "🔧",
};

function useWindowWidth() {
  const [w, setW] = useState(window.innerWidth);
  useEffect(() => {
    const h = () => setW(window.innerWidth);
    window.addEventListener("resize", h);
    return () => window.removeEventListener("resize", h);
  }, []);
  return w;
}

// Resolves a stored photo (bare path or legacy public URL) to a displayable URL, or null.
async function resolvePhotoUrl(urlOrPath) {
  if (!urlOrPath) return null;
  if (urlOrPath.startsWith("http") && !urlOrPath.includes("supabase")) return urlOrPath;
  let signed;
  try { signed = await getSignedStorageUrl("maintenance-photos", urlOrPath); } catch { signed = null; }
  // Legacy public URLs keep working while the bucket is still public
  return signed || (urlOrPath.startsWith("http") ? urlOrPath : null);
}

function Badge({ config }) {
  if (!config) return null;
  return <span style={{ fontSize: 12, fontWeight: 600, padding: "3px 8px", borderRadius: 5, background: config.bg, color: config.color, whiteSpace: "nowrap" }}>{config.label}</span>;
}

export default function TenantMaintenanceDetail() {
  const navigate         = useNavigate();
  const { id }           = useParams();
  const { tenant, user } = useTenant();
  const width            = useWindowWidth();
  const isDesktop        = width >= 768;

  const [ticket, setTicket]         = usePageState(`t.ticket.${id}`, null);
  const [loading, setLoading]       = usePageLoading(`t.ticket.${id}`);
  const [comments, setComments]     = usePageState(`t.ticket.${id}.comments`, []);
  const [newComment, setNewComment] = useState("");
  const [posting, setPosting]       = useState(false);
  const [commentError, setCommentError] = useState("");
  const [lightbox, setLightbox]     = useState(null);
  const [signedPhotos, setSignedPhotos] = useState({ ticket: null, urls: [] });
  const [adding, setAdding]         = useState("");   // "" | "busy" | a message

  useEffect(() => { fetchTicket(); }, [id]);
  useEffect(() => { if (ticket) fetchComments(); }, [ticket?.id]);

  // Sign every photo once per ticket load; thumbnails and the lightbox reuse the result
  useEffect(() => {
    const photos = ticket?.photos || [];
    if (!photos.length) return;
    let cancelled = false;
    Promise.all(photos.map(resolvePhotoUrl)).then(urls => { if (!cancelled) setSignedPhotos({ ticket, urls }); });
    return () => { cancelled = true; };
  }, [ticket]);
  // Index-aligned with ticket.photos; undefined = still loading, null = unavailable
  const photoUrls = signedPhotos.ticket === ticket ? signedPhotos.urls : [];

  async function fetchTicket() {
    setLoading(true);
    const { data } = await supabase.from("maintenance_requests").select(TICKET_COLUMNS).eq("id", id).single();
    setTicket(data || null);
    setLoading(false);
  }

  // More photos on your own request, until it is resolved. Photos can be added, never removed.
  const canAddPhotos = ticket && ticket.tenant_id === tenant?.id && ticket.status !== "resolved" && (ticket.photos?.length || 0) < MAX_PHOTOS;
  async function addPhotos(e) {
    const files = Array.from(e.target.files || []).filter((f) => f.type.startsWith("image/")).slice(0, MAX_PHOTOS - (ticket.photos?.length || 0));
    e.target.value = "";
    if (!files.length) return;
    setAdding("busy");
    const { paths, failed } = await uploadTicketPhotos(supabase, id, files);
    let saved = false;
    if (paths.length) {
      // Start from the latest list, so photos added on another phone aren’t dropped.
      const { data: now } = await supabase.from("maintenance_requests").select("photos").eq("id", id).single();
      const { data, error } = now ? await supabase.from("maintenance_requests").update({ photos: [...(now.photos || []), ...paths] }).eq("id", id).select("id") : { data: null, error: true };
      saved = !error && data?.length > 0;
    }
    setAdding(!saved ? "The photos weren’t added. Try again, or message management." : failed ? `${failed} of ${files.length} photos weren’t added. Try those again.` : "Photos added");
    if (saved) await fetchTicket();
  }

  async function fetchComments() {
    const { data } = await supabase.from("maintenance_comments").select("*").eq("request_id", id).eq("visible_to_tenant", true).order("created_at", { ascending: true });
    setComments(data || []);
  }

  async function postComment() {
    if (!newComment.trim() || !user) return;
    setPosting(true); setCommentError("");
    const { data: saved, error } = await supabase.from("maintenance_comments").insert({
      request_id: id, author_id: user.id,
      author_name: tenant?.name || user.email,
      body: newComment.trim(), visible_to_tenant: true,
    }).select("id").single();
    if (error || !saved?.id) {   // keep what they wrote (F-28)
      setCommentError("Your comment wasn't sent. Check your connection and try again.");
      setPosting(false);
      return;
    }
    // The server reads the saved comment and emails management; nothing is sent if it didn't save.
    notifyLandlordTenantComment({ ticketId: id, commentId: saved.id });
    setNewComment("");
    await fetchComments();
    setPosting(false);
  }

  if (loading) return (
    <TenantLayout tenantName={tenant?.name}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", minHeight: "60vh", background: C.bg, color: C.textSub, fontSize: 14, fontFamily: "var(--m-font)" }}>Loading…</div>
    </TenantLayout>
  );

  if (!ticket) return (
    <TenantLayout tenantName={tenant?.name}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", minHeight: "60vh", background: C.bg, color: C.textSub, fontSize: 14, fontFamily: "var(--m-font)" }}>Ticket not found.</div>
    </TenantLayout>
  );

  const sc            = STATUS[ticket.status]   || STATUS.open;
  const pc            = PRIORITY[ticket.priority] || PRIORITY.normal;
  const icon          = CATEGORY_ICONS[ticket.category] || "🔧";
  const submittedDate = new Date(ticket.created_at).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
  const updatedDate   = ticket.updated_at ? new Date(ticket.updated_at).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" }) : null;

  return (
    <TenantLayout tenantName={tenant?.name}>
      <style>{`
        
        *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
        body { background: ${C.bg}; }
        ::-webkit-scrollbar { width: 4px; } ::-webkit-scrollbar-thumb { background: ${C.border}; border-radius: 2px; }
      `}</style>

      <div style={{ background: C.bg, minHeight: "100vh", color: C.text, fontFamily: "var(--m-font)", padding: isDesktop ? "28px 32px" : "16px" }}>

        {/* Back */}
        <button onClick={() => navigate("/maintenance")} style={{ display: "flex", alignItems: "center", gap: 6, minHeight: 44, fontSize: 13, color: C.gold, background: "none", border: "none", cursor: "pointer", fontFamily: "var(--m-font)", padding: 0, marginBottom: 8, transition: "color 0.15s" }}
          onMouseOver={e => e.currentTarget.style.color = C.gold}
          onMouseOut={e => e.currentTarget.style.color = C.gold}
        >← Back to requests</button>

        <div style={{ display: "flex", gap: 16, flexDirection: isDesktop ? "row" : "column", alignItems: isDesktop ? "flex-start" : "stretch" }}>

          {/* ── LEFT COLUMN ── */}
          <div style={{ flex: isDesktop ? "0 0 55%" : "1", minWidth: 0, display: "flex", flexDirection: "column", gap: 12 }}>

            {/* Header card */}
            <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, overflow: "hidden" }}>
              <div style={{ background: C.raised, borderBottom: `1px solid ${C.border}`, padding: "20px" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 12 }}>
                  <div style={{ width: 44, height: 44, borderRadius: 10, background: sc.bg, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 22, flexShrink: 0 }}>{icon}</div>
                  <div>
                    <div style={{ fontSize: 17, fontWeight: 600, color: C.text, marginBottom: 3 }}>{ticket.title}</div>
                    <div style={{ fontSize: 12, color: C.textSub }}>Submitted {submittedDate}</div>
                  </div>
                </div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <Badge config={sc} />
                  <Badge config={{ ...pc, label: `${pc.label} priority` }} />
                </div>
              </div>
              <div style={{ padding: "16px 20px" }}>
                {ticket.description && (
                  <div style={{ marginBottom: 16 }}>
                    <div style={{ fontSize:12, fontWeight: 600, color: C.textSub, marginBottom: 8 }}>Description</div>
                    <p style={{ fontSize: 13, color: C.textSub, lineHeight: 1.6, margin: 0 }}>{ticket.description}</p>
                  </div>
                )}
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                  {[
                    ["Category",     ticket.category || "—"],
                    ["Status",       sc.label],
                    ["Submitted",    submittedDate],
                    ["Last updated", updatedDate || submittedDate],
                    ["Vendor",       ticket.vendor_name || "Not assigned yet"],
                    ["Scheduled",    ticket.scheduled_date || "Not scheduled yet"],
                  ].map(([k, v]) => (
                    <div key={k} style={{ background: C.raised, borderRadius: 7, padding: "10px 12px" }}>
                      <div style={{ fontSize:12, color: C.textMuted, marginBottom: 4, }}>{k}</div>
                      <div style={{ fontSize: 13, fontWeight: 500, color: C.text }}>{v}</div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Photos */}
            {ticket.photos?.length > 0 && (
              <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: "16px 20px" }}>
                <div style={{ fontSize:12, fontWeight: 600, color: C.textSub, marginBottom: 12 }}>Photos ({ticket.photos.length})</div>
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {ticket.photos.map((_, i) => photoUrls[i] ? (
                    <img key={i} src={photoUrls[i]} alt={`photo-${i}`}
                      onClick={() => setLightbox({ urls: photoUrls, index: i })}
                      style={{ width: 80, height: 80, objectFit: "cover", borderRadius: 7, border: `1px solid ${C.border}`, cursor: "pointer" }} />
                  ) : (
                    <div key={i} style={{ width: 80, height: 80, borderRadius: 7, border: `1px solid ${C.border}`, background: C.raised, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, color: C.textMuted, textAlign: "center" }}>
                      {photoUrls[i] === null ? "Unavailable" : "…"}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {canAddPhotos && (
              <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: "16px 20px" }}>
                <div style={{ fontSize: 13, color: C.text, lineHeight: 1.5, marginBottom: 10 }}>{PHOTO_HELP}</div>
                <label style={{ display: "inline-flex", alignItems: "center", minHeight: 44, padding: "0 16px", border: `1px solid ${C.gold}`, borderRadius: 8, color: C.gold, fontSize: 14, fontWeight: 600, cursor: "pointer" }}>
                  {adding === "busy" ? "Adding…" : "Add photos"}
                  <input type="file" accept="image/*" multiple disabled={adding === "busy"} onChange={addPhotos} style={{ position: "absolute", width: 1, height: 1, opacity: 0 }}/>
                </label>
                {adding && adding !== "busy" && <div role="status" style={{ fontSize: 13, color: C.text, marginTop: 8 }}>{adding}</div>}
              </div>
            )}

            {/* Timeline */}
            <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, padding: "16px 20px" }}>
              <div style={{ fontSize:12, fontWeight: 600, color: C.textSub, marginBottom: 16 }}>Timeline</div>
              {[
                { color: C.amber, text: "Request submitted",                              time: submittedDate },
                ticket.vendor_name    && { color: C.blue,  text: `Assigned to ${ticket.vendor_name}`, time: updatedDate },
                ticket.scheduled_date && { color: C.blue,  text: `Scheduled for ${ticket.scheduled_date}`, time: updatedDate },
                ticket.status === "resolved" && { color: C.green, text: "Issue resolved ✓",   time: updatedDate },
              ].filter(Boolean).map((item, i) => (
                <div key={i} style={{ display: "flex", gap: 12, marginBottom: 12 }}>
                  <div style={{ width: 8, height: 8, borderRadius: "50%", background: item.color, flexShrink: 0, marginTop: 5 }} />
                  <div>
                    <div style={{ fontSize: 13, color: C.text }}>{item.text}</div>
                    <div style={{ fontSize: 12, color: C.textMuted, marginTop: 2 }}>{item.time}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* ── RIGHT COLUMN ── */}
          <div style={{ flex: isDesktop ? "0 0 42%" : "1", minWidth: 0, display: "flex", flexDirection: "column", gap: 12 }}>

            {/* PM notes */}
            {ticket.notes && (
              <div style={{ background: `rgba(74,154,232,0.08)`, border: `1px solid rgba(74,154,232,0.2)`, borderRadius: 12, padding: "16px 20px" }}>
                <div style={{ fontSize:12, fontWeight: 600, color: C.blue, marginBottom: 8 }}>Note from property manager</div>
                <p style={{ fontSize: 13, color: C.text, lineHeight: 1.6, margin: 0 }}>{ticket.notes}</p>
              </div>
            )}

            {/* Comments */}
            <div style={{ background: C.surface, border: `1px solid ${C.border}`, borderRadius: 12, overflow: "hidden" }}>
              <div style={{ padding: "14px 16px", borderBottom: `1px solid ${C.border}` }}>
                <div style={{ fontSize: 13, fontWeight: 600, color: C.text }}>Comments</div>
                <div style={{ fontSize: 12, color: C.textSub, marginTop: 2 }}>Everyone on your lease and your property manager can see these</div>
              </div>

              <div style={{ padding: "12px 16px", maxHeight: isDesktop ? 360 : "none", overflowY: isDesktop ? "auto" : "visible" }}>
                {comments.length === 0 && (
                  <div style={{ textAlign: "center", padding: "20px 0", color: C.textMuted, fontSize: 13 }}>No comments yet. Add one below.</div>
                )}
                {comments.map(c => {
                  const isMe = !!user && c.author_id === user.id;   // a co-tenant's comment keeps their own name
                  const displayName = c.author_name || "Property Manager";
                  const initials = displayName.split(" ").map(w => w[0]).join("").slice(0, 2).toUpperCase();
                  const date = new Date(c.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric" });
                  return (
                    <div key={c.id} style={{ marginBottom: 16, display: "flex", flexDirection: "column", alignItems: isMe ? "flex-end" : "flex-start" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 5, flexDirection: isMe ? "row-reverse" : "row" }}>
                        <div style={{ width: 24, height: 24, borderRadius: "50%", background: isMe ? C.goldDim : C.raised, border: `1px solid ${isMe ? C.goldDim : C.border}`, color: isMe ? C.gold : C.textSub, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight:600, flexShrink: 0 }}>{initials}</div>
                        <span style={{ fontSize: 12, fontWeight: 600, color: C.textSub }}>{displayName}</span>
                        <span style={{ fontSize: 12, color: C.textMuted }}>{date}</span>
                      </div>
                      <div style={{ maxWidth: "82%", background: isMe ? C.goldDim : C.raised, border: `1px solid ${isMe ? C.goldDim : C.border}`, borderRadius: isMe ? "14px 4px 14px 14px" : "4px 14px 14px 14px", padding: "10px 14px" }}>
                        <p style={{ fontSize: 13, color: C.text, lineHeight: 1.5, margin: 0 }}>{c.body}</p>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div style={{ padding: "12px 16px", borderTop: `1px solid ${C.border}` }}>
                {commentError && <div role="alert" style={{ fontSize:13,color:C.red,marginBottom:8 }}>{commentError}</div>}
                <textarea value={newComment} onChange={e => setNewComment(e.target.value)}
                  onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); postComment(); } }}
                  aria-label="Add a comment or question" placeholder="Add a comment or question…" rows={3}
                  style={{ width: "100%", padding: "10px 12px", fontSize: 13, border: `1px solid ${C.border}`, borderRadius: 7, resize: "none", fontFamily: "var(--m-font)", outline: "none", boxSizing: "border-box", color: C.text, background: C.raised, lineHeight: 1.5 }}
                />
                <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 8 }}>
                  <button onClick={postComment} disabled={posting || !newComment.trim()} style={{
                    minHeight: 44, padding: "8px 18px",
                    background: newComment.trim() ? C.goldDim : "transparent",
                    color: newComment.trim() ? C.text : C.textMuted,
                    border: `1px solid ${newComment.trim() ? C.goldDim : C.border}`,
                    borderRadius: 7, fontSize: 13, fontWeight: 600,
                    cursor: newComment.trim() ? "pointer" : "default",
                    fontFamily: "var(--m-font)", transition: "all 0.15s",
                  }}>{posting ? "Posting…" : "Post comment"}</button>
                </div>
              </div>
            </div>

            {/* Submit another */}
            <button onClick={() => navigate("/maintenance/new")} style={{
              width: "100%", padding: "12px", background: "transparent",
              border: `1px solid ${C.border}`, borderRadius: 8, fontSize: 13,
              fontWeight: 500, color: C.textSub, cursor: "pointer",
              fontFamily: "var(--m-font)", transition: "all 0.15s",
            }}
              onMouseOver={e => { e.currentTarget.style.borderColor = "#353A44"; e.currentTarget.style.color = C.text; }}
              onMouseOut={e => { e.currentTarget.style.borderColor = C.border; e.currentTarget.style.color = C.textSub; }}
            >+ Submit another request</button>
          </div>
        </div>
      </div>

      {/* Lightbox */}
      {lightbox && (
        <div onClick={() => setLightbox(null)} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.92)", zIndex: 200, display: "flex", alignItems: "center", justifyContent: "center" }}>
          <button onClick={e => { e.stopPropagation(); setLightbox(l => ({ ...l, index: (l.index - 1 + l.urls.length) % l.urls.length })); }} style={{ position: "absolute", left: 24, background: C.raised, border: `1px solid ${C.border}`, color: C.text, fontSize: 22, borderRadius: "50%", width: 44, height: 44, cursor: "pointer" }}>‹</button>
          {lightbox.urls[lightbox.index]
            ? <img src={lightbox.urls[lightbox.index]} alt="" style={{ maxHeight: "85vh", maxWidth: "85vw", borderRadius: 10 }} onClick={e => e.stopPropagation()} />
            : <div onClick={e => e.stopPropagation()} style={{ width: 160, height: 120, background: C.raised, borderRadius: 10, display: "flex", alignItems: "center", justifyContent: "center", color: C.textMuted, fontSize: 12 }}>Photo unavailable</div>}
          <button onClick={e => { e.stopPropagation(); setLightbox(l => ({ ...l, index: (l.index + 1) % l.urls.length })); }} style={{ position: "absolute", right: 24, background: C.raised, border: `1px solid ${C.border}`, color: C.text, fontSize: 22, borderRadius: "50%", width: 44, height: 44, cursor: "pointer" }}>›</button>
          <button onClick={() => setLightbox(null)} style={{ position: "absolute", top: 20, right: 20, background: C.raised, border: `1px solid ${C.border}`, color: C.textSub, fontSize: 13, borderRadius: 6, padding: "4px 10px", cursor: "pointer" }}>✕</button>
          <div style={{ position: "absolute", bottom: 20, color: C.textSub, fontSize: 13 }}>{lightbox.index + 1} / {lightbox.urls.length}</div>
        </div>
      )}
    </TenantLayout>
  );
}