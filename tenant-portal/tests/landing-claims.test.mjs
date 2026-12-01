// Marketing accuracy (src/LandingPage.jsx): features that are not live in production are never presented as
// available, product visuals are labelled as sample data, and the page carries no invented metrics, customer
// claims or testimonials.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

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

test("homepage identifies its sample data and uses the resident screenshot", () => {
  assert.match(src, /Three steps from a sample portfolio/);
  assert.match(src, /import residentScreenshot from "\.\/assets\/demo-resident-home\.webp"/);
  assert.match(src, /<img src=\{residentScreenshot\}[^>]+alt=/);
  assert.match(src, /<img src=\{aboutRowhouses\}[^>]+alt=/);
});

test("interactive homepage and access form are connected through the existing routes", () => {
  assert.match(src, /See what needs your attention across your rentals\./);
  assert.match(src, /<PortfolioWalkthrough\/>/);
  assert.match(src, /id="maintenance-tour"[^>]+aria-labelledby="maintenance-tour-title"/);
  assert.match(src, /id="request-access"[^>]+aria-labelledby="mx-pilot-title"/);
  assert.match(src, /<ContactModus pilot\/>/);
  assert.match(src, /fetch\("\/api\/contact"/);
  assert.match(src, /mx-walkthrough-slide\[data-active=false\]\{visibility:hidden\}/);
  assert.match(src, /href="\/login" onClick=\{go\("\/login"\)\}>Resident login/);
});

test("mobile header: accessible menu button holds both logins; desktop links hide on phones", () => {
  assert.match(src, /className="lp-burger" aria-label="Menu" aria-expanded=\{menuOpen\} aria-controls="lp-menu"/);
  assert.match(src, /<div id="lp-menu"[^>]*>\s*<a href="\/landlord\/login"[^>]*>Landlord login<\/a>\s*<a href="\/login"[^>]*>Tenant login<\/a>/);
  assert.match(src, /if \(e\.key === "Escape"\) \{ setMenuOpen\(false\); menuBtn\.current\?\.focus\(\); \}/);
  assert.match(src, /@media \(max-width: 720px\) \{ \.lp-nav-desktop \{ display: none; \} \.lp-burger \{ display: flex; \} \}/);
  assert.match(src, /\.lp-burger \{ display: none; width: 44px; height: 44px;/);
});

test("layout collapses on phones and respects reduced motion", () => {
    assert.match(src, /\.mx-hero-inner\{grid-template-columns:1fr/);
  assert.match(src, /\.lp-cta \.lp-btn \{ flex: 1 1 100%; \}/);
  assert.match(src, /\.lp-split, \.lp-split-rev \{ grid-template-columns: minmax\(0, 1fr\);/);
  assert.match(src, /@media \(prefers-reduced-motion: reduce\)/);
});

