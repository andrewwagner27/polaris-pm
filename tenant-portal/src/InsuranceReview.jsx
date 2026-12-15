import { useState } from "react";
import { supabase } from "./supabase";
import { insuranceReportLabel, useInsuranceReport } from "./RentersInsuranceForm";
import { getSignedStorageUrl } from "./storageUtils";

export default function InsuranceReview({ tenantId, onVerified }) {
  const { report, loading, unavailable, setReport } = useInsuranceReport(tenantId);
  const [expiresOn, setExpiresOn] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function openProof() {
    setError("");
    const url = await getSignedStorageUrl("renters-insurance", report.proof_path, 60, { download: "renters-insurance-proof" });
    if (url) window.location.assign(url);
    else setError("Could not download the proof. Try again.");
  }

  async function verify(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const { data, error: failure } = await supabase.from("renters_insurance_reports")
        .update({ verified_expires_on: expiresOn }).eq("id", report.id).select().single();
      if (failure) throw failure;
      setReport(data);
      void onVerified();
      setExpiresOn("");
    } catch {
      setError("Could not verify this report. Refresh and try again.");
    } finally {
      setBusy(false);
    }
  }

  if (loading) return <p className="mw-prose">Checking resident submissions…</p>;
  if (unavailable) return <p className="mw-prose">Resident submissions are unavailable.</p>;
  if (!report) return null;
  return (
    <div className="mw-prose" style={{ display: "grid", gap: 10 }}>
      <strong>{insuranceReportLabel(report)}</strong>
      {report.prior_provider && <p>Possible existing coverage through {report.prior_provider === "hemlane" ? "Hemlane" : "another provider"}.</p>}
      {report.verified_expires_on && <p>Policy expiration {report.verified_expires_on}</p>}
      {report.proof_path && <>
        <button type="button" onClick={openProof}>Download proof</button>
        <form onSubmit={verify} style={{ display: "grid", gap: 8 }}>
          <p>Check that the proof covers this rental address before verifying.</p>
          <label>Policy expiration <input type="date" required value={expiresOn} onChange={(e) => setExpiresOn(e.target.value)}/></label>
          <button type="submit" disabled={busy || !expiresOn}>{busy ? "Saving…" : "Verify proof"}</button>
        </form>
      </>}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
