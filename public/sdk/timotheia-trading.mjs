// Timotheia trading helpers: loss cap (drawdown stop), mandates client and the signed-request helper. No dependencies, any chain, any wallet that can sign a message.
//   import { createDrawdownGuard, withDrawdownStop, signedFetch, mandates, toolkit, commitSignals, verifyMerkleProof, recomputeReturn, feeLadder, checkFill, journal } from "./timotheia-trading.mjs";
// The guard gates THIS bot's own signing: call guard.preflight() before every deal, guard.record() after every outcome. It cannot stop a client that signs elsewhere.
// Mandates are checked by the server on every settle-plan; revoking one needs the owner wallet.
const DEFAULT_BASE = "https://api.timotheia.com";
const MICRO = 1_000_000n;

/** "12.5" -> 12500000n (6 decimals, rounded up so a cap is never exceeded by rounding). Negative numbers are refused. */
export const toMicro = (v) => {
  const s = String(v ?? "").trim();
  if (!/^\d+(\.\d+)?$/.test(s)) throw new TradingError("bad_amount", `Not a USD amount: ${s}`);
  const [w, f = ""] = s.split(".");
  const frac = (f + "000000").slice(0, 6), rest = f.slice(6);
  return BigInt(w) * MICRO + BigInt(frac) + (/[1-9]/.test(rest) ? 1n : 0n);
};
export const fromMicro = (m) => { const neg = m < 0n; const a = neg ? -m : m; return (neg ? "-" : "") + (a / MICRO).toString() + "." + (a % MICRO).toString().padStart(6, "0"); };

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
export class TradingError extends Error {
  constructor(code, message, extra = {}) { super(message); this.name = "TradingError"; this.code = code; this.needsHuman = code === "drawdown_stop"; Object.assign(this, extra); }
}

/** Outcomes that count as a loss. Refunded or expired agreements, and funds that are only locked, are NOT losses. */
export const LOSS_KINDS = ["bond_slashed", "fee_paid_undelivered", "swap_loss", "loss"];
export const GAIN_KINDS = ["gain", "swap_gain", "fee_received"];

/**
 * Loss cap for a trading bot.
 *   maxLossUsd      stop when realised loss in the window reaches this (net of gains in the same window)
 *   maxDrawdownPct  stop when realised loss reaches this share of startEquityUsd
 *   window          "since_start" (default) | "utc_day" | "rolling_24h"
 *   store           { get(k), set(k, v) } to survive restarts (strings); default is memory
 *   onTrip          called once when the stop trips: ({ reason, realisedLossUsd, ledger })
 *   revoke          optional async () => void, called on trip (for example mandates.revoke({ all: true }) with an owner signer)
 *   now             () => ms, for tests
 */
