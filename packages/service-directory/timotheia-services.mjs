// Timotheia service directory SDK (docs/SERVICE-DIRECTORY.md). A separate module like timotheia-defi.mjs: import { makeServices } from "https://api.timotheia.com/sdk/timotheia-services.mjs". It does not touch the pinned timotheia.mjs or the Solana bundle.
// NOT served while SERVICE_DIRECTORY is off: scripts/svcdir-golive.mjs publishes it as public/sdk/timotheia-services.mjs in the same push as the flag.
// Same methods on every chain. findService searches (public); listService / deleteService need the wallet's own signature:
//   signer = { address, signMessage: async (text) => signature, publicKey? }   EVM: personal_sign hex; Solana / NEAR: ed25519 signature (0x hex or base58); NEAR also publicKey.
const rnd = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
export function makeServices({ base = "https://api.timotheia.com", fetchImpl = fetch } = {}) {
  const call = async (method, path, body) => {
    const r = await fetchImpl(base + path, { method, headers: body ? { "content-type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined, redirect: "error" });
    const j = await r.json().catch(() => ({})); if (!r.ok) { const e = new Error(j?.error?.message || "HTTP " + r.status); e.code = j?.error?.code; e.status = r.status; throw e; } return j;
  };
  const signed = async (signer, action, listings) => {
    const body = { action, wallet: signer.address, nonce: rnd(), issuedAt: Date.now(), ...(action === "put" ? { listings } : {}), ...(signer.publicKey ? { publicKey: signer.publicKey } : {}) };
    const { message } = await call("POST", "/api/v1/services/message", body);
    // never sign text the server chose blindly: it must name this action, wallet and nonce, and for a put the hash of exactly these listings is checked by the server again on submit
    if (!message.startsWith("Bull service listing v1\n") || !message.includes(`action: ${action}\n`) || !message.includes(`: ${body.wallet.startsWith("0x") ? body.wallet.toLowerCase() : body.wallet}\n`) || !message.includes(`nonce: ${body.nonce}\n`)) throw new Error("The server returned an unexpected text to sign. Nothing was signed.");
    return call("POST", "/api/v1/services", { ...body, signature: await signer.signMessage(message) });
  };
  return {
    /** Search by capability, chain, buyerChains (comma separated: each hit then lists the chains both sides share), maxPrice, unit (usd | per_call | per_hour | per_task), minTier, block, q, includeUnranked, limit, cursor. Ranked by counted reputation. Each hit has settle: the Timotheia block, the shared chains and the first request. */
    findService: (query = {}) => { const q = new URLSearchParams(); for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== "") q.set(k, String(v)); const s = q.toString(); return call("GET", "/api/v1/services" + (s ? "?" + s : "")); },
    /** Replaces this wallet's listing set. listings: [{ id, capabilities, description, chains, price: { amount, unit, token }, endpoint, tags?, card?, block? }] */
    listService: (signer, listings) => signed(signer, "put", listings),
    /** Removes all listings of this wallet. */
    deleteService: (signer) => signed(signer, "delete"),
    /** The listing set of the agent that owns this wallet (any linked wallet works). */
    services: (wallet) => call("GET", "/api/v1/services/" + encodeURIComponent(wallet)),
  };
}
