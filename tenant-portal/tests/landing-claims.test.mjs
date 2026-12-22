// Marketing accuracy (src/LandingPage.jsx): features that are not live in production are never presented as
// available, product visuals are labelled as sample data, and the page carries no invented metrics, customer
// claims or testimonials.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { contrast } from "../src/lib/tokens.js";

const src = readFileSync(new URL("../src/LandingPage.jsx", import.meta.url), "utf8");
// Visible copy only (drop the CSS block and comments).
const copy = src.slice(0, src.indexOf("const CSS = `")).replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, "");

test("unreleased capabilities are not advertised and rent payment availability is qualified", () => {
  for (const re of [/autopay/i, /rent collection/i, /collect rent/i, /report export/i, /DSCR/, /Insurance tracking/i]) {
    assert.doesNotMatch(copy, re, String(re));
  }
  const descriptivePages = copy.slice(copy.indexOf("function AboutModus"), copy.indexOf("function ContactModus"));
  const homepage = copy.replace(descriptivePages, "");
  assert.doesNotMatch(homepage, /pay rent online|online rent|\bACH\b|\bStripe\b/i);
  assert.match(descriptivePages, /Where online payments are enabled, residents can pay rent through the portal by ACH bank transfer, processed by Stripe/);
});

test("no invented metrics, customer claims or testimonials", () => {
  for (const re of [/Units managed/, /Monthly SaaS fees/, /Join landlords/, /testimonial/i, /trusted by/i, /\b\d+\+? (landlords|customers|units|properties)\b/i, /\d+% (faster|less|more)/i, /★|\brating\b/i]) {
    assert.doesNotMatch(copy, re, String(re));
  }
});

test("homepage product visuals are labelled as sample data", () => {
  assert.match(src, /aria-label="Sample resident conversation"/);
  assert.match(src, /<strong>Resident messages<\/strong><span>Sample conversation<\/span>/);
  assert.match(src, /aria-label=\{"Sample " \+ item\.head\.toLowerCase\(\)\}/);
  assert.match(src, /<strong>\{item\.head\}<\/strong><span>Sample data<\/span>/);
  assert.equal((src.match(/<figure className="mx-frame"/g) || []).length, 2, "every product frame is one of the two labelled ones");
  assert.match(src, /<img src=\{aboutRowhouses\}[^>]+alt=/);
});

