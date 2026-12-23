import { useEffect, useState } from "react";
import { peekPageState, writePageState, pageEpoch } from "./pageState.js";

// Load a report's own figures. `key` names exactly what was asked for, so an answer for earlier filters is never shown;
// figures already loaded this session show at once while a fresh copy loads.
export function useReportData(key, load) {
  const store = `l.report.${key}`;
  const [state, setState] = useState({ key: null, data: null, error: "" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!key) return undefined;
    let live = true;
    const born = pageEpoch();
    load().then((data) => { writePageState(store, data, born); if (live) setState({ key, data, error: "" }); },
      (e) => { if (live) setState({ key, data: null, error: e?.message || "Something went wrong." }); });
    return () => { live = false; };
  }, [key, attempt]);   // eslint-disable-line react-hooks/exhaustive-deps
  const mine = state.key === key;
  return { data: mine ? state.data : peekPageState(store) || null, error: mine ? state.error : "", retry: () => setAttempt((n) => n + 1) };
}
// A Supabase answer, or the error it carries: a report never shows a failed read as zero.
export async function must(request) {
  const { data, error } = await request;
  if (error) throw new Error(error.message);
  return data || [];
}
