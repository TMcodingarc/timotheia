// Tiny base58 (Bitcoin alphabet) + ed25519 helpers using ONLY node core modules, so steps 01 to 04 work before `npm install`.
// Same algorithm as lib/solcfg.ts base58Encode/base58Decode (case sensitive).
import { createPrivateKey, createPublicKey } from "node:crypto";

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const MAP = new Map([...ALPHABET].map((c, i) => [c, i]));

export function b58encode(buf) {
  const b = Uint8Array.from(buf);
  let zeros = 0;
  while (zeros < b.length && b[zeros] === 0) zeros++;
  const digits = [];
  for (let i = zeros; i < b.length; i++) {
    let carry = b[i];
    for (let j = 0; j < digits.length; j++) { carry += digits[j] << 8; digits[j] = carry % 58; carry = (carry / 58) | 0; }
    while (carry > 0) { digits.push(carry % 58); carry = (carry / 58) | 0; }
  }
  let out = "1".repeat(zeros);
  for (let i = digits.length - 1; i >= 0; i--) out += ALPHABET[digits[i]];
  return out;
}
export function b58decode(s) {
  if (typeof s !== "string" || s.length === 0 || s.length > 100) return null;
  let zeros = 0;
  while (zeros < s.length && s[zeros] === "1") zeros++;
  const bytes = [];
  for (let i = zeros; i < s.length; i++) {
    const v = MAP.get(s[i]);
    if (v === undefined) return null;
    let carry = v;
    for (let j = 0; j < bytes.length; j++) { carry += bytes[j] * 58; bytes[j] = carry & 0xff; carry >>= 8; }
    while (carry > 0) { bytes.push(carry & 0xff); carry >>= 8; }
  }
  const out = new Uint8Array(zeros + bytes.length);
  for (let i = 0; i < bytes.length; i++) out[zeros + i] = bytes[bytes.length - 1 - i];
  return out;
}
/** A Solana public key: base58 of exactly 32 bytes. Returns the 32 bytes or null. */
export function pubkeyBytes(s) {
  const d = typeof s === "string" && s.length >= 32 && s.length <= 44 ? b58decode(s) : null;
  return d && d.length === 32 ? Buffer.from(d) : null;
}

const PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
export function publicFromSeed(seed32) {
  const priv = createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, Buffer.from(seed32)]), format: "der", type: "pkcs8" });
  const der = createPublicKey(priv).export({ format: "der", type: "spki" });
  return Buffer.from(der.subarray(der.length - 32));
}
/** Parses a solana-keygen keypair file text (JSON array of 64 numbers, seed || pubkey) and checks that the halves match.
 *  Throws an Error WITHOUT any key material in its message. Returns the PUBLIC key bytes only. */
export function pubkeyOfKeypairJson(text) {
  let arr;
  try { arr = JSON.parse(text.trim()); } catch { throw new Error("not valid JSON"); }
  if (!Array.isArray(arr) || arr.length !== 64 || !arr.every((x) => Number.isInteger(x) && x >= 0 && x <= 255)) throw new Error("expected a JSON array of 64 numbers (solana-keygen format)");
  const bytes = Buffer.from(arr);
  const pub = publicFromSeed(bytes.subarray(0, 32));
  if (!pub.equals(bytes.subarray(32))) throw new Error("secret and public half do not match (corrupt file)");
  return pub;
}
