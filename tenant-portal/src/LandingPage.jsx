import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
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
        <path d="M6 33V10L20 27L34 10V33" stroke={INK} strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"/>
      </svg>
      <span>MODUS</span>
    </span>
  );
}

// ── Home ──────────────────────────────────────────────────────────────────────────────────────────────────
function OwnerOverview() {
  return (
    <figure className="mx-frame" aria-label="Sample Owner Overview">
      <figcaption className="mx-frame-head"><strong>Owner Overview</strong><span>Sample portfolio</span></figcaption>
      <div className="mx-overview">
        <dl className="mx-metrics">
          <div><dt>Units occupied</dt><dd>11 / 12</dd></div>
          <div><dt>Open repairs</dt><dd>5</dd></div>
        </dl>
        <div className="mx-rows">
          <div className="mx-row"><div><strong>Kitchen sink leak</strong><small>Unit 04 · Quote received</small></div><span className="mx-status mx-status-act">Needs approval</span></div>
          <div className="mx-row"><div><strong>Rent payment</strong><small>Unit 07 · Bank transfer</small></div><span className="mx-status">Processing</span></div>
        </div>
      </div>
    </figure>
  );
}

const WALKTHROUGH = [
  { key: "report", tab: "Resident reports", title: "One clear report.", body: "Residents describe the issue and can add photos.",
    head: "Maintenance request", lines: [["Issue", "Kitchen sink leak"], ["Location", "Unit 04"], ["Details", "Water pools under the sink"]], status: "Submitted" },
  { key: "review", tab: "You review", title: "You approve the quote.", body: "See the request and the price before work begins.",
    head: "Contractor quote", lines: [["Job", "Replace sink drain"], ["Location", "Unit 04"], ["Quote", "$185"]], status: "Needs approval", act: true },
  { key: "resident", tab: "Resident sees", title: "Everyone sees what’s next.", body: "The scheduled date appears in the resident portal.",
    head: "Repair update", lines: [["Issue", "Kitchen sink leak"], ["Status", "In progress"], ["Scheduled", "Thursday"]], status: "Scheduled" },
];