export function createDrawdownGuard(o = {}) {
  const maxLoss = o.maxLossUsd !== undefined ? toMicro(o.maxLossUsd) : null;
  const pct = o.maxDrawdownPct !== undefined ? Number(o.maxDrawdownPct) : null;
  const start = o.startEquityUsd !== undefined ? toMicro(o.startEquityUsd) : null;
  if (maxLoss === null && pct === null) throw new TradingError("bad_config", "Set maxLossUsd or maxDrawdownPct.");
  if (pct !== null && (!(pct > 0 && pct <= 100) || start === null)) throw new TradingError("bad_config", "maxDrawdownPct needs a value in (0, 100] and startEquityUsd.");
  const window = o.window || "since_start", now = o.now || (() => Date.now()), key = o.key || `timotheia:trading-guard:v1:${o.maxLossUsd ?? "-"}:${o.maxDrawdownPct ?? "-"}:${window}`;
  const store = o.store || (() => { const m = new Map(); return { get: async (k) => m.get(k) ?? null, set: async (k, v) => void m.set(k, v) }; })();
  let ledger = [], tripped = false, loadP = null, reason = null, base = 0;
  const doLoad = async () => { try { const raw = await store.get(key); if (raw) { const j = JSON.parse(raw); ledger = (j.ledger || []).map((e) => ({ ...e, micro: BigInt(e.micro) })); tripped = !!j.tripped; reason = j.reason || null; base = Number.isInteger(j.base) && j.base >= 0 && j.base <= ledger.length ? j.base : 0; } } catch { tripped = true; reason = "store_unreadable"; } };
  const load = () => (loadP ??= doLoad());
  const save = async () => { await store.set(key, JSON.stringify({ tripped, reason, base, ledger: ledger.map((e) => ({ ...e, micro: e.micro.toString() })) })); };
  const inWindow = (e) => { const t = now(); if (window === "rolling_24h") return t - e.at < 86_400_000; if (window === "utc_day") return new Date(e.at).toISOString().slice(0, 10) === new Date(t).toISOString().slice(0, 10); return true; };
  const realisedLoss = () => ledger.slice(base).filter(inWindow).reduce((s, e) => s + e.micro, 0n); // loss is positive, gain negative
  const check = () => {
    const loss = realisedLoss();
    if (maxLoss !== null && loss >= maxLoss) return `realised loss ${fromMicro(loss)} USD reached the limit ${fromMicro(maxLoss)} USD`;
    if (pct !== null && loss > 0n && loss * 100_000_000n >= start * BigInt(Math.round(pct * 1e6))) return `realised loss ${fromMicro(loss)} USD reached ${pct}% of ${fromMicro(start)} USD`;
    return null;
  };
  const trip = async (why) => {
    if (tripped) return; tripped = true; reason = why;
    let revokeError = null;
    if (o.revoke) { try { await o.revoke(); } catch (e) { revokeError = String(e?.message || e).slice(0, 200); } }
    try { await save(); } catch { /* the in-memory stop still holds; the caller still gets drawdown_stop */ }
    if (revokeError) reason = why + ` (the mandate revoke failed: ${revokeError})`;
    if (o.onTrip) { try { await o.onTrip({ reason: why, realisedLossUsd: fromMicro(realisedLoss()), ledger: ledger.map((e) => ({ ...e, micro: undefined, usd: fromMicro(e.micro) })) }); } catch {} }
  };
  return {
    get tripped() { return tripped; }, get reason() { return reason; },
    /** Throws TradingError "drawdown_stop" (needsHuman) once the stop has tripped. Call before every deal, open, stream, swap. */
    async preflight(req = {}) {
      await load();
      if (o.capRequestToRemaining && req.usd !== undefined && maxLoss !== null && !tripped) { const left = maxLoss - realisedLoss(); if (toMicro(req.usd) > left) throw new TradingError("exposure_above_limit", `This request (${req.usd} USD) is larger than the loss budget left (${fromMicro(left > 0n ? left : 0n)} USD). Nothing was signed or sent.`, { needsHuman: true }); }
      if (!tripped) { const w = check(); if (w) await trip(w); }
      if (tripped) throw new TradingError("drawdown_stop", `Trading is paused: ${reason}. Nothing was signed or sent. An operator has to review and call reset().`, { fix: { next: "Ask the operator to review the ledger and call guard.reset({ ack: true })." }, request: req });
    },
    /** Record one realised outcome: { kind, usd }. kind in LOSS_KINDS or GAIN_KINDS; refunds and expiries are not recorded. */
    async record({ kind, usd, ref } = {}) {
      await load();
      const isLoss = LOSS_KINDS.includes(kind), isGain = GAIN_KINDS.includes(kind);
      if (!isLoss && !isGain) throw new TradingError("bad_kind", `kind must be one of ${[...LOSS_KINDS, ...GAIN_KINDS].join(", ")}.`);
      const m = toMicro(usd);
      ledger.push({ at: now(), kind, micro: isLoss ? m : -m, ref: ref ?? null });
      const w = check(); if (w) await trip(w); // the stop comes before the write: a failing store cannot skip it
      await save();
    },
    /** Operator review: clears the stop. The ledger is kept (a reset entry is added) and counting restarts after it. Pass authorizeReset(authorization) in the options so that only the operator, not the bot, can call this. With capRequestToRemaining a request larger than the loss budget left is refused too. The guard limits NET realised loss (gains offset losses); it is not a peak-to-trough drawdown. */
    async reset({ ack, authorization } = {}) {
      if (ack !== true) throw new TradingError("ack_required", "reset needs { ack: true } from the operator.");
      if (o.authorizeReset && !(await o.authorizeReset(authorization))) throw new TradingError("reset_not_authorized", "authorizeReset refused this reset.", { needsHuman: true });
      await load(); tripped = false; reason = null; base = ledger.length; ledger.push({ at: now(), kind: "reset", micro: 0n, ref: null }); base = ledger.length; await save();
    },
    async status() { await load(); return { tripped, reason, window, realisedLossUsd: fromMicro(realisedLoss()), entries: ledger.length }; },
  };
}

