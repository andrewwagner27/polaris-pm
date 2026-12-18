import ReviewedPolicy from "./ReviewedPolicy";
export default function TermsOfUse() {
  if (import.meta.env.MODUS_REVIEWED_POLICIES) return <ReviewedPolicy page="terms"/>;
  return (
    <div style={{ maxWidth: 760, margin: "0 auto", padding: "40px 24px 80px", fontFamily: "var(--m-font, system-ui, sans-serif)", color: "#18181B", lineHeight: 1.7 }}>
      <h1 style={{ fontSize: 28, fontWeight: 600, marginBottom: 8 }}>Terms of Use</h1>
      <div style={{ marginTop: 32, padding: "24px 28px", background: "#F4F4F5", borderRadius: 10, border: "1px solid #E4E4E7" }}>
        <p style={{ fontSize: 16, color: "#3F3F46", margin: 0 }}>
          Our Terms of Use are currently being finalized. Please check back soon.
        </p>
      </div>
      <p style={{ marginTop: 32, fontSize: 13, color: "#71717A" }}>
        <a href="/privacy" style={{ color: "#6366F1", textDecoration: "underline" }}>Privacy Policy</a>
      </p>
    </div>
  );
}
