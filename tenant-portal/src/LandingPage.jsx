import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import SignInForm from "./SignInForm";
import aboutRowhouses from "./assets/about-rowhouses.webp";

// Public marketing pages (home, About, FAQ, Contact): light theme, scoped to .lp so the signed-in portals are untouched.
// Every product visual on the home page is a drawn example with sample data, never a real tenant or building.
// About and FAQ describe online payments only where enabled. The homepage makes no availability claim
// (tests/landing-claims.test.mjs).
const INK = "#111111", SLATE = "#52525B", HAIRLINE = "#E4E4E7", ALABASTER = "#F4F4F5", WHITE = "#FFFFFF";

function Wordmark() {
  return (
    <span className="lp-wordmark">
      <svg width="26" height="26" viewBox="0 0 40 40" fill="none" aria-hidden="true">
        <path d="M6 33V10L20 27L34 10V33" stroke={INK} strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round"/>
      </svg>
      <span>MODUS</span>
    </span>
  );
}

// ── Home ──────────────────────────────────────────────────────────────────────────────────────────────────
// Sample questions and rules are made up; never copy a real building's (aiPrompt.js holds those).
// The sample chats show what the assistant does today: it answers from approved answers, says when it doesn't know and
// flags the question, and can use a reply once management approves it (api/_lib/aiPrompt.js, src/agent/TeachAgentModal.jsx).
const SPEAKERS = { resident: "Resident", modus: "Modus", you: "You" };
function Chat({ lines }) {
  return (
    <ol className="mx-chat">
      {lines.map(([who, text]) => <li key={text} className={"mx-say mx-say-" + who}><small>{SPEAKERS[who]}</small><p>{text}</p></li>)}
    </ol>
  );
}

function HeroChat() {
  return (
    <figure className="mx-frame" aria-label="Sample resident conversation">
      <figcaption className="mx-frame-head"><strong>Resident messages</strong><span>Sample conversation</span></figcaption>
      <Chat lines={[["resident", "Can my sister use the grill on Saturday?"], ["modus", "Yes, guests can use the grill until 9 PM as long as you’re with them."]]}/>
      <p className="mx-frame-foot"><span className="mx-status">Answered from your rules</span></p>
      <div className="mx-chat-next">
        <Chat lines={[["resident", "Can I paint my bedroom?"], ["modus", "I don’t have confirmed information on that. I’ve flagged it for management to follow up."]]}/>
        <p className="mx-frame-foot"><span className="mx-status mx-status-act">Waiting for you</span></p>
      </div>
    </figure>
  );
}

const WALKTHROUGH = [
  { key: "answers", tab: "It answers", title: "Residents get your rules, not a guess.", body: "Guests, trash day, laundry. Modus replies using the answers you’ve approved for that building.",
    head: "Resident chat", lines: [["resident", "What day is trash pickup?"], ["modus", "Pickup is Wednesday morning. Please put bins out Tuesday night."]], status: "Answered from your rules" },
  { key: "asks", tab: "It asks you", title: "It says when it doesn’t know.", body: "The resident hears that you’ll follow up, and the question lands with you.",
    head: "Question for you", lines: [["resident", "Can I paint my bedroom?"], ["modus", "I don’t have confirmed information on that. I’ve flagged it for management to follow up."]], status: "Waiting for you", act: true },
  { key: "learns", tab: "It learns", title: "You answer it once.", body: "Approve your reply, and Modus can use it the next time a resident asks.",
    head: "Approved answer", lines: [["you", "Yes, neutral colors only. Please paint it back before you move out."], ["resident", "Am I allowed to paint?"], ["modus", "Yes, in neutral colors. You’d need to paint it back before you move out."]], status: "Learned from you" },
];