/** Run fn(guard); the guard is created from the options. Any error from preflight inside fn stops the run. */
export async function withDrawdownStop(o, fn) { const g = createDrawdownGuard(o); return fn(g); }

/** The signed request envelope every owner/agent write uses. signMessage(string) -> signature string (EIP-191 for EVM wallets, base58 or hex per chain). */
export function signedFetch({ baseUrl = DEFAULT_BASE, address, signMessage, fetch: f = globalThis.fetch, client } = {}) {
  if (!address || typeof signMessage !== "function") throw new TradingError("bad_config", "signedFetch needs address and signMessage.");
  return async (method, path, body) => {
    const raw = body === undefined ? "" : JSON.stringify(body), ts = String(Date.now()), host = new URL(baseUrl).host.toLowerCase();
    const digest = hex(await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw)));
    const msg = `Bull API\n${method} ${new URL(baseUrl + path).pathname}\n${ts}\n${digest}\nhost: ${host}`; // the signed text keeps its first line for compatibility with deployed servers
    const res = await f(baseUrl + path, { method, body: raw || undefined, headers: { "content-type": "application/json", "x-timotheia-address": address, "x-timotheia-timestamp": ts, "x-timotheia-host": host, "x-timotheia-signature": await signMessage(msg), ...(client ? { "x-timotheia-client": client } : {}) } });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new TradingError(j?.error?.code || "http_" + res.status, j?.error?.message || `HTTP ${res.status}`, { status: res.status, fix: j?.error?.fix, needsHuman: /^(policy_|blocked_by_mandate)/.test(j?.error?.code || "") });
    return j;
  };
}

/** Mandates client: the owner wallet signs a spend policy for agent wallets; the server checks every plan against it. */
export function mandates({ signedFetch: sf, baseUrl = DEFAULT_BASE, fetch: f = globalThis.fetch } = {}) {
  const get = async (q) => { const r = await f(`${baseUrl}/api/v1/mandates?${q}`); const j = await r.json().catch(() => ({})); if (!r.ok) throw new TradingError(j?.error?.code || "http_" + r.status, j?.error?.message || `HTTP ${r.status}`); return j; };
  const need = () => { if (!sf) throw new TradingError("owner_required", "This needs the owner wallet: pass signedFetch built with the owner's signMessage."); return sf; };
  return {
    create: (policy, { subjects, expiresInHours } = {}) => need()("POST", "/api/v1/mandates", { policy, subjects, ...(expiresInHours ? { expiresInHours } : {}) }),
    list: ({ subject, owner } = {}) => get(subject ? `subject=${encodeURIComponent(subject)}` : `owner=${encodeURIComponent(owner || "")}`),
    status: (subject) => get(`subject=${encodeURIComponent(subject)}`),
    revoke: ({ id, all } = {}) => need()("DELETE", "/api/v1/mandates", all ? { all: true } : { id }),
  };
}

