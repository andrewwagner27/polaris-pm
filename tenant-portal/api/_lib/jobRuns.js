// api/_lib/jobRuns.js
// A record of every scheduled run (F-21), so a job that failed or never ran is seen. The morning e-mail lists problems
// with the other jobs, and the owner's Home page shows them all, which also covers a morning job that didn't run.
// Recording never stops the job itself.

const LABELS = { "daily-recap": "The morning job (rent charges, late fees, daily e-mail)", "late-rent-reminder": "The rent reminder on the 5th", "autopay-collect": "The rent job on the 1st" };

// Runs handler(req, res) and stores how it ended. Failed: an error, a 4xx/5xx answer, or a body with ok:false or errors.
export async function recordRun(db, job, handler, req, res) {
  let id = null, status = 200, body = null;
  try {
    const { data, error } = await db.from("job_runs").insert({ job }).select("id").single();
    if (error) throw new Error(error.message);
    id = data.id;
  } catch (e) { console.error(`[job-runs] ${job} start not recorded:`, e?.message || e); }
  const watched = Object.create(res, {
    status: { value: (c) => { status = c; res.status(c); return watched; } },
    json: { value: (b) => { body = b; return watched; } },   // answered after the record is written
  });
  let failure = null;
  try { await handler(req, watched); } catch (e) { failure = e; status = 500; body = { error: "Job failed" }; console.error(`[${job}] failed:`, e?.message || e); }
  const ok = !failure && status < 400 && body?.ok !== false && !body?.error && !body?.errors;
  if (id !== null) {
    try {
      const { error } = await db.from("job_runs").update({ finished_at: new Date().toISOString(), ok, detail: { status, ...summary(body), ...(failure ? { error: String(failure.message || failure).slice(0, 300) } : {}) } }).eq("id", id);
      if (error) throw new Error(error.message);
    } catch (e) { console.error(`[job-runs] ${job} result not recorded:`, e?.message || e); }
  }
  return res.status(status).json(body);
}
// Counts and short texts only; never names or amounts.
const summary = (b) => Object.fromEntries(Object.entries(b || {}).filter(([, v]) => ["number", "boolean"].includes(typeof v)).concat(b?.error ? [["error", String(b.error).slice(0, 300)]] : []));

// Lines for the morning e-mail. The job asking is left out: it is running.
export async function jobProblems(db, self = null) {
  try {
    const { data, error } = await db.rpc("scheduled_job_health");
    if (error) throw new Error(error.message);
    return (data || []).filter((j) => j.job !== self && j.state !== "ok").map((j) =>
      `${LABELS[j.job] || j.job} ${j.state === "missed" ? "did not run" : "ran into a problem"} on ${new Date(j.due_at).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "America/New_York" })}.`);
  } catch (e) {
    console.error("[job-runs] health check failed:", e?.message || e);
    return [];
  }
}