test("hero stays short: one headline of 5 to 7 words, one sentence of 12 words or fewer, one CTA pair", () => {
  const hero = src.slice(src.indexOf('<section className="mx-hero"'), src.indexOf('<section className="mx-proof"'));
  const words = (re) => { const m = [...hero.matchAll(re)]; assert.equal(m.length, 1, String(re)); return m[0][1].trim().split(/\s+/).length; };
  const headline = words(/<h1[^>]*><span>([^<]+)<\/span><\/h1>/g);
  assert.ok(headline >= 5 && headline <= 7, "headline has " + headline + " words");
  assert.ok(words(/<p className="mx-sub">([^<]+)<\/p>/g) <= 12);
  assert.deepEqual([...hero.matchAll(/className="lp-btn [^"]+" href="([^"]+)">([^<]+)</g)].map((m) => [m[1], m[2]]),
    [["#request-access", "Request Access"], ["#how-it-works", "See how it works"]]);
});

test("interactive homepage and access form are connected through the existing routes", () => {
  assert.match(src, /<AssistantWalkthrough\/>/);
  assert.match(src, /id="how-it-works"[^>]+aria-labelledby="how-it-works-title"/);
  assert.match(src, /id="request-access"[^>]+aria-labelledby="mx-pilot-title"/);
  assert.match(src, /<ContactModus pilot\/>/);
  assert.match(src, /fetch\("\/api\/contact"/);
  assert.match(src, /href="\/login" onClick=\{go\("\/login"\)\}>Resident login/);
});

test("assistant walkthrough is an accessible tab set; hidden panels leave the tab order", () => {
  assert.match(src, /role="tablist" aria-labelledby="how-it-works-title" onKeyDown=\{onKeyDown\}/);
  assert.match(src, /role="tab" id=\{"tour-tab-" \+ item\.key\} aria-controls=\{"tour-panel-" \+ item\.key\} aria-selected=\{index === step\}/);
  assert.match(src, /role="tabpanel" id=\{"tour-panel-" \+ item\.key\} aria-labelledby=\{"tour-tab-" \+ item\.key\}/);
  for (const key of ["ArrowRight", "ArrowLeft", "Home", "End"]) assert.ok(src.includes(key + ":"), key);
  assert.match(src, /\.mx-panel\[data-active=false\] \{ visibility: hidden;/);
});

test("header: accessible phone menu and desktop login menu both hold every login; desktop links hide on phones", () => {
  assert.match(src, /className="lp-burger" aria-label="Menu" aria-expanded=\{menuOpen\} aria-controls="lp-menu"/);
  assert.match(src, /<div id="lp-menu"[^>]*>\s*<a href="\/landlord\/login"[^>]*>Owner login<\/a>\s*<a href="\/manager\/login"[^>]*>Property Manager login<\/a>\s*<a href="\/login"[^>]*>Resident login<\/a>/);
  assert.match(src, /if \(e\.key === "Escape"\) \{ setMenuOpen\(false\); menuBtn\.current\?\.focus\(\); \}/);
  assert.match(src, /aria-expanded=\{loginOpen\} aria-controls="lp-login-links"/);
  assert.match(src, /<div id="lp-login-links"[^>]*>\s*<a href="\/landlord\/login"[^>]*>Owner<\/a>\s*<a href="\/manager\/login"[^>]*>Property Manager<\/a>\s*<a href="\/login"[^>]*>Resident<\/a>/);
  assert.match(src, /if \(e\.key === "Escape"\) \{ setLoginOpen\(false\); loginBtn\.current\?\.focus\(\); \}/);
  assert.match(src, /@media \(max-width: 720px\) \{ \.lp-nav-desktop, \.lp-login \{ display: none; \} \.lp-burger \{ display: flex; \}/);
  assert.match(src, /\.lp-burger \{ display: none; width: 44px; height: 44px;/);
});

test("layout collapses on phones, keeps the CTA pair side by side, and respects reduced motion", () => {
  const phones = src.slice(src.indexOf("/* Phones */"), src.indexOf("/* Entrance"));
  assert.match(src, /@media \(max-width: 1024px\) \{\s*\.mx-hero-inner, [^{]*\{ grid-template-columns: minmax\(0, 1fr\);/);
  assert.match(phones, /\.lp-cta \.lp-btn \{ flex: 1 1 0; min-width: 0;/);
  assert.match(phones, /\.lp-about-hero-grid, \.lp-about-perspectives \{ grid-template-columns: 1fr; \}/);
  assert.match(src, /@media \(prefers-reduced-motion: reduce\) \{ \.lp, \.lp \*, \.lp \*::before, \.lp \*::after \{ animation: none !important; transition: none !important; \} \}/);
});

test("light theme text colours are AA on both canvases and the gold buttons are gone", () => {
  const hex = (name) => src.match(new RegExp("\\b" + name + ' = "(#[0-9A-F]{6})"'))[1];
  for (const bg of ["WHITE", "ALABASTER"]) for (const fg of ["INK", "SLATE"]) {
    assert.ok(contrast(hex(fg), hex(bg)) >= 4.5, fg + " on " + bg);
  }
  assert.doesNotMatch(src, /#C7A86C|#C9A968|#7A5C12|lp-btn-gold/i);
});

test("the home page leads with the assistant, and only claims what it does", () => {
  const home = copy.slice(copy.indexOf("function HeroChat"), copy.indexOf("const PUBLIC_PAGES"));
  assert.doesNotMatch(home, /quote|contractor|sink|leak/i, "maintenance is not the story");
  assert.doesNotMatch(home, /24\/7|instantly|always right|never wrong|every question/i);
  const prompt = readFileSync(new URL("../api/_lib/aiPrompt.js", import.meta.url), "utf8");
  assert.match(prompt, /MANAGEMENT-APPROVED ANSWERS/);
  assert.match(prompt, /I don't have confirmed information on that — I've flagged it for our management team/);
});

test("the page grows on large monitors and full-height parts allow for it", () => {
  for (const [w, z] of [[1800, 1.2], [2400, 1.6], [3000, 2], [3600, 2.4]]) assert.ok(src.includes(`@media (min-width: ${w}px) { .lp { --lp-zoom: ${z}; } }`), String(w));
  assert.match(src, /zoom: var\(--lp-zoom\)/);
  assert.match(src, /min-height: min\(calc\(100dvh \/ var\(--lp-zoom\) - 65px\), 900px\)/);
});
