// Plain-JS crypto for the reference adapter: keccak-256 and secp256k1 public key recovery (BigInt, no dependencies, Node only). CC0-1.0.
// Not constant time and not meant for signing: the suite only hashes public data and recovers signer addresses from public signatures.
const M = (1n << 64n) - 1n, rotl = (x, n) => ((x << BigInt(n)) | (x >> BigInt(64 - n))) & M;
const RC = [0x1n, 0x8082n, 0x800000000000808an, 0x8000000080008000n, 0x808bn, 0x80000001n, 0x8000000080008081n, 0x8000000000008009n, 0x8an, 0x88n, 0x80008009n, 0x8000000an, 0x8000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n, 0x8000000000008002n, 0x8000000000000080n, 0x800an, 0x800000008000000an, 0x8000000080008081n, 0x8000000000008080n, 0x80000001n, 0x8000000080008008n];
const ROTC = [1, 3, 6, 10, 15, 21, 28, 36, 45, 55, 2, 14, 27, 41, 56, 8, 25, 43, 62, 18, 39, 61, 20, 44], PILN = [10, 7, 11, 17, 18, 3, 5, 16, 8, 21, 24, 4, 15, 23, 19, 13, 12, 2, 20, 14, 22, 9, 6, 1];
function keccakF(st) {
  for (let r = 0; r < 24; r++) {
    const bc = []; for (let x = 0; x < 5; x++) bc[x] = st[x] ^ st[x + 5] ^ st[x + 10] ^ st[x + 15] ^ st[x + 20];
    for (let x = 0; x < 5; x++) { const t = bc[(x + 4) % 5] ^ rotl(bc[(x + 1) % 5], 1); for (let y = 0; y < 25; y += 5) st[y + x] ^= t; }
    let t = st[1]; for (let i = 0; i < 24; i++) { const j = PILN[i], b0 = st[j]; st[j] = rotl(t, ROTC[i]); t = b0; }
    for (let y = 0; y < 25; y += 5) { const b = st.slice(y, y + 5); for (let x = 0; x < 5; x++) st[y + x] = b[x] ^ (~b[(x + 1) % 5] & M & b[(x + 2) % 5]); }
    st[0] ^= RC[r];
  }
}
function keccak256Hex(str) { return keccak256Buf(Buffer.from(str, "utf8")); }
function keccak256Buf(bytes) {
  const rate = 136, p = Array.from(bytes); p.push(0x01); while (p.length % rate) p.push(0); p[p.length - 1] |= 0x80;
  const st = new Array(25).fill(0n);
  for (let o = 0; o < p.length; o += rate) { for (let i = 0; i < rate / 8; i++) { let v = 0n; for (let k = 7; k >= 0; k--) v = (v << 8n) | BigInt(p[o + i * 8 + k]); st[i] ^= v; } keccakF(st); }
  const out = []; for (let i = 0; i < 4; i++) for (let k = 0; k < 8; k++) out.push(Number((st[i] >> BigInt(8 * k)) & 0xffn));
  return "0x" + out.map((b) => b.toString(16).padStart(2, "0")).join("");
}
const toBytes = (x) => (typeof x === "string" ? Buffer.from(x.replace(/^0x/, ""), "hex") : Buffer.from(x));
/** keccak-256 of bytes (a Buffer, or a 0x hex string). Returns 0x hex. */
export const keccak256 = (x) => keccak256Buf(toBytes(x));
/** keccak-256 of the UTF-8 bytes of a string. Returns 0x hex. */
export const keccak256Utf8 = (s) => keccak256Buf(Buffer.from(String(s), "utf8"));
export { keccak256Buf };

const P = 2n ** 256n - 2n ** 32n - 977n, N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const G = [0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n, 0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n];
const mod = (a, m = P) => ((a % m) + m) % m;
const inv = (a, m = P) => { let [r0, r1] = [mod(a, m), m], [s0, s1] = [1n, 0n]; while (r1) { const q = r0 / r1; [r0, r1] = [r1, r0 - q * r1]; [s0, s1] = [s1, s0 - q * s1]; } return mod(s0, m); };
const add = (a, b) => {
  if (!a) return b; if (!b) return a; if (a[0] === b[0] && mod(a[1] + b[1]) === 0n) return null;
  const l = a[0] === b[0] ? mod(3n * a[0] * a[0] * inv(2n * a[1])) : mod((b[1] - a[1]) * inv(b[0] - a[0])), x = mod(l * l - a[0] - b[0]);
  return [x, mod(l * (a[0] - x) - a[1])];
};
const mul = (k, p) => { let r = null, q = p; while (k > 0n) { if (k & 1n) r = add(r, q); q = add(q, q); k >>= 1n; } return r; };
const hex32 = (n) => n.toString(16).padStart(64, "0");
/** The address (0x, lowercase) that signed `hash` (0x 32 bytes) with `signature` (0x, 65 bytes r,s,v). null when the signature is malformed or recovers to nothing. */
export function recoverAddress(hash, signature) {
  try {
    const b = toBytes(signature); if (b.length !== 65 || toBytes(hash).length !== 32) return null;
    const v = b[64] >= 27 ? b[64] - 27 : b[64]; if (v > 3) return null;
    const r = BigInt("0x" + b.subarray(0, 32).toString("hex")), s = BigInt("0x" + b.subarray(32, 64).toString("hex"));
    if (r <= 0n || r >= N || s <= 0n || s >= N) return null;
    const x = r + (v & 2 ? N : 0n); if (x >= P) return null;
    const y2 = mod(x * x * x + 7n); let y = (() => { let e = (P + 1n) / 4n, bb = y2, o = 1n; while (e) { if (e & 1n) o = mod(o * bb); bb = mod(bb * bb); e >>= 1n; } return o; })();
    if (mod(y * y) !== y2) return null; if ((y & 1n) !== BigInt(v & 1)) y = P - y;
    const rinv = inv(r, N), z = BigInt(hash), pt = add(mul(mod(s * rinv, N), [x, y]), mul(mod(-z * rinv, N), G));
    if (!pt) return null;
    return "0x" + keccak256(Buffer.from(hex32(pt[0]) + hex32(pt[1]), "hex")).slice(-40);
  } catch { return null; }
}
