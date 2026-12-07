// Local-only JWTs for the throwaway e2e stack (tests/db/e2e-up.sh). The secret is a fixed test value, not a real key.
import crypto from "node:crypto";
export const JWT_SECRET = "local-test-secret-local-test-secret-0123";
const b = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
export function sign(claims) {
  const h = b({ alg: "HS256", typ: "JWT" }), p = b(claims);
  return `${h}.${p}.${crypto.createHmac("sha256", JWT_SECRET).update(`${h}.${p}`).digest("base64url")}`;
}
const exp = Math.floor(Date.now() / 1000) + 86400;
export const ANON = sign({ role: "anon", iss: "supabase", exp });
export const SERVICE = sign({ role: "service_role", iss: "supabase", exp });
if (process.argv[1]?.endsWith("keys.mjs")) console.log(`ANON=${ANON}`);
