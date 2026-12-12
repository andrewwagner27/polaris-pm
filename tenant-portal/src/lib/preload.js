// Loads the main screens' data in the background shortly after sign-in, so even the first visit to each has something to
// show. Screens register how to fill their own cache; a screen that is already loaded is left alone. One at a time, after
// the current screen has had the network to itself. A failure is ignored: the screen loads normally when it is opened.
const jobs = { landlord: [], tenant: [] };

export function registerPreload(portal, job) { jobs[portal].push(job); }

export function runPreloads(portal, context, { delay = 1200, wait = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  let active = true;
  const done = (async () => {
    await wait(delay);
    for (const job of jobs[portal]) {
      if (!active) return;
      try { await job(context); } catch { /* opened normally later */ }
    }
  })();
  return { stop: () => { active = false; }, done };
}
