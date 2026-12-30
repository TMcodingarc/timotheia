// Identity and anchor helpers (docs/timotheia/specs/identity-and-anchor.md). Gated: the server answers 404 until the layers are live. Not copied to public/sdk and not pinned yet.
// Offline pieces (Merkle proof check, link digest) take a keccak256 function so the file has no dependency of its own: pass viem's keccak256, or let it import viem lazily.
const hexBuf = (h) => Uint8Array.from((String(h).replace(/^0x/, "").match(/../g) || []).map((x) => parseInt(x, 16)));
const toHex = (u) => "0x" + [...u].map((x) => x.toString(16).padStart(2, "0")).join("");
const cat = (...p) => { const n = p.reduce((s, x) => s + x.length, 0), o = new Uint8Array(n); let i = 0; for (const x of p) { o.set(x, i); i += x.length; } return o; };
const H32 = /^0x[0-9a-fA-F]{64}$/;
async function defaultKeccak() { const { keccak256 } = await import("viem"); return (h) => keccak256(h); }
/** keccak256(0x00 || digest): the leaf of a receipt in an anchored batch. */
export const leafHash = (digest, keccak) => keccak(toHex(cat(Uint8Array.of(0), hexBuf(digest))));
/** keccak256(0x01 || min || max): an inner node (sorted pair). */
export const nodeHash = (a, b, keccak) => { const x = hexBuf(a), y = hexBuf(b); let lt = 0; for (let i = 0; i < 32; i++) if (x[i] !== y[i]) { lt = x[i] < y[i] ? -1 : 1; break; } return keccak(toHex(cat(Uint8Array.of(1), lt <= 0 ? x : y, lt <= 0 ? y : x))); };
/** Does `digest` belong to the batch with this `root`? Pure and offline; trusts nothing from Timotheia. Pair it with a read of the registry contract to know the root is anchored. */
export async function verifyAnchorProof({ digest, proof, root }, { keccak } = {}) {
  if (!H32.test(digest || "") || !H32.test(root || "") || !Array.isArray(proof) || proof.length > 32 || !proof.every((x) => H32.test(x))) return false;
  const k = keccak || (await defaultKeccak()); let h = leafHash(digest, k); for (const p of proof) h = nodeHash(h, p, k);
  return h.toLowerCase() === root.toLowerCase();
}
/** EIP-712 digest of a WalletLink message for the registry at {chainId, registry}. Wallets sign the typed data; this digest is what the registry contract recovers against. */
export function linkDigest({ chainId, registry }, walletA, walletB, nonce, deadline, keccak) {
  const [a, b] = BigInt(walletA) < BigInt(walletB) ? [walletA, walletB] : [walletB, walletA];
  const word = (n) => hexBuf(BigInt(n).toString(16).padStart(64, "0")), addr = (x) => hexBuf(String(x).toLowerCase().replace(/^0x/, "").padStart(64, "0"));
  const k = (s) => hexBuf(keccak(toHex(new TextEncoder().encode(s))));
  const kb = (u) => hexBuf(keccak(toHex(u)));
  const dom = kb(cat(k("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"), k("Timotheia Agent Registry"), k("1"), word(chainId), addr(registry)));
  const st = kb(cat(k("WalletLink(address walletA,address walletB,uint256 nonce,uint64 deadline)"), addr(a), addr(b), word(nonce), word(deadline)));
  return keccak(toHex(cat(Uint8Array.of(0x19, 0x01), dom, st)));
}
/** Client of the gated REST routes. Same calls on every chain. */
export function timLayers({ baseUrl = "https://api.timotheia.com", fetch: f = globalThis.fetch } = {}) {
  const call = async (path, init) => { const r = await f(baseUrl.replace(/\/$/, "") + path, init); const j = await r.json().catch(() => null); if (!r.ok) { const e = new Error((j && j.error && (j.error.message || j.error.code)) || "HTTP " + r.status); e.status = r.status; e.body = j; throw e; } return j; };
  const post = (path, body) => call(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return {
    agentIdentity: (wallet, { chain } = {}) => call("/api/v1/identity/links/" + encodeURIComponent(wallet) + (chain ? "?chain=" + encodeURIComponent(chain) : "")),
    linkTypedData: (body) => post("/api/v1/identity/links/typed", body),
    submitLink: (body) => post("/api/v1/identity/links", body),
    unlink: (body) => post("/api/v1/identity/links", { ...body, action: "unlink" }),
    enrollReceipt: ({ chain, id, contract }) => post("/api/v1/anchors/receipts", { chain, id, ...(contract ? { contract } : {}) }),
    anchorProof: (chain, id, { contract } = {}) => call("/api/v1/anchors/receipts/" + encodeURIComponent(chain) + "/" + encodeURIComponent(id) + (contract ? "?contract=" + encodeURIComponent(contract) : "")),
    epoch: (n) => call("/api/v1/anchors/epochs/" + encodeURIComponent(n)),
    verifyAnchorProofRemote: (body) => post("/api/v1/anchors/verify", body),
  };
}
