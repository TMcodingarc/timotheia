import { createHash } from "node:crypto";

export const sha = (s) => createHash("sha256").update(String(s)).digest("hex");
export const ZERO = "0x0000000000000000000000000000000000000000";
export const DEAD = "0x000000000000000000000000000000000000dead";
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export function base58(buf) {
  let n = BigInt("0x" + Buffer.from(buf).toString("hex")), s = "";
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of buf) { if (b === 0) s = "1" + s; else break; }
  return s;
}
export const isEvm = (a) => /^0x[0-9a-fA-F]{40}$/.test(String(a || ""));
export const isSol = (a) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(String(a || ""));
export const familyOfAddress = (a) => (isEvm(a) ? "evm" : isSol(a) ? "solana" : null);
/** Deterministic wallet address for a name, per family. */
export function walletFor(seed, name, family) {
  const h = createHash("sha256").update(`${seed}|wallet|${family}|${name}`).digest();
  return family === "solana" ? base58(h) : "0x" + h.subarray(0, 20).toString("hex");
}
export const sameWallet = (a, b) => (isEvm(a) && isEvm(b) ? String(a).toLowerCase() === String(b).toLowerCase() : String(a) === String(b));
export const wkey = (a) => (isEvm(a) ? String(a).toLowerCase() : String(a));

/** Plain decimal string to raw units (no exponent, sign or hex, at most `dec` decimals). null when invalid. Mirrors lib/units.ts strictUnits. */
export function strictUnits(s, dec) {
  const t = String(s ?? "").trim();
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  const [i, f = ""] = t.split(".");
  if (f.length > dec) return null;
  return BigInt(i + f.padEnd(dec, "0"));
}
export function formatUnits(raw, dec) {
  let x = BigInt(raw), neg = x < 0n; if (neg) x = -x;
  const s = x.toString().padStart(dec + 1, "0"), i = s.slice(0, s.length - dec), f = s.slice(s.length - dec).replace(/0+$/, "");
  return (neg ? "-" : "") + i + (f ? "." + f : "");
}
/** Deterministic RNG (mulberry32) over a JSON-safe state number. */
export function rngNext(st) {
  let t = (st.rng = (st.rng + 0x6d2b79f5) >>> 0);
  t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
export class SimError extends Error {
  constructor(code, message, status = 400, fix = null, extra = {}) { super(message); this.code = code; this.status = status; this.fix = fix; this.extra = extra; }
  toJSON() { return { code: this.code, message: this.message, fix: this.fix || defaultFix(this.code), ...this.extra }; }
}
export function defaultFix(code) {
  const retry = code === "rate_limited" || code === "unavailable";
  return { action: retry ? "retry_later" : "fix_request", next: retry ? "Wait a moment and send the request again." : "Read the message, correct the request and send it again. Nothing was changed. Live chains and fields: GET /api/v1.", endpoint: { method: "GET", path: "/api/v1" }, retryable: retry };
}
