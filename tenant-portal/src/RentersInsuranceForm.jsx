/* eslint-disable react-refresh/only-export-components -- shared insurance form, state and labels */
import { useEffect, useState } from "react";
import { supabase } from "./supabase";

const FILE_TYPES = ["application/pdf", "image/jpeg", "image/png"];
const MAX_BYTES = 10 * 1024 * 1024;
const ANSWERS = [["yes", "Yes"], ["no", "No"], ["unsure", "I’m not sure"]];
const FIELD = { display: "grid", gap: 9, marginBottom: 16 };

export function insuranceReportLabel(report) {
  if (report.verified_expires_on) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const days = Math.round((new Date(report.verified_expires_on + "T00:00:00") - today) / 86400000);
    if (days < 0) return "Expired";
    return days <= 30 ? "Expiring soon" : "Verified";
  }
  if (report.proof_path) return "Pending review";
  if (report.answer === "no") return "No coverage reported";
  return report.answer === "unsure" ? "Needs follow-up" : "Proof needed";
}

export function useInsuranceReport(tenantId) {
  const [result, setResult] = useState({});
  useEffect(() => {
    if (!tenantId) return;
    let active = true;
    supabase.from("renters_insurance_reports").select("*").eq("tenant_id", tenantId)
      .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(1).maybeSingle()
      .then(({ data, error }) => {
        if (active) setResult({ tenantId, report: data, unavailable: Boolean(error) });
      });
    return () => { active = false; };
  }, [tenantId]);
  return {
    ...(result.tenantId === tenantId ? result : {}),
    loading: Boolean(tenantId && result.tenantId !== tenantId),
    setReport: (report) => setResult({ tenantId, report }),
  };
}

export default function RentersInsuranceForm({ tenantId, onContinue, advancing = false }) {
  const { report, loading, unavailable, setReport } = useInsuranceReport(tenantId);
  const [editing, setEditing] = useState(false);
  const [answer, setAnswer] = useState("");
  const [provider, setProvider] = useState("");
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event) {
    event.preventDefault();
    if (!answer || !tenantId || busy) return;
    if (file && (!FILE_TYPES.includes(file.type) || file.size === 0 || file.size > MAX_BYTES)) {
      setError("Choose a PDF, JPG, or PNG up to 10 MB.");
      return;
    }
    setBusy(true);
    setError("");
    const id = crypto.randomUUID();
    const path = answer === "yes" && file ? tenantId + "/" + id : null;
    const storage = supabase.storage.from("renters-insurance");
    try {
      if (path) {
        const { error: uploadError } = await storage.upload(path, file);
        if (uploadError) throw uploadError;
      }
      const { data, error: saveError } = await supabase.from("renters_insurance_reports").insert({
        id, tenant_id: tenantId, answer, proof_path: path,
        prior_provider: answer === "unsure" ? provider || null : null,
      }).select().single();
      if (saveError) throw saveError;
      setReport(data);
      setEditing(false);
      setFile(null);
      if (onContinue) await onContinue();
    } catch {
      if (path) await storage.remove([path]).catch(() => {});
      setError("We couldn't save your insurance information. Try again, or finish setup and return to Documents.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Renters insurance">
      {unavailable && <p role="status">Insurance is temporarily unavailable. You can return to this under Documents.</p>}
      {loading && <p role="status">Checking your insurance information…</p>}
      {report && !editing && <div style={FIELD}>
        <p role="status">{insuranceReportLabel(report)}</p>
        <button type="button" onClick={() => { setAnswer(report.answer); setProvider(report.prior_provider || ""); setEditing(true); }}>Update insurance information</button>
      </div>}
      {tenantId && !loading && !unavailable && (!report || editing) && (
        <form onSubmit={submit}>
          <fieldset disabled={busy || advancing} style={{ ...FIELD, border: 0, padding: 0, minWidth: 0 }}>
            <legend style={{ marginBottom: 10, fontWeight: 600 }}>Do you currently have renters insurance for this address?</legend>
            {ANSWERS.map(([value, label]) => (
              <label key={value}><input type="radio" name="insurance-answer" value={value} checked={answer === value}
                onChange={() => { setAnswer(value); setFile(null); setError(""); }}/> {label}</label>
            ))}
            {answer === "yes" && <label style={FIELD}>
              Already have a policy? Upload your declarations page now or return later. PDF, JPG, or PNG up to 10 MB.
              <input type="file" accept={FILE_TYPES.join(",")} onChange={(e) => setFile(e.target.files[0] || null)}/>
            </label>}
            {answer === "no" && <p>Check your lease for any coverage requirements or ask your property manager.</p>}
            {answer === "unsure" && <label style={FIELD}>
              Where might you have set up coverage?
              <select value={provider} onChange={(e) => setProvider(e.target.value)}>
                <option value="">I’m not sure</option>
                <option value="hemlane">Hemlane</option>
                <option value="other">Another provider</option>
              </select>
            </label>}
            <button type="submit" disabled={!answer}>{busy ? "Saving…" : file ? "Upload proof" : "Save answer"}</button>
          </fieldset>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {onContinue && <button type="button" disabled={busy || advancing} onClick={onContinue}
        style={{ marginTop: 8 }}>{report ? "Continue" : "Do this later"}</button>}
    </section>
  );
}