// ---- Toolkit maths: same functions as POST /api/v1/trading/* (parity-tested on shared vectors in tests/trading-kit.cjs). Integer maths only. ----
// Proves arithmetic on the inputs given and that a commitment root matches a reveal (the order is proven when the root was written into the agreement before the window). It does not prove an input is honest.
const enc = new TextEncoder();
export const sha256Hex = async (s) => hex(await globalThis.crypto.subtle.digest("SHA-256", enc.encode(s)));
const badIn = (code, message) => { throw new TradingError(code, message); };
export function canonicalJson(v, depth = 0) {
  if (depth > 64) badIn("bad_json", "Nesting is limited to 64 levels.");
  if (v === null || typeof v !== "object") { if (typeof v === "number" && !Number.isFinite(v)) badIn("bad_json", "Numbers must be finite."); if (v === undefined || typeof v === "function" || typeof v === "symbol" || typeof v === "bigint") badIn("bad_json", "Only strings, numbers, booleans, null, arrays and plain objects can be committed."); return JSON.stringify(v); }
  if (Array.isArray(v)) return "[" + v.map((x) => canonicalJson(x, depth + 1)).join(",") + "]";
  const proto = Object.getPrototypeOf(v); if (proto !== Object.prototype && proto !== null) badIn("bad_json", "Only plain objects can be committed (no Date, Map or Set).");
  return "{" + Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => JSON.stringify(k) + ":" + canonicalJson(v[k], depth + 1)).join(",") + "}";
}
const HEX64 = /^[0-9a-f]{64}$/; export const MAX_LEAVES = 4096;
export const leafHash = (signal) => sha256Hex(canonicalJson(signal));
const pair = (a, b) => (a < b ? sha256Hex(a + b) : sha256Hex(b + a));
async function level(nodes) { const out = []; for (let i = 0; i < nodes.length; i += 2) out.push(i + 1 < nodes.length ? await pair(nodes[i], nodes[i + 1]) : nodes[i]); return out; }
function checkLeaves(l) { if (!Array.isArray(l) || l.length < 1 || l.length > MAX_LEAVES) badIn("bad_leaves", `Give 1 to ${MAX_LEAVES} leaves.`); for (const x of l) if (!HEX64.test(x)) badIn("bad_leaves", "Every leaf is a lowercase 64-character hex sha256."); }
export async function merkleRoot(leaves) { checkLeaves(leaves); let n = [...leaves]; while (n.length > 1) n = await level(n); return n[0]; }
export async function merkleProof(leaves, index) {
  checkLeaves(leaves); if (!Number.isInteger(index) || index < 0 || index >= leaves.length) badIn("bad_index", "index is outside the leaves.");
  const proof = []; let n = [...leaves], i = index;
  while (n.length > 1) { const sib = i % 2 === 0 ? i + 1 : i - 1; if (sib < n.length) proof.push(n[sib]); i = Math.floor(i / 2); n = await level(n); }
  return proof;
}
/** All proofs at once, O(N). */
export async function merkleProofs(leaves) {
  checkLeaves(leaves); const levels = [[...leaves]]; while (levels[levels.length - 1].length > 1) levels.push(await level(levels[levels.length - 1]));
  return leaves.map((_, idx) => { const proof = []; let i = idx; for (let d = 0; d < levels.length - 1; d++) { const n = levels[d], sib = i % 2 === 0 ? i + 1 : i - 1; if (sib < n.length) proof.push(n[sib]); i = Math.floor(i / 2); } return proof; });
}
export async function verifyMerkleProof(root, leaf, proof) {
  if (!HEX64.test(root) || !HEX64.test(leaf) || !Array.isArray(proof) || proof.length > 13 || proof.some((p) => !HEX64.test(p))) return false;
  let h = leaf; for (const p of proof) h = await pair(h, p); return h === root;
}
/** Commit a batch of signals: { root, count, leaves, proofs, termsText }. Put termsText into the agreement terms BEFORE the outcome window; reveal later with a proof. */
export async function commitSignals(signals, { requireNonce = true } = {}) {
  if (!Array.isArray(signals) || signals.length < 1 || signals.length > MAX_LEAVES) badIn("bad_leaves", `signals: a list of 1 to ${MAX_LEAVES} objects.`);
  if (requireNonce) for (const x of signals) if (typeof x?.nonce !== "string" || x.nonce.length < 16) badIn("nonce_required", "Every signal needs a random string nonce of at least 16 characters, otherwise revealed neighbours can be guessed back to the signals still hidden (crypto.randomUUID() works). Pass { requireNonce: false } to skip.");
  const leaves = []; for (const s of signals) leaves.push(await leafHash(s));
  const root = await merkleRoot(leaves), proofs = await merkleProofs(leaves);
  return { root, count: leaves.length, leaves, proofs, termsText: `Signal commitment sha256-merkle root ${root} count ${leaves.length}` };
}
const S = 1_000_000n;
export function dec(v, what, { signed = false } = {}) {
  if (typeof v !== "string" && typeof v !== "number") badIn("bad_number", `${what} must be a decimal string like "12.5".`);
  const s = String(v).trim();
  if (s.length > 40 || !(signed ? /^-?\d+(\.\d{1,6})?$/ : /^\d+(\.\d{1,6})?$/).test(s)) badIn("bad_number", `${what} must be a decimal with at most 6 places${signed ? "" : ", not negative"}.`);
  const neg = s.startsWith("-"), [w, f = ""] = s.replace("-", "").split("."), m = BigInt(w) * S + BigInt((f + "000000").slice(0, 6));
  return neg ? -m : m;
}
const str6 = (m) => { const neg = m < 0n, a = neg ? -m : m; return (neg ? "-" : "") + (a / S).toString() + "." + (a % S).toString().padStart(6, "0"); };
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/;
const msOf = (t, what) => { const n = typeof t === "number" ? t : typeof t === "string" && ISO.test(t) ? Date.parse(t) : NaN; if (!Number.isSafeInteger(n)) badIn("bad_time", `${what} must be an integer unix time in ms or an ISO time with Z or an offset, like 2026-12-01T00:00:00Z.`); return n; };
/** Return in basis points (modified Dietz, truncated toward zero) from { navStart, navEnd, periodStart, periodEnd, flows: [{ t, amount }] }. */
export function recomputeReturn(st) {
  const a = dec(st?.navStart, "navStart"), b = dec(st?.navEnd, "navEnd"), t0 = msOf(st?.periodStart, "periodStart"), t1 = msOf(st?.periodEnd, "periodEnd");
  if (!(t1 > t0)) badIn("bad_period", "periodEnd must be after periodStart.");
  const flows = st?.flows ?? []; if (!Array.isArray(flows) || flows.length > 1000) badIn("bad_flows", "flows must be a list of at most 1000.");
  let net = 0n, wnum = 0n; const T = BigInt(t1 - t0);
  for (const f of flows) { const t = msOf(f?.t, "flow time"), amt = dec(f?.amount, "flow amount", { signed: true }); if (t < t0 || t > t1) badIn("flow_outside_period", "Every flow must lie inside the period."); net += amt; wnum += amt * BigInt(t1 - t); }
  const wsum = wnum / T, denom = a + wsum, gain = b - a - net;
  if (denom <= 0n) badIn("bad_denominator", "navStart plus the weighted flows must be above 0.");
  return { returnBps: Number((gain * 10000n) / denom), method: "modified_dietz", netFlows: str6(net), denominator: str6(denom), gain: str6(gain) };
}
/** Split a performance fee into tiers (one agreement per tier), each reached only if the recomputed return reaches its threshold. */
export function feeLadder(p, returnBps) {
  const max = dec(p?.maxFeeUsd, "maxFeeUsd"), th = p?.thresholdsBps;
  if (returnBps !== undefined && !Number.isInteger(returnBps)) badIn("bad_number", "returnBps must be a whole number (basis points).");
  if (!Array.isArray(th) || th.length < 2 || th.length > 12 || th.some((x) => !Number.isInteger(x)) || th.some((x, i) => i > 0 && x <= th[i - 1])) badIn("bad_thresholds", "thresholdsBps: 2 to 12 whole numbers, strictly rising.");
  const n = BigInt(th.length), each = max / n; let used = 0n;
  const tiers = th.map((x, i) => { const amt = i === th.length - 1 ? max - used : each; used += amt; return { tier: i + 1, thresholdBps: x, amountUsd: str6(amt), reached: returnBps === undefined ? undefined : returnBps >= x }; });
  return { tiers, totalUsd: str6(max), note: "One agreement per tier (arbiter_escrow). The evaluator attests tier i only if the recomputed return reaches its threshold; unattested tiers refund after expiry. Tiers are discrete." };
}
/** Did an executed fill respect the committed limit? */
export function checkFill(fill, limit) {
  const r = [];
  if ((limit?.side !== "buy" && limit?.side !== "sell") || (fill?.side !== "buy" && fill?.side !== "sell")) badIn("bad_side", "side must be exactly buy or sell on both the fill and the limit.");
  if (limit.maxPx === undefined && limit.minPx === undefined && limit.maxQty === undefined && limit.validFrom === undefined && limit.validUntil === undefined) badIn("bad_limit", "The limit has no constraint to check.");
  if ((limit.side === "buy" && limit.minPx !== undefined) || (limit.side === "sell" && limit.maxPx !== undefined)) badIn("bad_limit", limit.side === "buy" ? "A buy limit uses maxPx, not minPx." : "A sell limit uses minPx, not maxPx.");
  if (fill?.side !== limit?.side) r.push("side differs from the limit");
  const px = dec(fill?.px, "px"), qty = dec(fill?.qty, "qty"), ts = msOf(fill?.ts, "ts");
  if (qty === 0n) badIn("bad_number", "qty must be above 0.");
  if (limit?.side === "buy" && limit.maxPx !== undefined && px > dec(limit.maxPx, "maxPx")) r.push("buy price above maxPx");
  if (limit?.side === "sell" && limit.minPx !== undefined && px < dec(limit.minPx, "minPx")) r.push("sell price below minPx");
  if (limit?.maxQty !== undefined && qty > dec(limit.maxQty, "maxQty")) r.push("quantity above maxQty");
  if (limit?.validFrom !== undefined && ts < msOf(limit.validFrom, "validFrom")) r.push("fill before validFrom");
  if (limit?.validUntil !== undefined && ts > msOf(limit.validUntil, "validUntil")) r.push("fill after validUntil");
  return { ok: r.length === 0, reasons: r };
}
/** Trading profile -> the spend policy fields a mandate and settle-plan enforce; venue and drawdown limits stay with the bot (createDrawdownGuard). */
export function profileToPolicy(p) {
  const policy = { version: 1 }, notEnforcedByServer = [];
  const list = (v, what) => { if (v === undefined) return undefined; if (!Array.isArray(v) || v.length < 1 || v.length > 50 || v.some((x) => typeof x !== "string" || !/^[\w.:-]{1,64}$/.test(x.trim()))) badIn("bad_list", `${what} must be a list of 1 to 50 short names (an empty list is refused: leave it out for no restriction).`); return v.map((x) => x.trim()); };
  if (p?.perDealMaxUsd !== undefined) { dec(p.perDealMaxUsd, "perDealMaxUsd"); policy.perDealMaxUsd = String(p.perDealMaxUsd).trim(); }
  if (p?.perDayMaxUsd !== undefined) { dec(p.perDayMaxUsd, "perDayMaxUsd"); policy.perDayMaxUsd = String(p.perDayMaxUsd).trim(); }
  if (p?.maxDealsPerDay !== undefined) { if (!Number.isInteger(p.maxDealsPerDay) || p.maxDealsPerDay < 1) badIn("bad_number", "maxDealsPerDay must be a whole number of at least 1."); policy.maxDealsPerDay = p.maxDealsPerDay; }
  const ch = list(p?.allowedChains, "allowedChains"), as = list(p?.allowedAssets, "allowedAssets"), ve = list(p?.allowedVenues, "allowedVenues");
  if (ch) policy.allowedChains = ch; if (as) policy.allowedAssets = as;
  if (p?.minCounterpartyReputation !== undefined) { const m = p.minCounterpartyReputation, ok = ["minSettledDeals", "minDistinctCounterparties", "minCompletionRatePct"]; if (!m || typeof m !== "object" || Array.isArray(m) || Object.keys(m).some((k) => !ok.includes(k) || typeof m[k] !== "number" || !Number.isFinite(m[k]) || m[k] < 0)) badIn("bad_reputation", `minCounterpartyReputation: numbers for ${ok.join(", ")} only.`); policy.minCounterpartyReputation = m; }
  if (ve) notEnforcedByServer.push("allowedVenues");
  if (p?.maxDrawdownBps !== undefined) { if (!Number.isInteger(p.maxDrawdownBps) || p.maxDrawdownBps < 1 || p.maxDrawdownBps > 10000) badIn("bad_number", "maxDrawdownBps must be a whole number from 1 to 10000."); notEnforcedByServer.push("maxDrawdownBps"); }
  return { policy, notEnforcedByServer, note: notEnforcedByServer.length ? `${notEnforcedByServer.join(", ")} is enforced by the bot itself (createDrawdownGuard in /sdk/timotheia-trading.mjs), not by the server.` : undefined };
}

