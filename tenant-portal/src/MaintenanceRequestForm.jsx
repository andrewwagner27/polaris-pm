import { useSessionDraft } from "./lib/useSessionDraft";
import { useNavigate } from 'react-router-dom';
import { useState, useRef } from "react";
import { supabase } from "./supabase";
import { useTenant } from "./useTenant";
import { notifyNewMaintenanceTicket } from "./notifications";
import { getSignedStorageUrl } from "./storageUtils";
import TenantLayout from "./TenantLayout";
import EmergencyNumbers from "./ui/EmergencyNumbers";
import { PHOTO_HELP, photosExpected, uploadTicketPhotos } from "./lib/ticketPhotos";
import { managementContact, urgentPhoneSentence } from "./lib/emergencyContact";
import { responsibilityFor } from "./lib/vendorRouting";
import { LOCKOUT_NOTE } from "../api/_lib/aiSafety.js";
import { assessSeverity } from "../api/_lib/emergencyRules.js";
import { ownerTopic, OPERATIONS_TENANT_NOTE, INCIDENT_TENANT_NOTE } from "../api/_lib/ownerRouting.js";

// Shown after "call 911 first". Unset (default): "There is no 24/7 emergency phone line yet."
const URGENT_PHONE_SENTENCE = urgentPhoneSentence(managementContact(import.meta.env.VITE_MANAGEMENT_URGENT_PHONE, import.meta.env.VITE_MANAGEMENT_URGENT_HOURS));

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

const CATEGORIES = [
  { id: "plumbing",   label: "Plumbing",  icon: "🚿" },
  { id: "electrical", label: "Electrical",icon: "⚡" },
  { id: "hvac",       label: "Heat / AC", icon: "🌡️" },
  { id: "appliance",  label: "Appliance", icon: "🍳" },
  { id: "pest",       label: "Pest",      icon: "🐛" },
  { id: "other",      label: "Other",     icon: "🔧" },
];

const PRIORITIES = [
  { id: "low",    label: "Low",    sub: "Not urgent",        color: C.green },
  { id: "normal", label: "Normal", sub: "Within a few days", color: C.blue  },
  { id: "high",   label: "High",   sub: "ASAP",              color: C.amber },
  { id: "urgent", label: "Urgent", sub: "Safety issue",      color: C.red   },
];

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const TIME_SLOTS = ["Morning (8am–12pm)", "Afternoon (12pm–5pm)", "Evening (5pm–8pm)"];

function Spinner() {
  return <span style={{ width:16, height:16, border:"2px solid rgba(201,169,110,0.3)", borderTopColor:C.gold, borderRadius:"50%", display:"inline-block", animation:"spin 0.7s linear infinite" }}/>;
}

function SectionLabel({ children, optional, htmlFor, id }) {
  const Element = htmlFor ? "label" : "div";
  return (
    <Element id={id} htmlFor={htmlFor} style={{ display:"block", fontSize:12, fontWeight:600, color:C.textSub, marginBottom:10, marginTop:24 }}>
      {children}{optional && <span style={{ fontWeight:400, textTransform:"none", letterSpacing:0, color:C.textMuted, fontSize:12, marginLeft:6 }}>(optional)</span>}
    </Element>
  );
}

function Checkbox({ checked, onChange, label, sub }) {
  return (
    <div onClick={onChange} style={{ display:"flex", alignItems:"flex-start", gap:10, padding:"10px 12px", background:checked?`${C.gold}08`:C.raised, border:`1px solid ${checked?C.goldDim:C.border}`, borderRadius:8, cursor:"pointer", transition:"all 0.12s" }}>
      <div style={{ width:16, height:16, borderRadius:4, border:`2px solid ${checked?C.gold:C.border}`, background:checked?C.gold:"transparent", display:"flex", alignItems:"center", justifyContent:"center", flexShrink:0, marginTop:1, transition:"all 0.12s" }}>
        {checked && <span style={{ fontSize:12, color:C.bg, fontWeight:600 }}>✓</span>}
      </div>
      <div>
        <div style={{ fontSize:13, color:checked?C.text:C.textSub, fontWeight:checked?500:400 }}>{label}</div>
        {sub && <div style={{ fontSize:12, color:C.textMuted, marginTop:2 }}>{sub}</div>}
      </div>
    </div>
  );
}

