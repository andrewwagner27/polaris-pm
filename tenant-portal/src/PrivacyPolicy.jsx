// /privacy — Privacy Policy page (publicly accessible, no auth required)
// Content: draft for attorney review. Do not publish final version without legal approval.
export default function PrivacyPolicy() {
  return (
    <div style={{ maxWidth: 760, margin: "0 auto", padding: "40px 24px 80px", fontFamily: "var(--m-font, system-ui, sans-serif)", color: "#18181B", lineHeight: 1.7 }}>
      <h1 style={{ fontSize: 28, fontWeight: 600, marginBottom: 8 }}>Privacy Policy</h1>
      <p style={{ color: "#52525B", fontSize: 14, marginBottom: 32 }}>Last updated: December 2026 · <em>Draft — pending attorney review</em></p>

      <h2 style={{ fontSize: 18, fontWeight: 600, marginTop: 32, marginBottom: 8 }}>1. Information We Collect</h2>
      <p>We collect information you provide directly, including:</p>
      <ul style={{ paddingLeft: 24 }}>
        <li><strong>Account information:</strong> Name, email address, unit number, lease dates</li>
        <li><strong>Payment information:</strong> Bank account details (stored and processed via Stripe; we do not store raw account numbers)</li>
        <li><strong>Communications:</strong> Messages sent through the Platform, including AI-assisted messages</li>
        <li><strong>Maintenance requests:</strong> Issue descriptions, photos, and status updates</li>
        <li><strong>Device and usage data:</strong> IP address, browser type, pages visited, timestamps</li>
      </ul>

      <h2 style={{ fontSize: 18, fontWeight: 600, marginTop: 32, marginBottom: 8 }}>2. How We Use Your Information</h2>
      <p>We use collected information to:</p>
      <ul style={{ paddingLeft: 24 }}>
        <li>Provide and improve Platform services, including rent payment processing</li>
        <li>Communicate with you about your tenancy, maintenance, and account</li>
        <li>Maintain records required by law or for lease enforcement</li>
        <li>Detect and prevent fraud or unauthorized access</li>
        <li>Generate AI-assisted responses in the messaging system (AI processing occurs server-side)</li>
      </ul>

      <h2 style={{ fontSize: 18, fontWeight: 600, marginTop: 32, marginBottom: 8 }}>3. AI Processing Disclosure</h2>
      <p>The Platform uses an AI assistant to help generate messaging responses. When you use the messaging feature, your message content and conversation history may be processed by an AI system to generate suggested responses. AI-generated responses are always subject to review and are labeled as such. We do not use your personal communications to train AI models without your consent.</p>

      <h2 style={{ fontSize: 18, fontWeight: 600, marginTop: 32, marginBottom: 8 }}>4. Information Sharing</h2>
      <p>We do not sell your personal information. We may share information with:</p>
      <ul style={{ paddingLeft: 24 }}>
        <li><strong>Your property manager:</strong> Information necessary for lease administration</li>
        <li><strong>Payment processors:</strong> Stripe for ACH and card processing</li>
        <li><strong>Service providers:</strong> Hosting, analytics, and infrastructure vendors under data processing agreements</li>
        <li><strong>Legal authorities:</strong> When required by law, court order, or to protect rights and safety</li>
      </ul>

      <h2 style={{ fontSize: 18, fontWeight: 600, marginTop: 32, marginBottom: 8 }}>5. Data Security</h2>
      <p>We implement industry-standard security measures including encryption in transit (TLS), encryption at rest for sensitive data, and access controls. Payment data is handled exclusively by Stripe and is never stored on our servers in unencrypted form.</p>

      <h2 style={{ fontSize: 18, fontWeight: 600, marginTop: 32, marginBottom: 8 }}>6. Communication Records Retention</h2>
      <p>Messages and communications are retained for the duration of your tenancy and for a period thereafter as required by applicable landlord-tenant law. Records may be retained longer if subject to a legal hold or active dispute.</p>

      <h2 style={{ fontSize: 18, fontWeight: 600, marginTop: 32, marginBottom: 8 }}>7. Your Rights</h2>
      <p>Depending on your jurisdiction, you may have the right to access, correct, or request deletion of your personal data. Contact your property manager or Platform administrator to exercise these rights.</p>

      <h2 style={{ fontSize: 18, fontWeight: 600, marginTop: 32, marginBottom: 8 }}>8. Cookies and Tracking</h2>
      <p>The Platform uses session cookies for authentication and functional purposes. We do not use third-party advertising cookies. Analytics data (if any) is used only for Platform improvement.</p>

      <h2 style={{ fontSize: 18, fontWeight: 600, marginTop: 32, marginBottom: 8 }}>9. Changes to This Policy</h2>
      <p>We may update this Privacy Policy. We will notify registered users of material changes via email or in-platform notice. Continued use after changes constitutes acceptance.</p>

      <h2 style={{ fontSize: 18, fontWeight: 600, marginTop: 32, marginBottom: 8 }}>10. Contact</h2>
      <p>Privacy questions should be directed to your property manager or the Platform administrator.</p>

      <div style={{ marginTop: 48, padding: "16px 20px", background: "#FFF7ED", borderRadius: 10, border: "1px solid #FED7AA", fontSize: 13, color: "#92400E" }}>
        <strong>Attorney Review Notice:</strong> This document is a draft for internal review only. It has not been reviewed by legal counsel and must not be treated as final or legally binding until approved by a licensed attorney.
      </div>

      <p style={{ marginTop: 32, fontSize: 13, color: "#71717A" }}>
        <a href="/terms" style={{ color: "#6366F1", textDecoration: "underline" }}>Terms of Use</a>
      </p>
    </div>
  );
}