// ---- Trading journal client: hash-chained record of what your bot committed to, time from the server's clock. Hashes only. ----
/** sha256 of the canonical JSON of any object: the `hash` you append. */
export const hashOf = (obj) => sha256Hex(canonicalJson(obj));
export function journal({ signedFetch: sf, baseUrl = DEFAULT_BASE, fetch: f = globalThis.fetch, wallet } = {}) {
  const w = wallet;
  return {
    /** kinds: signal_commit | order_intent | fill | statement | nav_mark | delivery_ack | evidence | note | decision | observation | promise | delivery | message_digest. agreementId (optional) ties an entry to a deal; clientTs is what the client claimed and is not trusted. Pass expectSeq to make a retry or a race safe (409 if the journal moved). */
    append: ({ kind, hash, expectSeq, clientTs, chain, venue, agreementId }) => { if (!sf) throw new TradingError("owner_required", "Appending is signed by the wallet itself: pass signedFetch."); return sf("POST", `/api/v1/trading/journal/${encodeURIComponent(w)}`, { kind, hash, ...(expectSeq !== undefined ? { expectSeq } : {}), ...(clientTs !== undefined ? { clientTs } : {}), ...(chain ? { chain } : {}), ...(venue ? { venue } : {}), ...(agreementId ? { agreementId } : {}) }); },
    read: async ({ from, limit } = {}) => { const q = new URLSearchParams(); if (from) q.set("from", String(from)); if (limit) q.set("limit", String(limit)); const r = await f(`${baseUrl}/api/v1/trading/journal/${encodeURIComponent(w)}${q.toString() ? "?" + q : ""}`); const j = await r.json().catch(() => ({})); if (!r.ok) throw new TradingError(j?.error?.code || "http_" + r.status, j?.error?.message || `HTTP ${r.status}`); return j; },
  };
}
/** Offline check of consecutive journal entries (do not trust the server's own verdict): hashes recompute, links match, no seq gap, time never goes back. startPrev = the entryHash before the first entry ("0"x64 from seq 1). */
export async function verifyJournal(entries, startPrev) {
  let prev = startPrev, seq, t = 0;
  for (const e of entries) {
    if (seq !== undefined && e.seq !== seq + 1) return { ok: false, brokenAt: e.seq, reason: "gap in seq" };
    if (prev !== undefined && e.prevEntryHash !== prev) return { ok: false, brokenAt: e.seq, reason: "link does not match the previous entry" };
    const calc = await sha256Hex(e.prevEntryHash + canonicalJson({ seq: e.seq, kind: e.kind, hash: e.hash, witnessedAt: e.witnessedAt, clientTs: e.clientTs ?? null, chain: e.chain ?? null, venue: e.venue ?? null, agreementId: e.agreementId ?? null }));
    if (calc !== e.entryHash) return { ok: false, brokenAt: e.seq, reason: "entry hash does not match its content" };
    if (e.witnessedAt < t) return { ok: false, brokenAt: e.seq, reason: "time went backwards" };
    prev = e.entryHash; seq = e.seq; t = e.witnessedAt;
  }
  return { ok: true };
}

