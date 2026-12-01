// /terms — Terms of Use page (publicly accessible, no auth required)
// Content: draft for attorney review. Do not publish final version without legal approval.
export default function TermsOfUse() {
  return (
    <div style={{ maxWidth: 760, margin: "0 auto", padding: "40px 24px 80px", fontFamily: "var(--m-font, system-ui, sans-serif)", color: "#18181B", lineHeight: 1.7 }}>
      <h1 style={{ fontSize: 28, fontWeight: 600, marginBottom: 8 }}>Terms of Use</h1>
      <p style={{ color: "#52525B", fontSize: 14, marginBottom: 32 }}>Last updated: December 2026 · <em>Draft — pending attorney review</em></p>

      <h2 style={{ fontSize: 18, fontWeight: 600, marginTop: 32, marginBottom: 8 }}>1. Acceptance of Terms</h2>
      <p>By accessing or using the Polaris property management platform ("Platform"), you agree to be bound by these Terms of Use. If you do not agree, do not use the Platform.</p>

      <h2 style={{ fontSize: 18, fontWeight: 600, marginTop: 32, marginBottom: 8 }}>2. AI-Generated Communications</h2>
      <p>The Platform includes an AI messaging assistant that may generate suggested or automated responses. <strong>AI-generated responses are for informational purposes only and do not constitute legal advice, binding commitments, or official management decisions.</strong> All lease amendments, rent adjustments, extensions, and legal notices must be confirmed in writing by an authorized property manager.</p>
      <p>You acknowledge that AI-generated content may contain errors, omissions, or inaccuracies. The Platform operators are not liable for decisions made in reliance on AI-generated content without independent verification.</p>

      <h2 style={{ fontSize: 18, fontWeight: 600, marginTop: 32, marginBottom: 8 }}>3. Use of the Platform</h2>
      <p>You agree to use the Platform only for lawful purposes and in accordance with these Terms. You may not:</p>
      <ul style={{ paddingLeft: 24 }}>
        <li>Attempt to gain unauthorized access to any portion of the Platform</li>
        <li>Use the Platform to transmit unlawful, harassing, or fraudulent content</li>
        <li>Reverse-engineer, decompile, or otherwise attempt to extract source code</li>
        <li>Use automated scripts or bots to access the Platform without written permission</li>
      </ul>

      <h2 style={{ fontSize: 18, fontWeight: 600, marginTop: 32, marginBottom: 8 }}>4. Financial Transactions</h2>
      <p>Rent payments and other financial transactions processed through the Platform are subject to separate payment processing terms. ACH transfers may take 3–5 business days to settle. The Platform operators are not responsible for bank fees, returned payments, or payment failures caused by insufficient funds or incorrect account information.</p>

      <h2 style={{ fontSize: 18, fontWeight: 600, marginTop: 32, marginBottom: 8 }}>5. Communication Records</h2>
      <p>Messages sent through the Platform are retained for record-keeping and legal compliance purposes. You consent to the storage and review of communications as described in our Privacy Policy. Message records may be used in legal proceedings, lease enforcement, or dispute resolution.</p>

      <h2 style={{ fontSize: 18, fontWeight: 600, marginTop: 32, marginBottom: 8 }}>6. Limitation of Liability</h2>
      <p>To the maximum extent permitted by applicable law, the Platform operators shall not be liable for indirect, incidental, special, or consequential damages arising out of your use of the Platform.</p>

      <h2 style={{ fontSize: 18, fontWeight: 600, marginTop: 32, marginBottom: 8 }}>7. Governing Law</h2>
      <p>These Terms shall be governed by the laws of the jurisdiction in which the applicable property is located, without regard to conflict of law principles.</p>

      <h2 style={{ fontSize: 18, fontWeight: 600, marginTop: 32, marginBottom: 8 }}>8. Changes to These Terms</h2>
      <p>We may update these Terms from time to time. Continued use of the Platform after changes constitutes your acceptance of the revised Terms. We will notify registered users of material changes via email or in-platform notice.</p>

      <h2 style={{ fontSize: 18, fontWeight: 600, marginTop: 32, marginBottom: 8 }}>9. Contact</h2>
      <p>Questions about these Terms should be directed to your property manager or the Platform administrator.</p>

      <div style={{ marginTop: 48, padding: "16px 20px", background: "#FFF7ED", borderRadius: 10, border: "1px solid #FED7AA", fontSize: 13, color: "#92400E" }}>
        <strong>Attorney Review Notice:</strong> This document is a draft for internal review only. It has not been reviewed by legal counsel and must not be treated as final or legally binding until approved by a licensed attorney.
      </div>

      <p style={{ marginTop: 32, fontSize: 13, color: "#71717A" }}>
        <a href="/privacy" style={{ color: "#6366F1", textDecoration: "underline" }}>Privacy Policy</a>
      </p>
    </div>
  );
}