const EMPTY_REQUEST = {
  category: "", title: "", description: "", priority: "normal",
  availDays: [], availTimes: [], entryAllowed: false, hasPets: false, petDetails: "", accessNotes: "",
};

export default function MaintenanceRequestForm() {
  const navigate = useNavigate();
  const { tenant, user, loading: tenantLoading } = useTenant();
  const key = user?.id && tenant?.id ? user.id + ":" + tenant.id + ":maintenance" : null;
  const [draft, setDraft] = useSessionDraft(key, EMPTY_REQUEST);
  const { category, title, description, priority, availDays, availTimes, entryAllowed, hasPets, petDetails, accessNotes } = draft;
  const update = (field, value) => setDraft(previous => ({
    ...previous,
    [field]: typeof value === "function" ? value(previous[field]) : value,
  }));
  const [photos, setPhotos]       = useState([]);
  const [noPhoto, setNoPhoto]     = useState(false);
  const [noPhotoReason, setNoPhotoReason] = useState("");
  const [ticketId, setTicketId]   = useState(null);
  const [errors, setErrors]       = useState({});
  const [loading, setLoading]     = useState(false);
  const [submitted, setSubmitted] = useState(null);
  const [ticket, setTicket]       = useState("");
  const [notice, setNotice]       = useState(null);   // /api/notify result for the new ticket
  const [submitError, setSubmitError] = useState("");
  // Lost keys / lock-out with nothing broken is the tenant's to arrange: explain first, submit only if the lock is broken.
  const [lockoutNotice, setLockoutNotice] = useState(false);  // the ticket could not be saved (form keeps its content)
  // Emergency safety steps shown the moment the tenant submits — never held back until the ticket is saved.
  const [safetyNow, setSafetyNow] = useState("");
  const [topicNote, setTopicNote] = useState("");   // property-operations / incident acknowledgement
  const [photoFailures, setPhotoFailures] = useState(0); // photos that didn't upload (ticket was still saved)
  const [dragging, setDragging]   = useState(false);
  const fileRef = useRef();
  // One id per request, made here. If the answer to a send is lost, sending the same request again finds the first
  // copy instead of creating a second ticket (F-43).
  const requestRef = useRef({ id: null, content: "" });

  function toggleDay(day) {
    update("availDays", d => d.includes(day) ? d.filter(x => x !== day) : [...d, day]);
  }
  function toggleTime(time) {
    update("availTimes", t => t.includes(time) ? t.filter(x => x !== time) : [...t, time]);
  }

  function validate() {
    const e = {};
    if (!category)          e.category = "Please select a category";
    if (!title.trim())      e.title    = "Please describe the issue briefly";
    if (priority !== "urgent" && availDays.length === 0)  e.avail = "Please select at least one available day";
    if (priority !== "urgent" && availTimes.length === 0) e.avail = (e.avail || "") + " and time";
    if (photosExpected({ priority, severity: assessSeverity(`${title}\n${description}`) }) && photos.length === 0 && !(noPhoto && noPhotoReason.trim())) e.photos = noPhoto ? "Please say why there’s no photo" : "Please add a photo, or tell us why you can’t";
    setErrors(e);
    // The missing field is often far above the button on a phone.
    if (Object.keys(e).length) requestAnimationFrame(() => { const at = document.querySelector("[data-field-error]"); at?.scrollIntoView({ block: "center" }); });
    return Object.keys(e).length === 0;
  }

  function handleFiles(files) {
    const newPhotos = [];
    Array.from(files).slice(0, 6 - photos.length).forEach(file => {
      if (!file.type.startsWith("image/")) return;
      newPhotos.push({ file, previewUrl: URL.createObjectURL(file) });
    });
    setPhotos(p => [...p, ...newPhotos].slice(0, 6));
  }

  async function handleSubmit(lockIsBroken = false) {
    if (!validate()) return;
    if (!lockIsBroken && responsibilityFor({ title, description }) === "tenant") { setLockoutNotice(true); return; }
    setLockoutNotice(false);
    const severity = assessSeverity(`${title}\n${description}`);
    setSafetyNow(severity?.level === "emergency" ? severity.guidance : "");
    const topic = ownerTopic(`${title}\n${description}`);
    setTopicNote(topic?.topic === "incident" ? INCIDENT_TENANT_NOTE : topic ? OPERATIONS_TENANT_NOTE : "");
    setLoading(true); setSubmitError("");
    try {

    const { data: { user: authUser } } = await supabase.auth.getUser();
    const tenantId = tenant?.id || authUser.id;

    const availability = {
      days:          availDays,
      times:         availTimes,
      entry_allowed: entryAllowed,
      has_pets:      hasPets,
      pet_details:   petDetails,
      access_notes:  accessNotes,
      ...(photos.length === 0 && noPhoto && noPhotoReason.trim() ? { no_photo_reason: noPhotoReason.trim().slice(0, 200) } : {}),
    };

    // Get unit_id directly from tenant record
    const { data: tenantRecord } = await supabase.from("tenants").select("unit_id").eq("id", tenantId).single();
    const unitId = tenantRecord?.unit_id || null;

    const content = JSON.stringify([category, title, description, priority, availability]);
    if (requestRef.current.content !== content) requestRef.current = { id: crypto.randomUUID(), content };
    const requestId = requestRef.current.id;
    let { data, error } = await supabase.from("maintenance_requests").insert({
      id: requestId,
      tenant_id: tenantId,
      unit_id:   unitId,
      category, title, description, priority, status: "open",
      availability,
    }).select("id").single();

    if (error?.code === "23505") { data = { id: requestId }; error = null; }   // the first try did arrive
    if (error || !data) {
      setSubmitError("We couldn't save your request. Check your connection and send it again; it won't create a duplicate. If anyone is in danger, call 911.");
      return;
    }

    // Alert management as soon as the ticket exists — before photo uploads, which can be slow or be cut
    // short if the tenant leaves the page. The server builds and addresses the alert from the saved ticket.
    const notifying = notifyNewMaintenanceTicket({ ticketId: data.id });

    if (photos.length > 0) {
      const { paths: photoUrls, failed } = await uploadTicketPhotos(supabase, data.id, photos.map((p) => p.file));
      let lost = failed;
      if (photoUrls.length > 0) {
        const { error: photoErr } = await supabase.from("maintenance_requests").update({ photos: photoUrls }).eq("id", data.id);
        if (photoErr) lost = photos.length;
      }
      setPhotoFailures(lost);
    }

    setTicketId(data.id);
    setTicket("MR-" + data.id.slice(0, 5).toUpperCase());
    setSubmitted(draft);
    setDraft(EMPTY_REQUEST);

    setNotice(await notifying);
    } catch {
      setSubmitError("Something went wrong while sending your request. Check your connection and try again. If anyone is in danger, call 911.");
    } finally {
      setLoading(false);
    }
  }

  if (submitted) return (
    <TenantLayout tenantName={tenant?.name}>
      <div style={{ background:C.bg, minHeight:"100vh", display:"flex", alignItems:"center", justifyContent:"center", fontFamily:"var(--m-font)", padding:20 }}>
        <div style={{ width:"100%", maxWidth:420, textAlign:"center" }}>
          <div style={{ width:64, height:64, borderRadius:"50%", background:`${C.green}18`, border:`1px solid ${C.green}33`, display:"flex", alignItems:"center", justifyContent:"center", margin:"0 auto 20px", fontSize:26, color:C.green }}>✓</div>
          <div style={{ fontFamily:"var(--m-font)", fontSize:"var(--m-fs-title)", fontWeight:600, color:C.text, marginBottom:6 }}>Request submitted</div>
          <div style={{ fontSize:14, color:C.textSub, marginBottom:notice?.emergency || safetyNow || topicNote || (notice && !["sent","duplicate"].includes(notice.status)) ? 14 : 28 }}>{topicNote ? "Your report was saved." : "We'll be in touch shortly to confirm a time."}</div>
          {(notice?.emergency || safetyNow) && (
            <div role="alert" style={{ background:`${C.red}12`, border:`1px solid ${C.red}55`, borderRadius:8, padding:"12px 14px", marginBottom:14, fontSize:13, color:C.text, textAlign:"left", lineHeight:1.5 }}>
              <strong style={{ color:C.red }}>Safety first.</strong> {notice?.emergency?.guidance || safetyNow}
            </div>
          )}
          {topicNote && (
            <div role="status" data-owner-topic style={{ background:C.raised, border:`1px solid ${C.border}`, borderRadius:8, padding:"12px 14px", marginBottom:14, fontSize:13, color:C.text, textAlign:"left", lineHeight:1.5 }}>{topicNote}</div>
          )}
          {photoFailures > 0 && (
            <div role="status" style={{ background:`${C.amber}12`, border:`1px solid ${C.amber}55`, borderRadius:8, padding:"12px 14px", marginBottom:14, fontSize:13, color:C.text, textAlign:"left", lineHeight:1.5 }}>
              {photoFailures === photos.length ? "Your photos" : `${photoFailures} of ${photos.length} photos`} couldn't be uploaded. Your request was still saved — open it from Maintenance to try the photos again.
            </div>
          )}
          {photos.length === 0 && ticketId && (
            <div role="status" style={{ background:C.raised, border:`1px solid ${C.border}`, borderRadius:8, padding:"12px 14px", marginBottom:14, fontSize:13, color:C.text, textAlign:"left", lineHeight:1.5 }}>
              <strong style={{ fontWeight:600 }}>Add photos as soon as it’s safe.</strong> Management uses them to see what happened and who pays. {PHOTO_HELP}
              <button type="button" onClick={() => navigate(`/maintenance/${ticketId}`)} style={{ display:"block", minHeight:44, marginTop:10, padding:"0 14px", border:`1px solid ${C.gold}`, borderRadius:8, background:"transparent", color:C.gold, fontSize:13, fontWeight:600, cursor:"pointer", fontFamily:"var(--m-font)" }}>Open this request to add photos</button>
            </div>
          )}
          {notice && !["sent","duplicate"].includes(notice.status) && (
            <div role="status" style={{ background:`${C.amber}12`, border:`1px solid ${C.amber}55`, borderRadius:8, padding:"12px 14px", marginBottom:24, fontSize:13, color:C.text, textAlign:"left", lineHeight:1.5 }}>
              Your request was saved, but we couldn't confirm that management was alerted. If it's urgent, contact management directly. If anyone is in danger, call 911.
            </div>
          )}
          <div style={{ background:C.surface, border:`1px solid ${C.border}`, borderRadius:10, padding:"16px", marginBottom:24, textAlign:"left" }}>
            {[["Ticket #", ticket], ["Category", CATEGORIES.find(c=>c.id===submitted.category)?.label], ["Issue", submitted.title], ["Priority", PRIORITIES.find(p=>p.id===submitted.priority)?.label]].map(([k,v],i,arr)=>(
              <div key={k} style={{ display:"flex", justifyContent:"space-between", padding:"7px 0", borderBottom:i<arr.length-1?`1px solid ${C.border}`:"none" }}>
                <span style={{ fontSize:13, color:C.textSub }}>{k}</span>
                <span style={{ fontSize:13, fontWeight:500, color:C.text }}>{v}</span>
              </div>
            ))}
          </div>
          <button onClick={() => navigate("/maintenance")} style={{ width:"100%", padding:"12px", background:"transparent", border:`1px solid ${C.border}`, borderRadius:8, fontSize:13, color:C.textSub, cursor:"pointer", fontFamily:"var(--m-font)" }}>← Back to requests</button>
        </div>
      </div>
    </TenantLayout>
  );

  if (!key) return <TenantLayout tenantName={tenant?.name}><p role="status" style={{ padding:24 }}>
    {tenantLoading ? "Loading your rental information…" : "Your rental information is unavailable. Refresh or contact management to report an issue."}
  </p></TenantLayout>;

  return (
    <TenantLayout tenantName={tenant?.name}>
      <style>{`
        
        @keyframes spin { to { transform: rotate(360deg); } }
        *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
        body { background: ${C.bg}; }
      `}</style>

      <div style={{ background:C.bg, minHeight:"100vh", color:C.text, fontFamily:"var(--m-font)", padding:"24px 20px 80px", maxWidth:680, margin:"0 auto" }}>

        <div style={{ fontFamily:"var(--m-font)", fontSize:"var(--m-fs-title)", fontWeight:600, color:C.text, marginBottom:4 }}>New request</div>
        <div style={{ fontSize:13, color:C.textSub, marginBottom:24 }}>Unit {tenant?.unit || "—"} · {tenant?.property || "—"}</div>

        {/* Category */}
        <SectionLabel>What's the issue?</SectionLabel>
        <div style={{ display:"grid", gridTemplateColumns:"repeat(3,1fr)", gap:8, marginBottom:4 }}>
          {CATEGORIES.map(cat => (
            <button key={cat.id} onClick={() => { update("category", cat.id); setErrors(e=>({...e,category:""})); }}
              style={{ padding:"14px 8px", border:`1px solid ${category===cat.id?C.goldDim:C.border}`, borderRadius:10, background:category===cat.id?`${C.gold}0F`:C.surface, cursor:"pointer", textAlign:"center", transition:"all 0.15s", fontFamily:"var(--m-font)" }}>
              <div style={{ fontSize:22, marginBottom:6 }}>{cat.icon}</div>
              <div style={{ fontSize:12, fontWeight:category===cat.id?600:400, color:category===cat.id?C.gold:C.textSub }}>{cat.label}</div>
            </button>
          ))}
        </div>
        {errors.category && <p data-field-error role="alert" style={{ fontSize:12, color:C.red, marginTop:6, marginBottom:0 }}>{errors.category}</p>}

        {/* Title */}
        <SectionLabel htmlFor="repair-title">Brief description</SectionLabel>
        <input id="repair-title" aria-invalid={Boolean(errors.title)} aria-describedby={errors.title ? "repair-title-error" : undefined} value={title} onChange={e=>{update("title", e.target.value);setErrors(p=>({...p,title:""}));}}
          placeholder="e.g. Kitchen faucet is dripping constantly" maxLength={80}
          style={{ width:"100%", padding:"11px 14px", fontSize:14, border:`1px solid ${errors.title?C.red:C.border}`, borderRadius:8, background:C.raised, color:C.text, outline:"none", boxSizing:"border-box", fontFamily:"var(--m-font)" }}/>
        {errors.title && <p data-field-error id="repair-title-error" role="alert" style={{ fontSize:12, color:C.red, marginTop:4, marginBottom:0 }}>{errors.title}</p>}

        {/* Description */}
        <SectionLabel htmlFor="repair-description" optional>More details</SectionLabel>
        <div style={{ position:"relative" }}>
          <textarea id="repair-description" value={description} onChange={e=>update("description", e.target.value)} maxLength={500}
            placeholder="When did it start? How often does it happen? Anything else we should know?" rows={4}
            style={{ width:"100%", padding:"11px 14px", fontSize:14, border:`1px solid ${C.border}`, borderRadius:8, background:C.raised, color:C.text, outline:"none", boxSizing:"border-box", resize:"vertical", minHeight:90, fontFamily:"var(--m-font)", lineHeight:1.5 }}/>
          <span style={{ position:"absolute", bottom:10, right:12, fontSize:12, color:C.textMuted }}>{description.length}/500</span>
        </div>

        {/* Priority */}
        <SectionLabel id="repair-priority">Priority</SectionLabel>
        <div role="note" data-emergency-banner style={{ background:`${C.red}0F`, border:`1px solid ${C.red}33`, borderRadius:8, padding:"10px 14px", marginBottom:10, fontSize:12, color:C.text, lineHeight:1.5 }}>
          <strong style={{ color:C.red }}>Fire, smoke, gas smell, sparking electrical, or anyone in danger? Call 911 first.</strong> For gas, leave the building and call from outside. Then submit this request. {URGENT_PHONE_SENTENCE}
        </div>
        <EmergencyNumbers key={priority === "urgent" ? "urgent" : "other"} propertyId={tenant?.property_id} open={priority === "urgent"}/>
        <div role="group" aria-labelledby="repair-priority" style={{ display:"flex", flexDirection:"column", gap:8 }}>
          {PRIORITIES.map(p => (
            <label key={p.id}
              style={{ display:"flex", alignItems:"center", justifyContent:"space-between", padding:"12px 16px", border:`1px solid ${priority===p.id?p.color+"66":C.border}`, borderRadius:10, background:priority===p.id?`${p.color}0F`:C.surface, cursor:"pointer", fontFamily:"var(--m-font)", transition:"all 0.15s" }}>
              <input type="radio" name="repair-priority" value={p.id} checked={priority === p.id} onChange={() => update("priority", p.id)} style={{ accentColor:p.color, marginRight:10 }}/>
              <div style={{ display:"flex", alignItems:"center", gap:12, flex:1 }}>
                <div style={{ width:8, height:8, borderRadius:"50%", background:p.color }}/>
                <div style={{ textAlign:"left" }}>
                  <div style={{ fontSize:13, fontWeight:priority===p.id?600:400, color:priority===p.id?p.color:C.text }}>{p.label}</div>
                  <div style={{ fontSize:12, color:C.textSub }}>{p.sub}</div>
                </div>
              </div>
              <div style={{ width:18, height:18, borderRadius:"50%", border:`2px solid ${priority===p.id?p.color:C.border}`, background:priority===p.id?p.color:"transparent", display:"flex", alignItems:"center", justifyContent:"center", fontSize:12, color:"#fff", flexShrink:0 }}>
                {priority===p.id && "✓"}
              </div>
            </label>
          ))}
        </div>

        {/* Availability */}
        <SectionLabel>{priority === "urgent" ? "Availability" : "Your availability next week *"}</SectionLabel>

        {priority === "urgent" && (
          <div style={{ background:`${C.red}0F`, border:`1px solid ${C.red}33`, borderRadius:8, padding:"12px 14px", marginBottom:12, fontSize:13, color:C.amber }}>
            ⚠ For urgent/safety issues we may need emergency access including weekends. Management will be alerted as soon as you submit.
          </div>
        )}

        <div style={{ marginBottom:12 }}>
          <div style={{ fontSize:12, color:C.textSub, marginBottom:8, fontWeight:500 }}>Which days work for you?</div>
          <div style={{ display:"grid", gridTemplateColumns:"repeat(2,1fr)", gap:6 }}>
            {DAYS.map(day => (
              <Checkbox key={day} checked={availDays.includes(day)} onChange={() => toggleDay(day)} label={day}
                sub={day === "Saturday" || day === "Sunday" ? "Weekend — emergencies only" : null}/>
            ))}
          </div>
          {errors.avail && <p data-field-error role="alert" style={{ fontSize:12, color:C.red, marginTop:6, marginBottom:0 }}>{errors.avail}</p>}
        </div>

        <div style={{ marginBottom:16 }}>
          <div style={{ fontSize:12, color:C.textSub, marginBottom:8, fontWeight:500 }}>What times work?</div>
          <div style={{ display:"flex", flexDirection:"column", gap:6 }}>
            {TIME_SLOTS.map(time => (
              <Checkbox key={time} checked={availTimes.includes(time)} onChange={() => toggleTime(time)} label={time}/>
            ))}
          </div>
        </div>

        {/* Entry & access */}
        <SectionLabel>Entry & access</SectionLabel>
        <div style={{ display:"flex", flexDirection:"column", gap:8, marginBottom:16 }}>
          <Checkbox
            checked={entryAllowed}
            onChange={() => update("entryAllowed", v => !v)}
            label="Vendor may enter when I am not home"
            sub="We will use the unit entry instructions on file"
          />
          <Checkbox
            checked={hasPets}
            onChange={() => update("hasPets", v => !v)}
            label="I have pets"
            sub="Please provide details so the vendor is prepared"
          />
        </div>

        {hasPets && (
          <div style={{ marginBottom:16 }}>
            <input aria-label="About your pets" value={petDetails} onChange={e => update("petDetails", e.target.value)}
              placeholder="e.g. Large dog, friendly but will bark. Please keep door closed."
              style={{ width:"100%", padding:"11px 14px", fontSize:13, border:`1px solid ${C.border}`, borderRadius:8, background:C.raised, color:C.text, outline:"none", boxSizing:"border-box", fontFamily:"var(--m-font)" }}/>
          </div>
        )}

        <div style={{ marginBottom:24 }}>
          <div style={{ fontSize:12, color:C.textSub, marginBottom:6, fontWeight:500 }}>Any other access notes?</div>
          <textarea aria-label="Any other access notes" value={accessNotes} onChange={e => update("accessNotes", e.target.value)}
            placeholder="e.g. Ring the doorbell first, park in the lot behind the building…" rows={2}
            style={{ width:"100%", padding:"11px 14px", fontSize:13, border:`1px solid ${C.border}`, borderRadius:8, background:C.raised, color:C.text, outline:"none", boxSizing:"border-box", resize:"none", fontFamily:"var(--m-font)", lineHeight:1.5 }}/>
        </div>

        {/* Photos */}
        <SectionLabel>Photos (up to 6)</SectionLabel>
        <p style={{ fontSize:13, color:C.text, margin:"0 0 6px", lineHeight:1.5 }}>{PHOTO_HELP} Management uses photos to decide what caused the problem. In an emergency, report it first and add photos once it’s safe.</p>
        <p style={{ fontSize:12, color:C.textSub, marginBottom:8 }}>Your written draft is saved in this tab. Reattach photos if you leave before submitting.</p>
        {photos.length > 0 && (
          <div style={{ display:"grid", gridTemplateColumns:"repeat(3,1fr)", gap:8, marginBottom:10 }}>
            {photos.map((p,i) => (
              <div key={i} style={{ position:"relative" }}>
                <img src={p.previewUrl} alt={`photo-${i}`} style={{ aspectRatio:"1", borderRadius:8, objectFit:"cover", width:"100%", border:`1px solid ${C.border}` }}/>
                <button onClick={() => setPhotos(ph=>ph.filter((_,j)=>j!==i))} style={{ position:"absolute", top:4, right:4, width:20, height:20, borderRadius:"50%", background:"rgba(0,0,0,0.7)", border:"none", color:"#fff", fontSize:12, cursor:"pointer", display:"flex", alignItems:"center", justifyContent:"center" }}>✕</button>
              </div>
            ))}
          </div>
        )}
        {photos.length < 6 && (
          <div onClick={() => fileRef.current.click()}
            onDragOver={e=>{e.preventDefault();setDragging(true);}}
            onDragLeave={()=>setDragging(false)}
            onDrop={e=>{e.preventDefault();setDragging(false);handleFiles(e.dataTransfer.files);}}
            style={{ border:`2px dashed ${dragging?C.goldDim:C.border}`, borderRadius:10, padding:"20px 16px", textAlign:"center", background:dragging?`${C.gold}08`:C.raised, cursor:"pointer", transition:"all 0.15s" }}>
            <div style={{ fontSize:24, marginBottom:6 }}>📷</div>
            <div style={{ fontSize:13, fontWeight:500, color:C.textSub, marginBottom:3 }}>Tap to add photos</div>
            <div style={{ fontSize:12, color:C.textMuted }}>or drag and drop · JPG, PNG up to 10MB</div>
            <input ref={fileRef} type="file" accept="image/*" multiple style={{ display:"none" }} onChange={e=>handleFiles(e.target.files)}/>
          </div>
        )}

        {photos.length === 0 && (
          <div style={{ marginTop:10 }}>
            <Checkbox checked={noPhoto} onChange={() => setNoPhoto((v) => !v)} label="I can’t take a photo of this" sub="For example, no heat or a strange noise"/>
            {noPhoto && (
              <input value={noPhotoReason} onChange={(e) => setNoPhotoReason(e.target.value)} maxLength={200} aria-label="Why there is no photo" placeholder="Why not?"
                style={{ width:"100%", marginTop:8, padding:"11px 14px", fontSize:14, border:`1px solid ${C.border}`, borderRadius:8, background:C.raised, color:C.text, outline:"none", boxSizing:"border-box", fontFamily:"var(--m-font)" }}/>
            )}
          </div>
        )}
        {errors.photos && <div data-field-error role="alert" style={{ fontSize:13, color:C.red, marginTop:8 }}>{errors.photos}</div>}

        {/* Submit */}
        {submitError && (
          <div role="alert" style={{ background:`${C.red}12`, border:`1px solid ${C.red}55`, borderRadius:8, padding:"12px 14px", marginTop:20, fontSize:13, color:C.text, lineHeight:1.5 }}>{submitError}</div>
        )}
        {safetyNow && !submitted && (
          <div role="alert" data-safety-now style={{ background:`${C.red}12`, border:`1px solid ${C.red}55`, borderRadius:8, padding:"12px 14px", marginTop:20, fontSize:13, color:C.text, lineHeight:1.5 }}>
            <strong style={{ color:C.red }}>Safety first — don't wait for this form.</strong> {safetyNow}
          </div>
        )}
        {lockoutNotice && (
          <div role="note" data-lockout-notice style={{ background:`${C.amber}12`, border:`1px solid ${C.amber}55`, borderRadius:8, padding:"12px 14px", marginTop:20, fontSize:13, color:C.text, lineHeight:1.5 }}>
            {LOCKOUT_NOTE}
            <button onClick={() => handleSubmit(true)} disabled={loading} style={{ display:"block", marginTop:10, padding:"8px 12px", border:`1px solid ${C.border}`, borderRadius:7, background:"transparent", color:C.text, fontSize:12, cursor:"pointer", fontFamily:"var(--m-font)" }}>The lock itself is broken — submit the request</button>
          </div>
        )}
        <button onClick={() => handleSubmit(false)} disabled={loading} style={{ width:"100%", padding:"13px", border:`1px solid ${C.goldDim}`, borderRadius:8, fontSize:14, fontWeight:500, background:C.gold, color:"#FFFFFF", cursor:loading?"not-allowed":"pointer", display:"flex", alignItems:"center", justifyContent:"center", gap:8, marginTop:24, fontFamily:"var(--m-font)", opacity:loading?0.7:1 }}>
          {loading ? <><Spinner/> Submitting…</> : "Submit request →"}
        </button>
      </div>
    </TenantLayout>
  );
}