// ---- Pure server operations (same inputs always give the same answer): statement chain, high-water-mark fee, evaluator, role starter ----
export function toolkit({ baseUrl = DEFAULT_BASE, fetch: f = globalThis.fetch } = {}) {
  const call = async (op, body) => { const r = await f(`${baseUrl}/api/v1/trading/${op}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); const j = await r.json().catch(() => ({})); if (!r.ok) throw new TradingError(j?.error?.code || "http_" + r.status, j?.error?.message || `HTTP ${r.status}`); return j; };
  return {
    /** statements: [{ navStart, navEnd, periodStart, periodEnd, flows?, prevStatementHash? }] -> chainOk, problems, per-statement hash and return. */
    statementChain: (statements) => call("statement-chain", { statements }),
    hwmFee: ({ feeRateBps, statements, maxFeeUsd }) => call("hwm-fee", { feeRateBps, statements, ...(maxFeeUsd !== undefined ? { maxFeeUsd } : {}) }),
    /** One verdict from statements, ladder, commitment reveals and fills: which tiers to attest. */
    evaluate: (input) => call("evaluate", input),
    /** Agent Duel verdict: { terms: { windowStart, windowEnd, tieBps? }, a: { dealId, funded, statements }, b: { ... } } -> verdict, attestTarget (the loser's deal), card with cardHash. */
    duel: (input) => call("duel", input),
    /** Contest verdict for 2 to 50 entries over one window: ranking, placements to confirm, card hash. You decide what a placement pays. */
    contest: (input) => call("contest", input),
    slippage: (input) => call("slippage", input),
    auction: (input) => call("auction", input),
    /** Brier score of probability forecasts: { forecasts: [{ id, pBps, outcome, baselineBps? }], terms? } -> meanBrierE8, skillBps, passes, card. */
    forecastScore: (input) => call("forecast-score", input),
    /** Forecast contest: { terms?, questions: [{ id, outcome }], entries: [{ id, forecasts: [{ question, pBps }] }] } -> placements, confirm, card. */
    forecastContest: (input) => call("forecast-contest", input),
    /** Perps and memecoin checks (pure maths on attested samples): drawdown, navSharePrice, leverageCap, deltaBand, spreadDepth, concentration. */
    drawdown: (input) => call("drawdown", input),
    navSharePrice: (input) => call("nav-share-price", input),
    leverageCap: (input) => call("leverage-cap", input),
    deltaBand: (input) => call("delta-band", input),
    spreadDepth: (input) => call("spread-depth", input),
    concentration: (input) => call("concentration", input),
    /** More niches (pure maths): hashlock, uptimeShare, bandHitShare, meterProrata, accrual, waterfall, bracketSplit, yieldFloor, xchainAmount. */
    hashlock: (input) => call("hashlock", input),
    uptimeShare: (input) => call("uptime-share", input),
    bandHitShare: (input) => call("band-hit-share", input),
    meterProrata: (input) => call("meter-prorata", input),
    accrual: (input) => call("accrual", input),
    waterfall: (input) => call("waterfall", input),
    bracketSplit: (input) => call("bracket-split", input),
    yieldFloor: (input) => call("yield-floor", input),
    xchainAmount: (input) => call("xchain-amount", input),
    /** role: signal_provider | signal_buyer | strategy_manager | allocator | market_maker | copy_trader */
    start: (role, chain) => call("start", { role, chain }),
  };
}
