// Timotheia SDK additions for the five Timotheia native layers: identity and wallet links, receipt anchors, reputation, evaluators, spend policy.
// Same calls on every chain of the registry: pass { chain } (a chain registry key or alias) per call or once on the client. Identity, reputation and evaluator reads answer the same on every chain; chain is sent where a route takes one.
// REST only plus pure offline helpers: this file signs nothing and sends nothing. Wallet transactions (evaluator register and bond) are returned as calldata for YOUR wallet. Offline hashing takes a keccak256 function, or imports viem lazily.
// Server routes answer the framework 404 until the layers are live on the server you call.
const KEY = /^[a-z0-9-]{1,32}$/, ADDR = /^0x[0-9a-fA-F]{40}$/, H32 = /^0x[0-9a-fA-F]{64}$/, ID = /^[A-Za-z0-9:_-]{1,90}$/;
const WALLET = /^0x[0-9a-fA-F]{40}$|^[1-9A-HJ-NP-Za-km-z]{32,44}$|^[a-z0-9._-]{2,64}$/;

/** Machine-readable error, same shape as the other Timotheia SDK errors: { code, message, fix, status, retryable }. */
export class TimotheiaTimLayersError extends Error {
  constructor(code, message, fix = {}, status = 0) { super(message); this.name = "TimotheiaTimLayersError"; this.code = code; this.fix = fix; this.status = status; this.retryable = !!(fix && fix.retryable); }
  toJSON() { return { code: this.code, message: this.message, fix: this.fix, status: this.status, retryable: this.retryable }; }
}
const bad = (m) => new TimotheiaTimLayersError("bad_request", m, { action: "fix_request", next: m, retryable: false }, 0);

