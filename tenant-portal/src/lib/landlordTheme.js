// The landlord portal's colours. Warm light is the default; dark is a choice in Settings or the account menu, kept on
// this device. Every landlord screen imports C from here. It is read once when the app loads, so switching reloads
// the page. The manager portal keeps DARK from tokens.js.
import { DARK } from "./tokens.js";

const KEY = "modus.landlordTheme";

export const THEMES = {
  light: {
    bg: "#F6F5F1", rail: "#EFECE6", surface: "#FFFFFF", raised: "#F1EFEA",
    border: "#E9E5DD", borderStrong: "#CFC9BD", hairline: "rgba(24,22,19,0.06)",
    text: "#181613", textSub: "#57524A", textMuted: "#6B665E",
    gold: "#7A5C12", action: "#7A5C12", onGold: "#FFFFFF", goldDim: "#DCCFA9",
    primary: "#181613", onPrimary: "#FFFFFF", focus: "#181613",
    blue: "#1D4ED8", green: "#166534", red: "#BE123C", amber: "#92400E",
    // Fills, dots and pills. Text on the soft versions uses green / amber / red above.
    greenFill: "#15803D", amberFill: "#B45309", greenSoft: "#DCFCE7", amberSoft: "#FEF3C7", redSoft: "#FFE4E6",
    shadow: "0 1px 2px rgba(24,22,19,0.04), 0 4px 16px rgba(24,22,19,0.03)",
    shadowHover: "0 2px 4px rgba(24,22,19,0.05), 0 8px 24px rgba(24,22,19,0.06)",
    overlay: "0 12px 32px rgba(24,22,19,0.14)",
    veil: "24,22,19", scheme: "light",
  },
  dark: {
    ...DARK, rail: "#0F1216", hairline: "rgba(255,255,255,0.07)",
    gold: "#C9A968", goldDim: "#6B4F24", green: "#72B02A", amber: "#F0A430",
    primary: "#C9A968", onPrimary: "#0B0D10",
    greenFill: "#5DBB63", amberFill: "#F0A430", greenSoft: "rgba(114,176,42,0.14)", amberSoft: "rgba(240,164,48,0.14)", redSoft: "rgba(240,112,112,0.14)",
    shadow: "none", shadowHover: "0 0 0 1px #3A414C", overlay: "0 12px 32px rgba(0,0,0,0.5)",
    veil: "255,255,255", scheme: "dark",
  },
};

function readMode() {
  try { return localStorage.getItem(KEY) === "dark" ? "dark" : "light"; } catch { return "light"; }
}
export const themeMode = readMode();
export const C = THEMES[themeMode];
// A filled badge: C.green, C.blue, C.amber, C.red or C.textMuted behind text that reads on it in both themes.
export const solid = (color) => ({ background: color, borderColor: "transparent", color: C.scheme === "light" ? "#FFFFFF" : C.bg });

export function setLandlordTheme(mode) {
  if (mode === themeMode) return;
  try { localStorage.setItem(KEY, mode); } catch { return; }   // storage blocked: the default stays
  window.location.reload();
}
