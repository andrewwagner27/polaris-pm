// Loads the main screens' data in the background shortly after sign-in, so even the first visit to each has something to
// show. Screens register how to fill their own cache; a screen that is already loaded is left alone. Landlord screens load
// a few at a time (`lanes`) behind the current screen; the tenant ones are small and load together as soon as the tenant is known.
// A failure is ignored: the screen loads normally when it is opened.
const jobs = { landlord: [], tenant: [] };

// first: run it before the other screens of that portal.
export function registerPreload(portal, job, { first = false } = {}) { if (first) jobs[portal].unshift(job); else jobs[portal].push(job); }

export function runPreloads(portal, context, { delay = 1200, together = false, lanes = 1, wait = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  let active = true;
  const done = (async () => {
    await wait(delay);
    if (together) { if (active) await Promise.allSettled(jobs[portal].map(async (job) => job(context))); return; }
    const waiting = [...jobs[portal]];
    await Promise.all(Array.from({ length: lanes }, async () => {
      while (active && waiting.length) {
        const job = waiting.shift();
        try { await job(context); } catch { /* opened normally later */ }
      }
    }));
  })();
  return { stop: () => { active = false; }, done };
}