function RepairWalkthrough() {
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
    <section className="mx-section mx-alabaster" id="maintenance-tour" tabIndex={-1} aria-labelledby="maintenance-tour-title">
      <div className="lp-wrap">
        <h2 id="maintenance-tour-title">Follow one repair.</h2>
        <div className="mx-tabs" role="tablist" aria-labelledby="maintenance-tour-title" onKeyDown={onKeyDown}>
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
                <dl className="mx-lines">{item.lines.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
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
            <h1 id="mx-hero-title"><span>See what your rentals need today.</span></h1>
            <div className="mx-hero-lift">
              <p className="mx-sub">Rent, repairs, and messages in one place.</p>
              <div className="lp-cta">
                <a className="lp-btn lp-btn-primary" href="#request-access">Request Access</a>
                <a className="lp-btn lp-btn-secondary" href="#maintenance-tour">See how it works</a>
              </div>
            </div>
          </div>
          <div className="mx-hero-preview"><img src={aboutRowhouses} width={1400} height={928} fetchPriority="high" alt=""/><OwnerOverview/></div>
        </div>
      </section>
      <section className="mx-proof" id="platform" aria-labelledby="mx-platform-title">
        <div className="lp-wrap">
          <h2 id="mx-platform-title" className="mx-sr-only">What Modus keeps together</h2>
          <div className="mx-proof-row">
            <div><h3>Rent</h3><p>See what’s paid, pending, or due.</p></div>
            <div><h3>Repairs</h3><p>Follow each request to resolution.</p></div>
            <div><h3>Residents</h3><p>Keep messages and leases together.</p></div>
          </div>
        </div>
      </section>
      <RepairWalkthrough/>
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
          <h2 id="about-example-title">What happens when a faucet leaks?</h2>
          <p>A resident reports the leak in their portal. The manager sees the request, reviews the contractor’s quote, and approves the repair. When management adds the appointment, the resident can see when the contractor is coming.</p>
          <a className="lp-btn lp-btn-primary" href="/#maintenance-tour">Try the maintenance walkthrough</a>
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
            <p>The owner or manager sends an invitation. The resident opens it to create an account and complete setup for their unit. Already set up? <a href="/login">Sign in to the resident portal</a>.</p>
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
            <p><a href="/contact">Request a demo through Contact Us</a> or <a href="/#maintenance-tour">try the interactive maintenance walkthrough</a>. If you’re a resident, ask your property manager for an invitation.</p>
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

export default function LandingPage({ page = "home" }) {
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  const [loginOpen, setLoginOpen] = useState(false);
  const menuBtn = useRef(null);
  const menuRef = useRef(null);
  const loginBtn = useRef(null);
  const loginRef = useRef(null);

  useEffect(() => {
    const title = document.title;
    const publicPage = PUBLIC_PAGES.find(item => item.key === page);
    if (publicPage) document.title = publicPage.label + " | Modus";
    if (page === "home" && ["#maintenance-tour", "#platform", "#request-access"].includes(window.location.hash)) {
      document.getElementById(window.location.hash.slice(1))?.scrollIntoView();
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

  // Desktop login menu: Escape, a click elsewhere, or tabbing out closes it.
  useEffect(() => {
    if (!loginOpen) return undefined;
    const onKey = (e) => { if (e.key === "Escape") { setLoginOpen(false); loginBtn.current?.focus(); } };
    const onAway = (e) => { if (!loginRef.current?.contains(e.target)) setLoginOpen(false); };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onAway);
    document.addEventListener("focusin", onAway);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onAway);
      document.removeEventListener("focusin", onAway);
    };
  }, [loginOpen]);

  const go = (path) => (e) => { e.preventDefault(); setMenuOpen(false); setLoginOpen(false); navigate(path); };

  return (
    <div className={page === "home" ? "lp mx-enter" : "lp"}>
      <style>{CSS}</style>

      {/* ── Header ── */}
      <header className="lp-header">
        <div className="lp-wrap lp-header-row">
          <a href="/" onClick={go("/")} aria-label="Modus home" className="lp-logo"><Wordmark/></a>
          <nav className="lp-nav-desktop" aria-label="Main navigation">
            {page === "home"
              ? <><a href="#platform">Platform</a><a href="#maintenance-tour">How It Works</a><a href="#request-access">Pricing</a></>
              : <PublicLinks page={page}/>}
          </nav>
          <div ref={loginRef} className="lp-login">
            <button ref={loginBtn} type="button" aria-expanded={loginOpen} aria-controls="lp-login-links" onClick={() => setLoginOpen((v) => !v)}>Log in</button>
            <div id="lp-login-links" className="lp-login-links" hidden={!loginOpen}>
              <a href="/landlord/login" onClick={go("/landlord/login")}>Owner</a>
              <a href="/manager/login" onClick={go("/manager/login")}>Property Manager</a>
              <a href="/login" onClick={go("/login")}>Resident</a>
            </div>
          </div>
          <button ref={menuBtn} type="button" className="lp-burger" aria-label="Menu" aria-expanded={menuOpen} aria-controls="lp-menu"
            onClick={() => setMenuOpen((v) => !v)}>
            <span/><span/>
          </button>
        </div>
        {menuOpen && (
          <div id="lp-menu" ref={menuRef} className="lp-menu">
            <a href="/landlord/login" onClick={go("/landlord/login")}>Owner login</a>
            <a href="/manager/login" onClick={go("/manager/login")}>Property Manager login</a>
            <a href="/login" onClick={go("/login")}>Resident login</a>
            {page === "home" && <><a href="#platform" onClick={() => setMenuOpen(false)}>Platform</a><a href="#maintenance-tour" onClick={() => setMenuOpen(false)}>How It Works</a><a href="#request-access" onClick={() => setMenuOpen(false)}>Pricing</a></>}
            <PublicLinks page={page}/>
          </div>
        )}
      </header>

      <main>
        {page === "about" && <AboutModus/>}
        {page === "faq" && <ModusFaq/>}
        {page === "contact" && <ContactModus/>}
        {page === "home" && <FlagshipHome/>}
      </main>

      <footer className="lp-footer">
        <div className="lp-wrap lp-footer-row">
          <Wordmark/>
          <nav aria-label="Footer"><PublicLinks page={page}/>{page === "home" && <a href="/login" onClick={go("/login")}>Resident login</a>}</nav>
          <span>© {new Date().getFullYear()} Modus Property Management</span>
        </div>
      </footer>
    </div>
  );
}

const CSS = `
html:has(.lp), html:has(.lp) body, html:has(.lp) #root { background: ${WHITE}; color-scheme: light; }
.lp { font-family: var(--m-font); color: ${INK}; background: ${WHITE}; min-height: 100vh; min-height: 100dvh; }
.lp a { color: inherit; }
.lp-wrap { width: 100%; max-width: 1200px; margin: 0 auto; padding: 0 24px; }
.lp h1, .lp h2, .lp h3 { font-family: var(--m-font); font-weight: 600; letter-spacing: -0.03em; margin: 0; }
.lp figure, .lp dl, .lp dd { margin: 0; }
.lp a:focus-visible, .lp button:focus-visible { outline: 2px solid ${INK}; outline-offset: 3px; }

/* Header */
.lp-header { position: sticky; top: 0; z-index: 50; background: rgba(255,255,255,0.9); backdrop-filter: blur(12px); border-bottom: 1px solid ${HAIRLINE}; }
.lp-header-row { display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; gap: 24px; height: 64px; }
.lp-logo { text-decoration: none; display: inline-flex; min-height: 44px; align-items: center; justify-self: start; }
.lp-wordmark { display: inline-flex; align-items: center; gap: 10px; }
.lp-wordmark > span { font-family: var(--m-font-brand); font-size: 18px; font-weight: 600; letter-spacing: 0.12em; color: ${INK}; }
.lp-nav-desktop { display: flex; gap: 4px; align-items: center; }
.lp-nav-desktop a { display: inline-flex; align-items: center; min-height: 44px; padding: 0 14px; font-size: 14px; font-weight: 500; color: ${SLATE}; text-decoration: none; white-space: nowrap; }
.lp-nav-desktop a:hover, .lp-nav-desktop a[aria-current="page"] { color: ${INK}; }
.lp-login { position: relative; justify-self: end; }
.lp-login button { min-height: 44px; padding: 0 2px 0 14px; border: 0; background: transparent; font-size: 14px; font-weight: 500; color: ${INK}; cursor: pointer; }
.lp-login button::after { content: ""; display: inline-block; width: 6px; height: 6px; margin: 0 0 3px 8px; border: solid currentColor; border-width: 0 1.5px 1.5px 0; transform: rotate(45deg); }
.lp-login-links { position: absolute; top: calc(100% + 6px); right: 0; min-width: 190px; padding: 6px; background: ${WHITE}; border: 1px solid ${HAIRLINE}; border-radius: 12px; box-shadow: 0 16px 40px -12px rgba(0,0,0,0.12); }
.lp-login-links a { display: flex; align-items: center; min-height: 44px; padding: 0 12px; border-radius: 8px; font-size: 14px; font-weight: 500; text-decoration: none; }
.lp-login-links a:hover { background: ${ALABASTER}; }
.lp-burger { display: none; width: 44px; height: 44px; border: 0; background: transparent; cursor: pointer; padding: 17px 11px; margin-right: -11px; flex-direction: column; justify-content: space-between; }
.lp-burger span { display: block; height: 2px; border-radius: 2px; background: ${INK}; }
.lp-menu { max-height: calc(100vh - 65px); max-height: calc(100dvh - 65px); overflow-y: auto; padding: 8px 20px 20px; border-top: 1px solid ${HAIRLINE}; background: ${WHITE}; }
.lp-menu a { display: flex; align-items: center; min-height: 48px; font-size: 16px; font-weight: 500; text-decoration: none; border-bottom: 1px solid ${HAIRLINE}; }
@media (max-width: 720px) { .lp-nav-desktop, .lp-login { display: none; } .lp-burger { display: flex; } .lp-header-row { grid-template-columns: 1fr auto; } }
@media (min-width: 721px) { .lp-menu { display: none; } }

/* Buttons */
.lp-cta { display: flex; gap: 10px; }
.lp-btn { display: inline-flex; align-items: center; justify-content: center; min-height: 48px; padding: 0 24px; border-radius: 10px; border: 1px solid transparent; font-size: 15px; font-weight: 600; letter-spacing: -0.01em; text-decoration: none; white-space: nowrap; transition: background .15s, border-color .15s; }
.lp .lp-btn-primary { background: ${INK}; color: ${WHITE}; }
.lp .lp-btn-primary:hover { background: #2B2B2E; }
.lp .lp-btn-secondary { background: ${WHITE}; color: ${INK}; border-color: ${HAIRLINE}; }
.lp .lp-btn-secondary:hover { background: ${ALABASTER}; }

/* Hero: header + hero fill one screen; the preview's open bottom edge sits on the hero's bottom edge. */
.mx-hero { overflow: hidden; background: ${WHITE}; }
.mx-hero-inner { display: flex; flex-direction: column; align-items: center; min-height: min(calc(100vh - 65px), 980px); min-height: min(calc(100dvh - 65px), 980px); }
.mx-hero-copy { margin: auto; padding: 40px 0 48px; text-align: center; }
.mx-eyebrow { margin: 0; font-size: 13px; font-weight: 500; color: ${SLATE}; }
/* The inner span slides up behind the heading's edge; the padding keeps descenders inside that edge. */
.lp .mx-hero h1 { margin: 14px 0 0; padding-bottom: .16em; overflow: hidden; font-size: clamp(44px, 5.6vw, 80px); line-height: 1.02; letter-spacing: -0.03em; text-wrap: balance; }
.mx-hero h1 > span { display: block; max-width: 18ch; margin: 0 auto; }
.mx-sub { margin: 0; font-size: clamp(16px, 1.4vw, 19px); line-height: 1.5; color: ${SLATE}; }
.mx-hero .mx-sub { margin-top: 8px; }
.mx-hero .lp-cta { justify-content: center; margin-top: 26px; }
.mx-hero-preview { position: relative; width: 100%; padding: clamp(40px, 9vh, 96px) 88px 0; overflow: hidden; border-radius: 20px 20px 0 0; perspective: 1400px; }
.mx-hero-preview > img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; object-position: 50% 42%; }
.mx-hero-preview .mx-frame { position: relative; }

/* Sample product frames */
.mx-frame { background: ${WHITE}; border: 1px solid ${HAIRLINE}; border-radius: 16px; box-shadow: 0 24px 60px -15px rgba(0,0,0,0.08); font-variant-numeric: tabular-nums; text-align: left; }
.mx-hero-preview .mx-frame { border: 0; border-radius: 14px 14px 0 0; }
.mx-frame-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 16px 24px; border-bottom: 1px solid ${HAIRLINE}; font-size: 14px; }
.mx-frame-head strong { font-weight: 600; letter-spacing: -0.01em; }
.mx-frame-head span { font-size: 12px; color: ${SLATE}; white-space: nowrap; }
.mx-overview { display: grid; grid-template-columns: 300px minmax(0, 1fr); }
.mx-metrics { display: grid; border-right: 1px solid ${HAIRLINE}; }
.mx-metrics > div { display: flex; flex-direction: column; justify-content: center; gap: 4px; padding: 20px 24px; }
.mx-metrics > div + div { border-top: 1px solid ${HAIRLINE}; }
.mx-metrics dt, .mx-lines dt { font-size: 13px; color: ${SLATE}; }
.mx-metrics dd { font-size: 28px; line-height: 1.15; font-weight: 600; letter-spacing: -0.03em; }
.mx-rows { display: grid; }
.mx-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 20px 24px; }
.mx-row + .mx-row { border-top: 1px solid ${HAIRLINE}; }
.mx-row strong { display: block; font-size: 15px; font-weight: 600; letter-spacing: -0.01em; }
.mx-row small { display: block; margin-top: 3px; font-size: 13px; color: ${SLATE}; }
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
.mx-section h2 { font-size: clamp(34px, 4.4vw, 56px); line-height: 1.06; }
#maintenance-tour:focus:not(:focus-visible) { outline: none; }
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
.mx-lines > div { display: flex; justify-content: space-between; align-items: baseline; gap: 16px; margin: 0 24px; padding: 17px 0; border-bottom: 1px solid ${HAIRLINE}; }
.mx-lines dd { font-size: 15px; font-weight: 500; text-align: right; }
.mx-frame-foot { padding: 17px 24px; }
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
.lp-footer-row nav a { display: inline-flex; align-items: center; min-height: 44px; text-decoration: none; }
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
  .mx-panel, .mx-pilot-grid { grid-template-columns: minmax(0, 1fr); gap: 36px; }
  .mx-panel { align-content: start; }
  .mx-hero-preview { padding-inline: 32px; }
  .mx-overview { grid-template-columns: 200px minmax(0, 1fr); }
  .lp-light { padding: 80px 0; }
}
/* Phones */
@media (max-width: 720px) {
  .lp-wrap { padding: 0 20px; }
  .mx-hero-copy { width: 100%; padding: 28px 0 32px; }
  .mx-hero .lp-cta { margin-top: 22px; }
  .mx-hero-preview { width: calc(100% + 40px); margin: 0 -20px; padding: clamp(32px, 8vh, 72px) 20px 0; border-radius: 0; }
  .mx-obsidian .lp-contact { padding: 24px 20px; }
  .lp-cta .lp-btn { flex: 1 1 0; min-width: 0; padding: 0 8px; }
  .mx-overview { grid-template-columns: minmax(0, 1fr); }
  .mx-metrics { grid-template-columns: 1fr 1fr; border-right: 0; border-bottom: 1px solid ${HAIRLINE}; }
  .mx-metrics > div { padding: 14px 18px; }
  .mx-metrics > div + div { border-top: 0; border-left: 1px solid ${HAIRLINE}; }
  .mx-metrics dd { font-size: 24px; }
  .mx-frame-head { padding: 14px 18px; }
  .mx-row { padding: 15px 18px; gap: 10px; }
  .mx-proof-row { grid-template-columns: minmax(0, 1fr); padding: 24px 0; }
  .mx-proof-row > div, .mx-proof-row > div:first-child { padding: 24px 0; }
  .mx-proof-row > div + div { border-left: 0; border-top: 1px solid ${HAIRLINE}; }
  .mx-section { padding: 80px 0; }
  .mx-tabs { gap: 8px; justify-content: space-between; margin-top: 24px; }
  .mx-tabs button { font-size: 14px; }
  .mx-panels { margin-top: 36px; }
  .mx-lines > div { margin: 0 18px; }
  .mx-frame-foot { padding: 15px 18px; }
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
