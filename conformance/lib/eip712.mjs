// EIP-712 digest, plain JS (CC0-1.0). Covers the member types the Timotheia receipt uses and the usual scalar types.
import { keccak256Buf } from "./crypto.mjs";
const utf8 = (s) => Buffer.from(s, "utf8");
const word = (n) => { const M = (1n << 256n) - 1n; return Buffer.from((((n < 0n ? (1n << 256n) + n : n)) & M).toString(16).padStart(64, "0"), "hex"); };
const deps = (t, types, seen = new Set()) => { const base = t.replace(/\[\d*\]$/, ""); if (!types[base] || seen.has(base)) return [...seen]; seen.add(base); for (const f of types[base]) deps(f.type, types, seen); return [...seen]; };
export function encodeType(primary, types) {
  const all = deps(primary, types), rest = all.filter((x) => x !== primary).sort();
  return [primary, ...rest].map((n) => `${n}(${types[n].map((f) => `${f.type} ${f.name}`).join(",")})`).join("");
}
const toBuf = (h) => Buffer.from(keccak256Buf(h).slice(2), "hex");
function encodeValue(type, v, types) {
  if (type.endsWith("]")) { const inner = type.replace(/\[\d*\]$/, ""); return toBuf(Buffer.concat(v.map((x) => encodeValue(inner, x, types)))); }
  if (types[type]) return hashStruct(type, v, types);
  if (type === "string") return toBuf(utf8(String(v)));
  if (type === "bytes") return toBuf(Buffer.from(String(v).replace(/^0x/, ""), "hex"));
  if (type === "bool") return word(v ? 1n : 0n);
  if (type === "address") return Buffer.concat([Buffer.alloc(12), Buffer.from(String(v).replace(/^0x/, "").padStart(40, "0"), "hex")]);
  const bn = /^bytes(\d+)$/.exec(type); if (bn) { const b = Buffer.from(String(v).replace(/^0x/, ""), "hex"); return Buffer.concat([b, Buffer.alloc(32 - b.length)]); }
  if (/^u?int\d*$/.test(type)) return word(BigInt(v));
  throw new Error("unsupported EIP-712 type " + type);
}
export function hashStruct(primary, message, types) {
  return toBuf(Buffer.concat([toBuf(utf8(encodeType(primary, types))), ...types[primary].map((f) => encodeValue(f.type, message[f.name], types))]));
}
const DOMAIN_FIELDS = { name: "string", version: "string", chainId: "uint256", verifyingContract: "address", salt: "bytes32" };
/** keccak256(0x1901 || domainSeparator || hashStruct(message)) as 0x hex. */
export function typedDataDigest(td) {
  const dom = Object.keys(DOMAIN_FIELDS).filter((k) => td.domain[k] !== undefined).map((k) => ({ name: k, type: DOMAIN_FIELDS[k] }));
  const sep = hashStruct("EIP712Domain", td.domain, { EIP712Domain: dom });
  return keccak256Buf(Buffer.concat([Buffer.from([0x19, 0x01]), sep, hashStruct(td.primaryType, td.message, td.types)]));
}