// ---- offline helpers (no network) ----
const hexBuf = (h) => Uint8Array.from((String(h).replace(/^0x/, "").match(/../g) || []).map((x) => parseInt(x, 16)));
const toHex = (u) => "0x" + [...u].map((x) => x.toString(16).padStart(2, "0")).join("");
const cat = (...p) => { const n = p.reduce((s, x) => s + x.length, 0), o = new Uint8Array(n); let i = 0; for (const x of p) { o.set(x, i); i += x.length; } return o; };
async function defaultKeccak() { const { keccak256 } = await import("viem"); return (h) => keccak256(h); }
/** keccak256(0x00 || digest): the leaf of a receipt in an anchored batch. */
export const leafHash = (digest, keccak) => keccak(toHex(cat(Uint8Array.of(0), hexBuf(digest))));
/** keccak256(0x01 || min || max): an inner node (sorted pair), shared by the anchor and the reputation trees. */
export const nodeHash = (a, b, keccak) => { const x = hexBuf(a), y = hexBuf(b); let lt = 0; for (let i = 0; i < 32; i++) if (x[i] !== y[i]) { lt = x[i] < y[i] ? -1 : 1; break; } return keccak(toHex(cat(Uint8Array.of(1), lt <= 0 ? x : y, lt <= 0 ? y : x))); };
const climb = (leaf, proof, k) => { let h = leaf; for (const p of proof) h = nodeHash(h, p, k); return h; };
const proofOk = (proof) => Array.isArray(proof) && proof.length <= 32 && proof.every((x) => H32.test(x));
/** Does `digest` belong to the batch with this `root`? Pure and offline; trusts nothing from the server. Pair it with a read of the registry contract to know the root is anchored. */
export async function verifyAnchorProof({ digest, proof, root }, { keccak } = {}) {
  if (!H32.test(digest || "") || !H32.test(root || "") || !proofOk(proof)) return false;
  const k = keccak || (await defaultKeccak());
  return climb(leafHash(digest, k), proof, k).toLowerCase() === root.toLowerCase();
}
/** Does this agent's facts hash belong to the anchored score root? leaf = keccak256(0x00 || agentId || factsHash). Offline. */
export async function verifyScoreProof({ root, agentId, factsHash, proof }, { keccak } = {}) {
  if (!H32.test(root || "") || !H32.test(agentId || "") || !H32.test(factsHash || "") || !proofOk(proof)) return false;
  const k = keccak || (await defaultKeccak());
  return climb(k(toHex(cat(Uint8Array.of(0), hexBuf(agentId), hexBuf(factsHash)))), proof, k).toLowerCase() === root.toLowerCase();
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
/** Adds spendPolicy (and spendContext) to a settle-plan body. Returns a new object. */
export function attachPolicy(planBody, spendPolicy, spendContext) {
  if (!planBody || typeof planBody !== "object" || Array.isArray(planBody)) throw bad("planBody must be an object.");
  if (!spendPolicy || typeof spendPolicy !== "object" || Array.isArray(spendPolicy)) throw bad("spendPolicy must be an object.");
  return { ...planBody, spendPolicy, ...(spendContext !== undefined ? { spendContext } : {}) };
}

// ---- wallet transactions (calldata only; the wallet signs and sends) ----
const SEL = { register: "0x279e59ef", addBond: "0x4b8d24b0", requestWithdraw: "0x745400c9", cancelWithdraw: "0x84b76824", executeWithdraw: "0xf8fd9795", approve: "0x095ea7b3" };
const TYPE_BITS = { hash: 1, deadline: 2, signedMetric: 4 };
const w256 = (n) => BigInt(n).toString(16).padStart(64, "0");
const wAddr = (a) => a.toLowerCase().replace(/^0x/, "").padStart(64, "0");
const uint = (v, name, max) => { let n; if (typeof v === "bigint") n = v; else if (typeof v === "number" && Number.isSafeInteger(v)) n = BigInt(v); else if (typeof v === "string" && /^\d{1,78}$/.test(v.trim())) n = BigInt(v.trim()); else throw bad(name + " must be a non-negative integer."); if (n < 0n || n > max) throw bad(name + " is out of range."); return n; };
const usdMicro = (v) => { const s = String(v ?? "").trim(); if (!/^\d{1,12}(\.\d{1,6})?$/.test(s)) throw bad("maxDealUsd must be a decimal USD amount with at most 6 decimals."); const [i, f = ""] = s.split("."); return BigInt(i) * 1_000_000n + BigInt(f.padEnd(6, "0")); };
const typesMaskOf = (t) => { if (typeof t === "number") return uint(t, "types", 0xffffffffn); if (!Array.isArray(t) || !t.length) throw bad("types must be a mask number or a non-empty list of hash, deadline, signedMetric."); let m = 0n; for (const x of t) { if (!(x in TYPE_BITS)) throw bad("unknown evaluator rule type: " + x); m |= BigInt(TYPE_BITS[x]); } return m; };
const reg = (r) => { if (!ADDR.test(String(r || ""))) throw bad("registry must be the TimEvaluatorRegistry address (0x...)."); return String(r).toLowerCase(); };
const step = (name, to, data) => ({ name, transaction: { to, data, value: "0" } });
const approveStep = (token, registry, amount) => { if (!ADDR.test(String(token))) throw bad("bondToken must be an EVM address."); return step("approve_bond_token", String(token).toLowerCase(), SEL.approve + wAddr(registry) + w256(amount)); };

/** Client of the layer routes. Same calls on every chain. `chain` is the default chain key; a per-call { chain } wins. */
export function timLayers({ baseUrl = "https://api.timotheia.com", chain, fetch: f = globalThis.fetch, headers = {}, timeoutMs = 30000 } = {}) {
  const root = String(baseUrl).replace(/\/$/, "").replace(/\/api\/v1$/, "");
  const key = (c, required = false) => { const v = String(c ?? chain ?? "").trim().toLowerCase(); if (!v) { if (required) throw bad("chain is required: pass { chain } or set it on the client."); return ""; } if (!KEY.test(v)) throw bad("chain must be a chain registry key (letters, digits, dashes)."); return v; };
  const call = async (path, init) => {
    let r; try { r = await f(root + path, { ...init, headers: { ...headers, ...(init && init.headers) }, signal: AbortSignal.timeout(timeoutMs) }); } catch (e) { throw new TimotheiaTimLayersError("network_error", String((e && e.message) || e), { action: "retry", next: "The request did not complete. Retry.", retryable: true }, 0); }
    const j = await r.json().catch(() => null);
    if (!r.ok) { const e = (j && j.error) || {}; throw new TimotheiaTimLayersError(e.code || "http_" + r.status, e.message || "Timotheia API " + r.status, e.fix && typeof e.fix === "object" ? e.fix : {}, r.status); }
    return j;
  };
  const get = (path) => call(path);
  const post = (path, body) => call(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const obj = (v, n) => { if (!v || typeof v !== "object" || Array.isArray(v)) throw bad(n + " must be an object."); return v; };
  const q = (o) => { const p = new URLSearchParams(); for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== "") p.set(k, String(v)); const s = p.toString(); return s ? "?" + s : ""; };
  const wallet = (v) => { const s = String(v ?? "").trim(); if (!WALLET.test(s)) throw bad("wallet is missing or invalid."); return s; };
  return {
    chain: chain ? key(chain) : undefined,
    // identity
    agentIdentity: (w, o = {}) => get("/api/v1/identity/links/" + encodeURIComponent(wallet(w)) + q({ chain: key(o.chain) })),
    linkTypedData: (body) => post("/api/v1/identity/links/typed", obj(body, "body")),
    submitLink: (body) => post("/api/v1/identity/links", obj(body, "body")),
    unlink: (body) => post("/api/v1/identity/links", { ...obj(body, "body"), action: "unlink" }),
    // anchors
    enrollReceipt: ({ id, chain: c, contract } = {}) => { if (!ID.test(String(id ?? ""))) throw bad("id (the agreement id) is required."); if (contract !== undefined && !ADDR.test(String(contract))) throw bad("contract must be an EVM address."); return post("/api/v1/anchors/receipts", { chain: key(c, true), id: String(id), ...(contract ? { contract } : {}) }); },
    anchorProof: (id, o = {}) => { if (!ID.test(String(id ?? ""))) throw bad("id (the agreement id) is required."); if (o.contract !== undefined && !ADDR.test(String(o.contract))) throw bad("contract must be an EVM address."); return get("/api/v1/anchors/receipts/" + key(o.chain, true) + "/" + encodeURIComponent(String(id)) + q({ contract: o.contract })); },
    anchorEpoch: (n) => { const e = Number(n); if (!Number.isInteger(e) || e < 1 || e > 1e9) throw bad("epoch must be a positive integer."); return get("/api/v1/anchors/epochs/" + e); },
    verifyAnchorProofRemote: ({ digest, proof, root } = {}) => { if (!H32.test(digest || "") || !H32.test(root || "") || !proofOk(proof)) throw bad("digest, root and every proof element must be 32-byte hex values."); return post("/api/v1/anchors/verify", { digest, proof, root }); },
    // reputation
    reputationInfo: () => get("/api/v1/tim-layers/reputation"),
    reputationAnchor: (agent, o = {}) => { const a = String(agent ?? "").trim(); if (!a || a.length > 128) throw bad("agent (any wallet of the agent or its 32 byte id) is required."); const age = o.maxAgeSeconds === undefined ? undefined : Number(o.maxAgeSeconds); if (age !== undefined && (!Number.isInteger(age) || age < 1)) throw bad("maxAgeSeconds must be a positive integer."); return get("/api/v1/tim-layers/reputation/" + encodeURIComponent(a) + q({ chain: key(o.chain), maxAgeSeconds: age })); },
    // evaluators
    evaluators: () => get("/api/v1/tim-layers/evaluators"),
    evaluator: (address) => { if (!ADDR.test(String(address ?? ""))) throw bad("address must be an EVM address."); return get("/api/v1/tim-layers/evaluators/" + String(address)); },
    evaluatorDecide: (body) => { const b = obj(body, "body"); return post("/api/v1/tim-layers/evaluators/decide", { ...b, chain: key(b.chain, true) }); },
    /** register(bondAmount, typesMask, maxDealUsd, profileHash) calldata, with the approve step first when bondToken is given. */
    evaluatorRegisterTx: ({ registry, bondAmount, types, maxDealUsd, profileHash, bondToken } = {}) => {
      const r = reg(registry), amt = uint(bondAmount, "bondAmount", (1n << 128n) - 1n); if (amt === 0n) throw bad("bondAmount must be above 0.");
      const ph = profileHash === undefined ? "0x" + "00".repeat(32) : profileHash; if (!H32.test(ph)) throw bad("profileHash must be a 32-byte hex value.");
      const data = SEL.register + w256(amt) + w256(typesMaskOf(types)) + w256(uint(usdMicro(maxDealUsd), "maxDealUsd", (1n << 64n) - 1n)) + ph.slice(2).toLowerCase();
      return { steps: [...(bondToken ? [approveStep(bondToken, r, amt)] : []), step("register_evaluator", r, data)] };
    },
    /** action add (default: addBond), request_withdraw, cancel_withdraw, execute_withdraw. */
    evaluatorBondTx: ({ registry, action = "add", amount, bondToken } = {}) => {
      const r = reg(registry);
      if (action === "cancel_withdraw") return { steps: [step("cancel_withdraw", r, SEL.cancelWithdraw)] };
      if (action === "execute_withdraw") return { steps: [step("execute_withdraw", r, SEL.executeWithdraw)] };
      if (action !== "add" && action !== "request_withdraw") throw bad("action must be add, request_withdraw, cancel_withdraw or execute_withdraw.");
      const amt = uint(amount, "amount", (1n << 256n) - 1n); if (amt === 0n) throw bad("amount must be above 0.");
      if (action === "request_withdraw") return { steps: [step("request_withdraw", r, SEL.requestWithdraw + w256(amt))] };
      return { steps: [...(bondToken ? [approveStep(bondToken, r, amt)] : []), step("add_bond", r, SEL.addBond + w256(amt))] };
    },
    // spend policy
    policyCheck: (body) => { const b = obj(body, "body"); obj(b.policy, "policy"); const rq = obj(b.request, "request"); const c = key(rq.chain); return post("/api/v1/policy/check", { ...b, request: c && rq.chain === undefined ? { ...rq, chain: c } : rq }); },
    settlePlanWithPolicy: (body, { spendPolicy, spendContext, chain: c } = {}) => {
      const b = attachPolicy(obj(body, "body"), spendPolicy ?? body.spendPolicy, spendContext ?? body.spendContext), ck = key(c);
      return post("/api/v1/settle-plan", ck && !(b.constraints && b.constraints.chain) ? { ...b, constraints: { ...(b.constraints || {}), chain: ck } } : b);
    },
  };
}
export default timLayers;
export { TimotheiaTimLayersError as BullTimLayersError }; // compatibility alias for the previous name