function AssistantWalkthrough() {
  const [step, setStep] = useState(0);
  const tabs = useRef([]);
  const onKeyDown = (e) => {
    const last = WALKTHROUGH.length - 1;
    const next = { ArrowRight: step === last ? 0 : step + 1, ArrowLeft: step === 0 ? last : step - 1, Home: 0, End: last }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    setStep(next);
    tabs.current[next]?.focus();
  };
  return (
    <section className="mx-section mx-alabaster" id="how-it-works" tabIndex={-1} aria-labelledby="how-it-works-title">
      <div className="lp-wrap">
        <h2 id="how-it-works-title">An assistant that knows your building.</h2>
        <div className="mx-tabs" role="tablist" aria-labelledby="how-it-works-title" onKeyDown={onKeyDown}>
          {WALKTHROUGH.map((item, index) => (
            <button key={item.key} type="button" role="tab" id={"tour-tab-" + item.key} aria-controls={"tour-panel-" + item.key} aria-selected={index === step}
              tabIndex={index === step ? 0 : -1} ref={(el) => { tabs.current[index] = el; }} onClick={() => setStep(index)}>{item.tab}</button>
          ))}
        </div>
        <div className="mx-panels">
          {WALKTHROUGH.map((item, index) => (
            <div className="mx-panel" key={item.key} role="tabpanel" id={"tour-panel-" + item.key} aria-labelledby={"tour-tab-" + item.key} data-active={index === step}>
              <div className="mx-panel-copy"><h3>{item.title}</h3><p>{item.body}</p></div>
              <figure className="mx-frame" aria-label={"Sample " + item.head.toLowerCase()}>
                <figcaption className="mx-frame-head"><strong>{item.head}</strong><span>Sample data</span></figcaption>
                <Chat lines={item.lines}/>
                <p className="mx-frame-foot"><span className={item.act ? "mx-status mx-status-act" : "mx-status"}>{item.status}</span></p>
              </figure>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function FlagshipHome() {
  return (
    <>
      <section className="mx-hero" aria-labelledby="mx-hero-title">
        <div className="lp-wrap mx-hero-inner">
          <div className="mx-hero-copy">
            <p className="mx-eyebrow">Property management</p>
            <h1 id="mx-hero-title"><span>Your residents ask. Modus answers first.</span></h1>
            <div className="mx-hero-lift">
              <p className="mx-sub">When it isn’t sure, it asks you and learns your answer.</p>
              <div className="lp-cta">
                <a className="lp-btn lp-btn-primary" href="#request-access">Request Access</a>
                <a className="lp-btn lp-btn-secondary" href="#how-it-works">See how it works</a>
              </div>
            </div>
          </div>
          <div className="mx-hero-preview"><HeroChat/></div>
        </div>
      </section>
      <section className="mx-proof" id="platform" aria-labelledby="mx-platform-title">
        <div className="lp-wrap">
          <h2 id="mx-platform-title" className="mx-sr-only">What you can count on</h2>
          <div className="mx-proof-row">
            <div><h3>You set the rules</h3><p>It uses the answers you’ve approved, and you can change them anytime.</p></div>
            <div><h3>Emergencies come first</h3><p>Residents get safety steps right away, and you get an alert.</p></div>
            <div><h3>Nothing is hidden</h3><p>Read every conversation, or step in and reply yourself.</p></div>
          </div>
        </div>
      </section>
      <AssistantWalkthrough/>
      <section className="mx-section" aria-labelledby="mx-rest-title">
        <div className="lp-wrap mx-rest">
          <h2 id="mx-rest-title">The rest of the job is here too.</h2>
          <p className="mx-sub">Rent status, late fees, repairs, leases, and expenses share one account with your messages.</p>
        </div>
      </section>
      <section className="mx-section mx-obsidian" id="request-access" aria-labelledby="mx-pilot-title">
        <div className="lp-wrap mx-pilot-grid">
          <div><p className="mx-eyebrow">Founding Operator Pilot</p><h2 id="mx-pilot-title">Start with one property.</h2><p className="mx-sub">We’ll help with setup and review pricing and any fees before you decide.</p></div>
          <ContactModus pilot/>
        </div>
      </section>
    </>
  );
}

// ── About, FAQ, Contact ───────────────────────────────────────────────────────────────────────────────────
const PUBLIC_PAGES = [
  { key: "about", label: "About Us" },
  { key: "faq", label: "FAQ" },
  { key: "contact", label: "Contact Us" },
];

function PublicLinks({ page }) {
  return PUBLIC_PAGES.map(({ key, label }) => (
    <a key={key} href={"/" + key} aria-current={page === key ? "page" : undefined}>{label}</a>
  ));
}

function AboutModus() {
  return (
    <div className="lp-about">
      <section className="lp-about-hero" aria-labelledby="about-title">
        <div className="lp-wrap lp-about-hero-grid">
          <div className="lp-about-headline">
            <p className="lp-about-label">About Us</p>
            <h1 id="about-title">We’ve been on both sides of the lease.</h1>
            <p>Modus started with a frustration our founder knew as both a renter and a property investor. It was hard to find out what was happening and who needed to act.</p>
          </div>
          <figure className="lp-about-photo">
            <img src={aboutRowhouses} width={1400} height={928} fetchPriority="high" alt="Brick rowhouses with front steps and flower pots along a tree-lined sidewalk"/>
            <figcaption>Photo by <a href="https://unsplash.com/photos/a-row-of-brick-buildings-with-flowers-on-the-steps-Ii4Yedkl3z4">Krishna Dubagunta</a></figcaption>
          </figure>
        </div>
      </section>

      <section className="lp-about-story" aria-label="Why we built Modus">
        <div className="lp-wrap">
          <div className="lp-about-perspectives">
            <div>
              <h2>As a renter</h2>
              <p>Our founder would report a problem and then hear nothing back. There was no update, no timeline, and no one to follow up with.</p>
            </div>
            <div>
              <h2>As an investor</h2>
              <p>He ran into the same problem from the other side. He couldn’t easily tell what was happening at his properties, what it was costing, or which decisions were waiting on him.</p>
            </div>
          </div>
          <p className="lp-about-bridge">The tools were built around paperwork. He built Modus so residents could see where a request stands and managers could see what it would cost and what needed their call.</p>
        </div>
      </section>

      <section className="lp-about-example" aria-labelledby="about-example-title">
        <div className="lp-wrap lp-about-example-inner">
          <h2 id="about-example-title">What happens when a resident has a question?</h2>
          <p>Modus replies using the answers management has approved. If it doesn’t have one, it tells the resident and flags the question. Once management approves a reply, Modus can use it the next time someone asks.</p>
          <a className="lp-btn lp-btn-primary" href="/#how-it-works">See how the assistant works</a>
        </div>
      </section>
    </div>
  );
}

function ModusFaq() {
  return (
      <section className="lp-light lp-faq" aria-labelledby="faq-title">
        <div className="lp-wrap lp-about-copy">
          <h1 id="faq-title">Frequently Asked Questions</h1>
          <details>
            <summary>What is Modus?</summary>
            <p>Modus is property management software for residents, owners, and managers. Residents can report issues, message management, and pay rent where online payments are enabled. Owners and managers get the full picture behind each request so they can make decisions quickly.</p>
          </details>
          <details>
            <summary>Who is Modus for?</summary>
            <p>Independent landlords, small-portfolio investors, and property managers who want something simpler than enterprise software, and better than texts, spreadsheets, and email threads.</p>
          </details>
          <details>
            <summary>How do residents submit a maintenance request?</summary>
            <p>Through their resident portal. They describe the issue, attach photos if helpful, and can follow the recorded status from submission through scheduling and resolution.</p>
          </details>
          <details>
            <summary>What happens when a resident sends a message?</summary>
            <p>The Modus AI assistant can answer common questions and suggest basic troubleshooting, such as checking a thermostat setting. Residents can ask for a person or submit a maintenance request for management to review.</p>
          </details>
          <details>
            <summary>How does Modus handle repairs and vendor costs?</summary>
            <p>When a repair needs a quote, the owner or manager can review and approve the vendor’s estimate before work begins. Vendors can accept work orders electronically, which keeps a record of the job.</p>
          </details>
          <details>
            <summary>How do residents pay rent?</summary>
            <p>Where online payments are enabled, residents can pay rent through the portal by ACH bank transfer, processed by Stripe. Owners can see payment status in Modus. If online payments are unavailable, follow the payment instructions in your lease.</p>
          </details>
          <details>
            <summary>Is there a mobile app?</summary>
            <p>Modus works on phones through the browser. Residents can add it to their home screen on supported devices and open it like an app without downloading it from an app store.</p>
          </details>
          <details>
            <summary>How do new residents get set up?</summary>
            <p>The owner or manager sends an invitation. The resident opens it to create an account and complete setup for their unit. Already set up? <a href="/login">Log in</a>.</p>
          </details>
          <details>
            <summary>Is my information secure?</summary>
            <p>Stripe processes bank transfers, and Modus does not store full bank account numbers. Access controls restrict residents to their own rental records and managers to the properties they’re authorized to manage.</p>
          </details>
          <details>
            <summary>How much does Modus cost?</summary>
            <p><a href="/contact">Contact us for pricing</a> and tell us what you manage.</p>
          </details>
          <details>
            <summary>How do I get started?</summary>
            <p><a href="/contact">Request a demo through Contact Us</a> or <a href="/#how-it-works">see how the assistant works</a>. If you’re a resident, ask your property manager for an invitation.</p>
          </details>
        </div>
      </section>
  );
}

function ContactModus({ pilot = false }) {
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState(null);
  const inFlight = useRef(false);

  async function submit(event) {
    event.preventDefault();
    if (inFlight.current) return;
    const form = event.currentTarget;
    const fields = Object.fromEntries(new FormData(form));
    if (pilot) fields.message = "Founding Operator Pilot request\n\n" + fields.message;
    inFlight.current = true;
    setSending(true);
    setResult(null);
    try {
      const response = await fetch("/api/contact", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(fields),
      });
      const data = await response.json();
      if (!response.ok || !["sent", "preview"].includes(data.status)) {
        setResult({ error: data.error || "We couldn’t confirm delivery. Please try again." });
        return;
      }
      setResult({ message: data.status === "preview" ? "Preview submission complete. No email was sent." : "Thanks for contacting Modus. We received your message." });
      form.reset();
    } catch {
      setResult({ error: "We couldn’t confirm delivery. Please try again." });
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }

  return (
    <section className={pilot ? undefined : "lp-light"} aria-label={pilot ? "Request access form" : undefined}>
      <div className={pilot ? "lp-contact" : "lp-wrap lp-about-copy lp-contact"}>
        {!pilot && <><h1>Contact Us</h1>
        <p>Have a question about Modus? Send us a message. For help with your rental or a maintenance request, contact your property manager in the <a href="/login">resident portal</a>.</p></>}
        <form onSubmit={submit}>
          <label htmlFor="contact-name">Name</label>
          <input id="contact-name" name="name" autoComplete="name" maxLength={100} required/>
          <label htmlFor="contact-email">Email address</label>
          <input id="contact-email" name="email" type="email" autoComplete="email" maxLength={254} required/>
          <label htmlFor="contact-message">{pilot ? "Tell us about your portfolio" : "Message"}</label>
          <textarea id="contact-message" name="message" rows={pilot ? 4 : 6} maxLength={3000} required/>
          <div hidden><label htmlFor="contact-website">Leave this field empty</label><input id="contact-website" name="website" tabIndex={-1} autoComplete="off"/></div>
          <button type="submit" className="lp-btn lp-btn-primary" disabled={sending}>{sending ? "Sending…" : pilot ? "Request Access" : "Send message"}</button>
          <div role="status">{result?.message}</div>
          {result?.error && <p role="alert" className="lp-contact-error">{result.error}</p>}
        </form>
      </div>
    </section>
  );
}

export default function LandingPage({ page = "home", signIn = false }) {
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  const [loginOpen, setLoginOpen] = useState(signIn);
  const menuBtn = useRef(null);
  const menuRef = useRef(null);
  const loginBtn = useRef(null);

  useEffect(() => {
    const title = document.title;
    const publicPage = PUBLIC_PAGES.find(item => item.key === page);
    if (publicPage) document.title = publicPage.label + " | Modus";
    if (page === "home" && ["#how-it-works", "#maintenance-tour", "#platform", "#request-access"].includes(window.location.hash)) {
      // #maintenance-tour is the section's old address.
      document.getElementById(window.location.hash.slice(1).replace("maintenance-tour", "how-it-works"))?.scrollIntoView();
    }
    if (page === "about" && window.location.hash === "#faq") window.location.replace("/faq");
    return () => { document.title = title; };
  }, [page]);

  // Phone browser bar matches the light page while a public page is open, and goes back for the dark portals.
  useEffect(() => {
    const meta = document.querySelector('meta[name="theme-color"]');
    const before = meta?.content;
    if (meta) meta.content = WHITE;
    return () => { if (meta) meta.content = before; };
  }, []);

  // Mobile menu: Escape closes and returns focus to the button; the first link takes focus on open.
  useEffect(() => {
    if (!menuOpen) return undefined;
    menuRef.current?.querySelector("a,button")?.focus();
    const onKey = (e) => { if (e.key === "Escape") { setMenuOpen(false); menuBtn.current?.focus(); } };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [menuOpen]);

  // Sign-in panel: Escape or a click on the dimmed page closes it. Focus moving elsewhere does not, because password
  // managers put their own menus outside the panel.
  useEffect(() => {
    if (!loginOpen) return undefined;
    const onKey = (e) => { if (e.key === "Escape") { setLoginOpen(false); loginBtn.current?.focus(); } };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [loginOpen]);

  const go = (path) => (e) => { e.preventDefault(); setMenuOpen(false); setLoginOpen(false); navigate(path); };
  const openLogin = (e) => { e.preventDefault(); setMenuOpen(false); setLoginOpen(true); };

  return (
    <div className={page === "home" ? "lp mx-enter" : "lp"}>
      <style>{CSS}</style>

      {/* ── Header ── */}
      <header className="lp-header">
        <div className="lp-wrap lp-header-row">
          <a href="/" onClick={go("/")} aria-label="Modus home" className="lp-logo"><Wordmark/></a>
          <nav className="lp-nav-desktop" aria-label="Main navigation">
            {page === "home"
              ? <><a href="#platform">Platform</a><a href="#how-it-works">How It Works</a><a href="#request-access">Pricing</a></>
              : <PublicLinks page={page}/>}
          </nav>
          <div className="lp-login">
            <button ref={loginBtn} type="button" className="lp-login-btn" aria-expanded={loginOpen} aria-controls="lp-signin" onClick={() => { setMenuOpen(false); setLoginOpen((v) => !v); }}>Log in</button>
            <div id="lp-signin" className="lp-signin" hidden={!loginOpen}>{loginOpen && <SignInForm/>}</div>
          </div>
          <button ref={menuBtn} type="button" className="lp-burger" aria-label="Menu" aria-expanded={menuOpen} aria-controls="lp-menu"
            onClick={() => { setLoginOpen(false); setMenuOpen((v) => !v); }}>
            <span/><span/>
          </button>
        </div>
        {menuOpen && (
          <div id="lp-menu" ref={menuRef} className="lp-menu">
            {page === "home" && <><a href="#platform" onClick={() => setMenuOpen(false)}>Platform</a><a href="#how-it-works" onClick={() => setMenuOpen(false)}>How It Works</a><a href="#request-access" onClick={() => setMenuOpen(false)}>Pricing</a></>}
            <PublicLinks page={page}/>
          </div>
        )}
      </header>

      {loginOpen && <div className="lp-scrim" onClick={() => setLoginOpen(false)}/>}

      <main inert={loginOpen}>
        {page === "about" && <AboutModus/>}
        {page === "faq" && <ModusFaq/>}
        {page === "contact" && <ContactModus/>}
        {page === "home" && <FlagshipHome/>}
      </main>

      <footer className="lp-footer" inert={loginOpen}>
        <div className="lp-wrap lp-footer-row">
          <Wordmark/>
          <nav aria-label="Footer"><PublicLinks page={page}/>{page === "home" && <a href="/login" onClick={openLogin}>Log in</a>}</nav>
          <span>© {new Date().getFullYear()} Modus Property Management</span>
        </div>
      </footer>
    </div>
  );
}

const CSS = `
html:has(.lp), html:has(.lp) body, html:has(.lp) #root { background: ${WHITE}; color-scheme: light; }
.lp { font-family: var(--m-font); color: ${INK}; background: ${WHITE}; min-height: calc(100vh / var(--lp-zoom)); min-height: calc(100dvh / var(--lp-zoom)); zoom: var(--lp-zoom); --lp-zoom: 1; }
/* Large monitors: the whole page grows with the screen, so it fills it the way it fills a laptop. */
@media (min-width: 1800px) { .lp { --lp-zoom: 1.2; } }
@media (min-width: 2100px) { .lp { --lp-zoom: 1.4; } }
@media (min-width: 2400px) { .lp { --lp-zoom: 1.6; } }
@media (min-width: 2700px) { .lp { --lp-zoom: 1.8; } }
@media (min-width: 3000px) { .lp { --lp-zoom: 2; } }
@media (min-width: 3600px) { .lp { --lp-zoom: 2.4; } }
.lp a { color: inherit; }
.lp-wrap { width: 100%; max-width: 1440px; margin: 0 auto; padding: 0 clamp(24px, 4vw, 56px); }
.lp h1, .lp h2, .lp h3 { font-family: var(--m-font); font-weight: 600; letter-spacing: -0.03em; margin: 0; }
.lp figure, .lp dl, .lp dd { margin: 0; }
.lp a:focus-visible, .lp button:focus-visible { outline: 2px solid ${INK}; outline-offset: 3px; }

/* Header */
.lp-header { position: sticky; top: 0; z-index: 50; background: rgba(255,255,255,0.9); backdrop-filter: blur(12px); border-bottom: 1px solid ${HAIRLINE}; }
.lp-header-row { display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; gap: 24px; height: 64px; position: relative; }
.lp-logo { text-decoration: none; display: inline-flex; min-height: 44px; align-items: center; justify-self: start; }
.lp-wordmark { display: inline-flex; align-items: center; gap: 10px; }
.lp-wordmark > span { font-family: var(--m-font-brand); font-size: 18px; font-weight: 600; letter-spacing: 0.12em; color: ${INK}; }
.lp-nav-desktop { display: flex; gap: 4px; align-items: center; }
.lp-nav-desktop a { display: inline-flex; align-items: center; min-height: 44px; padding: 0 14px; font-size: 14px; font-weight: 500; color: ${SLATE}; text-decoration: none; white-space: nowrap; }
.lp-nav-desktop a:hover, .lp-nav-desktop a[aria-current="page"] { color: ${INK}; }
.lp-login { position: relative; justify-self: end; }
.lp-login-btn { min-height: 44px; padding: 0 2px 0 14px; border: 0; background: transparent; font-size: 14px; font-weight: 500; color: ${INK}; cursor: pointer; }
.lp-login-btn::after { content: ""; display: inline-block; width: 6px; height: 6px; margin: 0 0 3px 8px; border: solid currentColor; border-width: 0 1.5px 1.5px 0; transform: rotate(45deg); }
.lp-signin { position: absolute; top: calc(100% + 6px); right: 0; width: 360px; max-height: calc(100vh / var(--lp-zoom) - 80px); max-height: calc(100dvh / var(--lp-zoom) - 80px); overflow-y: auto; background: ${WHITE}; border: 1px solid ${HAIRLINE}; border-radius: 16px; box-shadow: 0 24px 60px -12px rgba(0,0,0,0.22); }
.lp-signin-form { display: grid; padding: 24px; }
.lp .lp-signin-form h2 { font-size: 20px; letter-spacing: -0.02em; }
.lp-signin-form p { margin: 4px 0 18px; font-size: 14px; color: ${SLATE}; }
.lp-signin-form label { margin-bottom: 6px; font-size: 13px; font-weight: 500; }
.lp-signin-form input { width: 100%; min-height: 46px; margin-bottom: 14px; padding: 10px 13px; border: 1px solid #85858F; border-radius: 10px; background: ${WHITE}; color: ${INK}; font: inherit; font-size: 16px; }
.lp-signin-form input:focus-visible { outline: 2px solid ${INK}; outline-offset: 1px; }
.lp-signin-pw { position: relative; }
.lp-signin-pw input { padding-right: 48px; }
.lp-signin-pw button { position: absolute; top: 1px; right: 1px; width: 44px; height: 44px; display: grid; place-items: center; padding: 0; border: 0; border-radius: 10px; background: transparent; color: ${SLATE}; cursor: pointer; }
.lp-signin-form .lp-btn { margin-top: 4px; font-family: inherit; cursor: pointer; }
.lp-signin-form .lp-btn:disabled { opacity: .7; cursor: wait; }
.lp-signin-form a { justify-self: center; display: inline-flex; align-items: center; min-height: 44px; margin-top: 4px; font-size: 14px; font-weight: 500; }
.lp-signin-form small { padding-top: 14px; border-top: 1px solid ${HAIRLINE}; font-size: 13px; line-height: 1.45; text-align: center; color: ${SLATE}; }
.lp-signin-error { margin-bottom: 14px; padding: 10px 12px; border-radius: 10px; background: #FDECEC; color: #9F2424; font-size: 14px; line-height: 1.4; }
.lp-scrim { position: fixed; inset: 0; z-index: 40; background: rgba(9,9,11,0.32); }
.lp-burger { display: none; width: 44px; height: 44px; border: 0; background: transparent; cursor: pointer; padding: 17px 11px; margin-right: -11px; flex-direction: column; justify-content: space-between; }
.lp-burger span { display: block; height: 2px; border-radius: 2px; background: ${INK}; }
.lp-menu { max-height: calc(100vh - 65px); max-height: calc(100dvh - 65px); overflow-y: auto; padding: 8px 20px 20px; border-top: 1px solid ${HAIRLINE}; background: ${WHITE}; }
.lp-menu a { display: flex; align-items: center; min-height: 48px; font-size: 16px; font-weight: 500; text-decoration: none; border-bottom: 1px solid ${HAIRLINE}; }
@media (max-width: 720px) { .lp-nav-desktop { display: none; } .lp-burger { display: flex; } .lp-header-row { grid-template-columns: 1fr auto auto; gap: 14px; } .lp-login { position: static; } .lp-signin { top: 100%; left: 0; right: 0; width: auto; border-width: 0 0 1px; border-radius: 0 0 16px 16px; } }
@media (min-width: 721px) { .lp-menu { display: none; } }

/* Buttons */
.lp-cta { display: flex; gap: 10px; }
.lp-btn { display: inline-flex; align-items: center; justify-content: center; min-height: 48px; padding: 0 24px; border-radius: 10px; border: 1px solid transparent; font-size: 15px; font-weight: 600; letter-spacing: -0.01em; text-decoration: none; white-space: nowrap; transition: background .15s, border-color .15s; }
.lp .lp-btn-primary { background: ${INK}; color: ${WHITE}; }
.lp .lp-btn-primary:hover { background: #2B2B2E; }
.lp .lp-btn-secondary { background: ${WHITE}; color: ${INK}; border-color: ${HAIRLINE}; }
.lp .lp-btn-secondary:hover { background: ${ALABASTER}; }

/* Hero: header + hero fill one screen, words on the left and the conversation on the right. */
.mx-hero { overflow: hidden; background: ${WHITE}; }
.mx-hero-inner { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: clamp(40px, 6%, 96px); align-items: center; min-height: min(calc(100vh / var(--lp-zoom) - 65px), 900px); min-height: min(calc(100dvh / var(--lp-zoom) - 65px), 900px); padding-block: 48px; }
.mx-eyebrow { margin: 0; font-size: 13px; font-weight: 500; color: ${SLATE}; }
/* The inner span slides up behind the heading's edge; the padding keeps descenders inside that edge. */
.lp .mx-hero h1 { margin: 14px 0 0; padding-bottom: .16em; overflow: hidden; font-size: clamp(42px, 5.2vw, 80px); line-height: 1.02; letter-spacing: -0.03em; text-wrap: balance; }
.mx-hero h1 > span { display: block; }
.mx-sub { margin: 0; font-size: clamp(16px, 1.4vw, 19px); line-height: 1.5; color: ${SLATE}; }
.mx-hero .mx-sub { margin-top: 8px; }
.mx-hero .lp-cta { margin-top: 26px; }
.mx-hero-preview { min-width: 0; padding: clamp(20px, 3vw, 48px); border-radius: 24px; background: ${ALABASTER}; perspective: 1400px; }

/* Sample product frames */
.mx-frame { background: ${WHITE}; border: 1px solid ${HAIRLINE}; border-radius: 16px; box-shadow: 0 24px 60px -15px rgba(0,0,0,0.08); font-variant-numeric: tabular-nums; text-align: left; }
.mx-frame-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 16px 24px; border-bottom: 1px solid ${HAIRLINE}; font-size: 14px; }
.mx-frame-head strong { font-weight: 600; letter-spacing: -0.01em; }
.mx-frame-head span { font-size: 12px; color: ${SLATE}; white-space: nowrap; }
.mx-chat { list-style: none; display: grid; gap: 14px; margin: 0; padding: 22px 24px 4px; }
.mx-say { display: grid; gap: 5px; max-width: 86%; justify-self: start; }
.mx-say small { font-size: 12px; color: ${SLATE}; }
.mx-say p { margin: 0; padding: 11px 15px; border-radius: 14px; background: ${ALABASTER}; font-size: 15px; line-height: 1.45; }
.mx-say-modus, .mx-say-you { justify-self: end; }
.mx-say-modus small, .mx-say-you small { text-align: right; }
.mx-say-modus p { background: ${INK}; color: ${WHITE}; }
.mx-say-you p { background: ${WHITE}; box-shadow: inset 0 0 0 1px ${INK}; }
.mx-chat-next { border-top: 1px solid ${HAIRLINE}; }
.mx-status { display: inline-flex; align-items: center; gap: 7px; padding: 5px 11px; border-radius: 999px; background: #E8EFFD; font-size: 13px; font-weight: 500; color: #1E40AF; white-space: nowrap; }
.mx-status::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: #2563EB; }
.mx-status-act { background: #FDECC8; color: #7C2D12; }
.mx-status-act::before { background: #C2410C; }

/* Proof strip */
.mx-proof { border-top: 1px solid ${HAIRLINE}; scroll-margin-top: 64px; }
.mx-proof-row { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); padding: 72px 0; }
.mx-proof-row > div { padding: 4px 32px; }
.mx-proof-row > div + div { border-left: 1px solid ${HAIRLINE}; }
.mx-proof-row > div:first-child { padding-left: 0; }
.mx-proof-row h3 { font-size: 20px; }
.mx-proof-row p { margin-top: 6px; font-size: 16px; line-height: 1.5; color: ${SLATE}; }
.mx-sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }

/* Sections */
.mx-section { padding: 128px 0; scroll-margin-top: 64px; }
.mx-alabaster { background: ${ALABASTER}; border-block: 1px solid ${HAIRLINE}; }
.mx-section h2 { font-size: clamp(34px, 4.4vw, 56px); line-height: 1.06; text-wrap: balance; }
#how-it-works:focus:not(:focus-visible) { outline: none; }
.mx-tabs { display: flex; gap: 32px; margin-top: 36px; border-bottom: 1px solid ${HAIRLINE}; }
.mx-tabs button { min-height: 48px; padding: 0; margin-bottom: -1px; border: 0; border-bottom: 2px solid transparent; background: transparent; font-size: 16px; font-weight: 500; letter-spacing: -0.01em; color: ${SLATE}; white-space: nowrap; cursor: pointer; transition: color .15s, border-color .15s; }
.mx-tabs button:hover { color: ${INK}; }
.mx-tabs button[aria-selected=true] { color: ${INK}; border-bottom-color: ${INK}; }
/* Panels share one grid cell, so switching never changes the page height. */
.mx-panels { display: grid; margin-top: 64px; }
.mx-panel { grid-area: 1 / 1; min-width: 0; display: grid; grid-template-columns: minmax(0, .85fr) minmax(0, 1.15fr); gap: 64px; align-items: center; opacity: 1; transform: none; transition: opacity .35s ease, transform .5s cubic-bezier(0.22, 1, 0.36, 1); }
.mx-panel[data-active=false] { visibility: hidden; opacity: 0; transform: translateY(10px); transition: none; }
.mx-panel h3 { font-size: clamp(24px, 2.6vw, 34px); line-height: 1.12; }
.mx-panel-copy p { margin-top: 12px; font-size: 17px; line-height: 1.5; color: ${SLATE}; }
.mx-frame-foot { margin: 0; padding: 14px 24px 20px; text-align: right; }
.mx-rest { display: grid; grid-template-columns: 1fr 1fr; gap: 64px; align-items: end; }
.mx-pilot-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 64px; align-items: start; }
.mx-pilot-grid h2 { margin: 14px 0 16px; }
.mx-pilot-grid .mx-sub { max-width: 40ch; }

.mx-obsidian { background: ${INK}; color: ${WHITE}; }
.mx-obsidian .mx-eyebrow, .mx-obsidian .mx-sub { color: #D4D4D8; }
.mx-obsidian .lp-contact { padding: 32px; border-radius: 16px; background: ${WHITE}; color: ${INK}; }

/* Contact form */
.lp-contact form { display: grid; gap: 8px; max-width: 620px; }
.lp-contact label { font-size: 14px; font-weight: 500; }
.lp-contact input, .lp-contact textarea { width: 100%; min-height: 48px; margin-bottom: 12px; padding: 11px 13px; color: ${INK}; background: ${WHITE}; border: 1px solid #85858F; border-radius: 10px; font: inherit; font-size: 16px; }
.lp-contact textarea { resize: vertical; }
.lp-contact input:focus-visible, .lp-contact textarea:focus-visible { outline: 2px solid ${INK}; outline-offset: 1px; }
.lp-contact button { justify-self: start; font-family: inherit; cursor: pointer; }
.lp-contact button:disabled { opacity: .7; cursor: wait; }
.lp-contact .lp-contact-error { margin: 0; color: #9F2424; }

/* Footer */
.lp-footer { border-top: 1px solid ${HAIRLINE}; background: ${WHITE}; }
.lp-footer .lp-footer-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; min-height: 96px; padding-block: 20px; font-size: 13px; color: ${SLATE}; }
.lp-footer-row nav { display: flex; flex-wrap: wrap; gap: 4px 20px; }
.lp-footer-row nav a { display: inline-flex; align-items: center; justify-content: center; min-width: 44px; min-height: 44px; text-decoration: none; }
.lp-footer-row nav a:hover { color: ${INK}; }

/* FAQ and Contact pages */
.lp-light { padding: 104px 0; }
.lp-about-copy { max-width: 800px; }
.lp-about-copy h1 { font-size: clamp(38px, 7vw, 68px); line-height: 1.05; }
.lp-about-copy p { color: ${SLATE}; font-size: 17px; line-height: 1.65; }
.lp-about-copy .lp-btn { margin-top: 10px; }
.lp-contact > h1 + p { margin: 18px 0 32px; }
.lp-faq h1 { margin-bottom: 18px; }
.lp-faq details { border-bottom: 1px solid ${HAIRLINE}; }
.lp-faq summary { padding: 16px 2px; min-height: 48px; font-size: 17px; font-weight: 600; cursor: pointer; }
.lp-faq details p { margin: 0 0 18px; }

/* About page */
.lp-about-hero { padding: 72px 0 56px; background: ${ALABASTER}; }
.lp-about-hero-grid { display: grid; grid-template-columns: minmax(0, .9fr) minmax(0, 1.15fr); gap: clamp(28px, 5.5vw, 88px); align-items: center; }
.lp-about-label { margin: 0 0 18px; color: ${SLATE}; font-size: 14px; font-weight: 600; }
.lp .lp-about-headline h1 { max-width: 12ch; font-size: clamp(42px, 5.2vw, 72px); line-height: 1.02; }
.lp-about-headline > p:last-child { max-width: 40ch; margin: 24px 0 0; font-size: 17px; line-height: 1.62; color: ${SLATE}; }
.lp-about-photo img { display: block; width: 100%; height: auto; aspect-ratio: 4 / 3; object-fit: cover; object-position: 46% center; border-radius: 12px; }
.lp-about-photo figcaption { margin-top: 8px; color: ${SLATE}; font-size: 12px; text-align: right; }
.lp-about-story { padding: 66px 0; }
.lp-about-story .lp-wrap, .lp-about-example-inner { max-width: 960px; }
.lp-about-perspectives { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: clamp(24px, 7vw, 96px); }
.lp-about-perspectives > div { border-top: 1px solid ${HAIRLINE}; padding-top: 20px; }
.lp .lp-about h2 { font-size: clamp(30px, 3.6vw, 44px); line-height: 1.08; }
.lp-about-perspectives p, .lp-about-example p { margin: 12px 0 0; color: ${SLATE}; font-size: 17px; line-height: 1.65; }
.lp-about-bridge { max-width: 62ch; margin: 34px 0 0; font-size: 17px; line-height: 1.65; }
.lp-about-example { padding: 55px 0 66px; background: ${ALABASTER}; }
.lp-about-example p { max-width: 62ch; margin-bottom: 22px; }

/* Tablet */
@media (max-width: 1024px) {
  .mx-hero-inner, .mx-rest, .mx-panel, .mx-pilot-grid { grid-template-columns: minmax(0, 1fr); gap: 36px; }
  .mx-panel { align-content: start; }
  .mx-hero-inner { min-height: 0; }
  .mx-rest { gap: 16px; }
  .lp-light { padding: 80px 0; }
}
/* Phones */
@media (max-width: 720px) {
  .lp-wrap { padding: 0 20px; }
  .mx-hero-inner { padding-block: 32px 0; }
  .mx-hero .lp-cta { margin-top: 22px; }
  .mx-hero-preview { margin: 0 -20px; padding: 20px; border-radius: 0; }
  .mx-obsidian .lp-contact { padding: 24px 20px; }
  .lp-cta .lp-btn { flex: 1 1 0; min-width: 0; padding: 0 8px; }
  .mx-frame-head { padding: 14px 18px; }
  .mx-chat { padding: 18px 18px 2px; }
  .mx-proof-row { grid-template-columns: minmax(0, 1fr); padding: 24px 0; }
  .mx-proof-row > div, .mx-proof-row > div:first-child { padding: 24px 0; }
  .mx-proof-row > div + div { border-left: 0; border-top: 1px solid ${HAIRLINE}; }
  .mx-section { padding: 80px 0; }
  .mx-tabs { gap: 8px; justify-content: space-between; margin-top: 24px; }
  .mx-tabs button { font-size: 14px; }
  .mx-panels { margin-top: 36px; }
  .mx-frame-foot { padding: 12px 18px 16px; }
  .lp-light { padding: 64px 0; }
  .lp-about-hero { padding: 38px 0 26px; }
  .lp-about-hero-grid, .lp-about-perspectives { grid-template-columns: 1fr; }
  .lp-about-headline > p:last-child { margin-top: 18px; }
  .lp-about-photo img { aspect-ratio: 3 / 2; }
  .lp-about-story, .lp-about-example { padding: 44px 0; }
}

@media (max-width: 360px) { .mx-tabs { gap: 4px; } .mx-tabs button { font-size: 13px; } }

/* Entrance (home only): nav, headline, subcopy + buttons, preview. No bounce. */
@keyframes mx-settle { from { opacity: 0; transform: translateY(-8px); } }
@keyframes mx-reveal { from { transform: translateY(116%); } }
@keyframes mx-lift { from { opacity: 0; transform: translateY(14px); } }
@keyframes mx-fade { from { opacity: 0; } }
@keyframes mx-rise { from { opacity: 0; transform: translateY(64px) rotateX(9deg); } }
.mx-enter .lp-header-row { animation: mx-settle .6s cubic-bezier(0.22, 1, 0.36, 1) backwards; }
.mx-enter .mx-hero .mx-eyebrow { animation: mx-lift .6s cubic-bezier(0.22, 1, 0.36, 1) backwards; }
.mx-enter .mx-hero h1 > span { animation: mx-reveal .8s cubic-bezier(0.22, 1, 0.36, 1) 80ms backwards; }
.mx-enter .mx-hero-lift { animation: mx-lift .7s cubic-bezier(0.22, 1, 0.36, 1) 160ms backwards; }
.mx-enter .mx-hero-preview { animation: mx-fade .7s ease-out 160ms backwards; }
.mx-enter .mx-hero-preview .mx-frame { transform-origin: 50% 0; animation: mx-rise 1s cubic-bezier(0.22, 1, 0.36, 1) 240ms backwards; }
@media (prefers-reduced-motion: reduce) { .lp, .lp *, .lp *::before, .lp *::after { animation: none !important; transition: none !important; } }
`;
