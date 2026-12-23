import { useEffect, useState } from "react";
import { supabase } from "./supabase";
import { C } from "./lib/landlordTheme";

const JOB = { "daily-recap": "The morning job (new rent charges, late fees and the daily e-mail)", "late-rent-reminder": "The rent reminder e-mail on the 5th", "autopay-collect": "The rent job on the 1st" };
const day = (d) => new Date(d).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "America/New_York" });

// Shown on the owner's Home page only when a scheduled job failed or didn't run (F-21). The morning e-mail can't report
// its own absence, so this can.
export default function JobHealth({ className }) {
  const [jobs, setJobs] = useState([]);
  useEffect(() => {
    let live = true;
    supabase.rpc("scheduled_job_health").then(({ data, error }) => { if (live && !error) setJobs((data || []).filter((j) => j.state !== "ok")); });
    return () => { live = false; };
  }, []);
  if (!jobs.length) return null;
  return (
    <section className={className} role="alert" aria-label="Scheduled jobs" style={{ background: C.surface, border: `1px solid ${C.red}55`, borderRadius: 12, padding: "16px 18px" }}>
      <h2 style={{ fontSize: 15, fontWeight: 600, color: C.red, margin: "0 0 6px" }}>{jobs.length === 1 ? "A scheduled job needs a look" : `${jobs.length} scheduled jobs need a look`}</h2>
      {jobs.map((j) => (
        <p key={j.job} style={{ fontSize: 13, color: C.textSub, lineHeight: 1.6, margin: 0 }}>
          {JOB[j.job] || j.job} {j.state === "missed" ? "did not run" : "ran into a problem"} on {day(j.due_at)}.{j.last_ok_at ? ` It last worked on ${day(j.last_ok_at)}.` : ""}
        </p>
      ))}
    </section>
  );
}
