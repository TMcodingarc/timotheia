// Standalone plain-JS implementation of the checks in public/spec.md (version 0.1). CC0-1.0. Node only, no network, no dependencies.
// It is written from the spec text and cross-checked against the repository code: tests/conformance.cjs fails when this file and the vectors disagree.
// A third party can read it as a worked example next to the spec, or replace it with their own implementation through an adapter (conformance/adapter.template.mjs).
import { keccak256, keccak256Utf8, recoverAddress } from "./crypto.mjs";
import { typedDataDigest } from "./eip712.mjs";

const low = (x) => String(x ?? "").toLowerCase();

// ---------------------------------------------------------------- spec 6: terms hash, nonce, scheme names
export const x402TermsText = ({ payTo, nonce, resource }) => `x402|${low(payTo)}|${nonce}|${String(resource || "").slice(0, 200)}`;
export const NONCE_RE = /^[A-Za-z0-9_-]{8,64}$/;
export const x402NonceValid = (nonce) => typeof nonce === "string" && NONCE_RE.test(nonce);
export const x402SchemeAccepted = (name) => name === "timotheia-agreement" || name === "bull-agreement";
export { keccak256Utf8 };

// ---------------------------------------------------------------- deal key (the key of a deal in the evaluator registry: keccak256(abi.encode(settlement, chainKey, dealId)))
const pad32 = (h) => String(h).replace(/^0x/, "").padStart(64, "0");
const hex32 = (h) => { if (!/^0x[0-9a-fA-F]{64}$/.test(h)) throw new Error("not a bytes32: " + h); return h.toLowerCase(); };
import { createHash } from "node:crypto";
/** bytes32 id of a wallet or contract: an EVM address is left padded, a 32 byte hex value is kept, anything else (a Solana program id, a name) is the sha256 of its UTF-8 bytes. */
export function agentIdOf(id) {
  const s = String(id);
  if (/^0x[0-9a-fA-F]{40}$/.test(s)) return "0x" + "00".repeat(12) + s.slice(2).toLowerCase();
  if (/^0x[0-9a-fA-F]{64}$/.test(s)) return s.toLowerCase();
  return "0x" + createHash("sha256").update(s, "utf8").digest("hex");
}
export function dealKey({ chainKey, settlement, dealId }) {
  const chainKeyHash = keccak256Utf8(String(chainKey).toLowerCase()), settlementId = agentIdOf(settlement);
  const key = keccak256("0x" + pad32(hex32(settlementId)) + pad32(hex32(chainKeyHash)) + pad32(BigInt(dealId).toString(16)));
  return { chainKeyHash, settlementId, dealKey: key };
}

// ---------------------------------------------------------------- spec 5: receipt
export const RECEIPT_DOMAIN = { name: "Timotheia Receipt", version: "1" };
export const RECEIPT_FIELDS = [["chain", "string"], ["kind", "string"], ["contract", "string"], ["dealId", "string"], ["payer", "string"], ["payee", "string"], ["asset", "string"], ["amount", "string"], ["txHash", "string"], ["releaseType", "string"], ["timestamp", "uint64"]];
export const receiptTypedData = (f) => ({
  domain: { ...RECEIPT_DOMAIN }, types: { TimotheiaReceipt: RECEIPT_FIELDS.map(([name, type]) => ({ name, type })) }, primaryType: "TimotheiaReceipt",
  message: Object.fromEntries(RECEIPT_FIELDS.map(([name]) => [name, String(f[name])])), // every member is carried as a string in the JSON form (the EIP-712 encoder reads timestamp as uint64)
});
export const receiptDigest = (f) => typedDataDigest(receiptTypedData(f));
/** Does `signature` over the raw 32-byte `digest` recover to `signer`? */
export const verifyReceiptSignature = ({ digest, signature, signer }) => { const a = recoverAddress(digest, signature); return a !== null && a === low(signer); };
/** Facts from the logs of one agreement (AgreementCreated and Released or Refunded). Only the log fields named in the spec are read; nothing else is trusted. */
export function receiptFactsFromLogs({ meta, logs, blockTimes }) {
  const created = logs.find((l) => l.name === "AgreementCreated"), end = logs.find((l) => l.name === "Released" || l.name === "Refunded");
  if (!end) return { ok: false, code: "not_settled" };
  if (!created) return { ok: false, code: "incomplete" };
  const facts = {
    chain: meta.chain, kind: "agreement", contract: low(meta.contract), dealId: String(meta.dealId), payer: low(created.args.payer), payee: low(created.args.payee), asset: low(created.args.asset),
    amount: String(end.args.amount), txHash: low(end.txHash), releaseType: end.name === "Released" ? "release" : "refund", timestamp: Number(blockTimes[String(end.blockNumber)]),
  };
  return { ok: true, facts, digest: receiptDigest(facts) };
}

// ---------------------------------------------------------------- spec 2 to 4: conditions and lifecycle
// Conditions the suite can check without a chain: time_after, attest, unless, veto, quorum. (Call conditions and deal_settled read other contracts and are not covered.)
export function runLifecycle(sc) {
  const A = { status: "open", expiry: sc.expiryAfter, conds: sc.conditions.map((c) => ({ ...c })), attested: {}, attestedAt: {}, objected: {}, votes: {}, voted: {} };
  const met = (i, now) => {
    const c = A.conds[i];
    switch (c.type) {
      case "time_after": return now >= c.at;
      case "attest": return !!A.attested[i];
      case "unless": return now >= c.at && !A.objected[i];
      case "quorum": return (A.votes[i] || 0) >= c.k;
      case "veto": { const at = A.attestedAt[c.attestIndex]; return at !== undefined && now >= at + c.afterSeconds && !A.objected[i]; }
      default: return false;
    }
  };
  const live = (now) => A.status === "open" && now <= A.expiry;
  const out = [];
  for (const s of sc.steps) {
    const now = s.t, c = A.conds[s.index ?? 0]; let ok = true, paid = null;
    const need = (cond) => { if (!cond) ok = false; };
    if (s.op === "attest") { need(live(now) && c && c.type === "attest" && s.by === c.by); if (ok) { A.attested[s.index] = true; A.attestedAt[s.index] ??= now; } }
    else if (s.op === "object") {
      need(live(now) && c && (c.type === "unless" || c.type === "veto") && s.by === c.by);
      if (ok && c.type === "unless") need(now < c.at);
      if (ok && c.type === "veto") { const at = A.attestedAt[c.attestIndex]; need(at !== undefined && now < at + c.afterSeconds); }
      if (ok) A.objected[s.index] = true;
    } else if (s.op === "vote") {
      need(live(now) && c && c.type === "quorum" && c.by.includes(s.by) && !(A.voted[s.index] || {})[s.by]);
      if (ok) { (A.voted[s.index] ||= {})[s.by] = true; A.votes[s.index] = (A.votes[s.index] || 0) + 1; }
    } else if (s.op === "release") {
      need(live(now) && A.conds.every((_, i) => met(i, now)));
      if (ok) { A.status = "released"; paid = { to: "payee", amount: sc.amount }; }
    } else if (s.op === "refund") {
      need(A.status === "open" && now > A.expiry);
      if (ok) { A.status = "refunded"; paid = { to: "payer", amount: sc.amount }; }
    } else ok = false;
    out.push({ ok, status: A.status, paid });
  }
  return out;
}

// ---------------------------------------------------------------- spec 2: the protocol fee
/** The current protocol fee is 0%: only network gas is paid, on every chain and route. */
export const protocolFee = ({ valueUsd }) => ({ swapBps: 0, swapFeeUsd: 0, agreementFeeUsd: 0, valueUsd });

// ---------------------------------------------------------------- spec 6: verification of an x402 payment (reads the chain, never the client)
const MAX_WINDOW = 7 * 86400, DEFAULT_WINDOW = 3600, MIN_WINDOW = 120, QUOTE_SLACK = 3600, MIN_GRACE = 86400;
const STATUS = ["none", "open", "released", "refunded"];
/** input: { now, supportedNetworks[], body, chain: { agreement, conditions, objected } | null (null = the chain could not be read), usedNonces: [{ payTo, nonce, agreementId }] } */
export function x402Verify({ now, supportedNetworks, body, chain, usedNonces }) {
  const no = (invalidReason, payer) => ({ isValid: false, invalidReason, ...(payer ? { payer } : {}) });
  const pp = body?.paymentPayload, rq = body?.paymentRequirements || pp?.accepted || {};
  if (Number(body?.x402Version ?? pp?.x402Version) !== 2) return no("invalid_x402_version");
  if (!x402SchemeAccepted(rq.scheme) || !x402SchemeAccepted(pp?.accepted?.scheme) || rq.scheme !== pp?.accepted?.scheme) return no("unsupported_scheme");
  if (!supportedNetworks.includes(rq.network)) return no("invalid_network");
  const ac = pp?.accepted || {};
  if (low(ac.payTo) !== low(rq.payTo) || low(ac.asset) !== low(rq.asset) || String(ac.amount) !== String(rq.amount) || String(ac.extra?.nonce) !== String(rq.extra?.nonce) || low(ac.extra?.arbiter) !== low(rq.extra?.arbiter)) return no("invalid_bull_accepted_mismatch");
  const nonce = String(rq.extra?.nonce ?? ""), arbiter = low(rq.extra?.arbiter);
  if (!NONCE_RE.test(nonce)) return no("invalid_bull_nonce");
  if (!/^0x[0-9a-f]{40}$/.test(arbiter)) return no("invalid_bull_arbiter");
  if (!/^[0-9]{1,30}$/.test(String(rq.amount))) return no("invalid_bull_agreement_amount");
  const idRaw = String(pp?.payload?.agreementId ?? "");
  if (!/^\d{1,12}$/.test(idRaw)) return no("invalid_bull_agreement_payload");
  if (!chain) return no("invalid_transaction_state");
  const a = chain.agreement, cs = chain.conditions, status = STATUS[Number(a?.status ?? 0)];
  if (!a || status === "none") return no("invalid_bull_agreement_not_found");
  const payer = a.payer;
  if (status === "refunded") return no("invalid_bull_agreement_refunded", payer);
  if (status !== "open" && status !== "released") return no("invalid_bull_agreement_status", payer);
  if (low(a.payee) !== low(rq.payTo)) return no("invalid_bull_agreement_recipient_mismatch", payer);
  if (low(a.asset) !== low(rq.asset)) return no("invalid_bull_agreement_asset_mismatch", payer);
  if (BigInt(a.amount) < BigInt(String(rq.amount))) return no("invalid_bull_agreement_insufficient_amount", payer);
  if (low(a.termsHash) !== keccak256Utf8(x402TermsText({ payTo: rq.payTo, nonce, resource: rq.extra?.resource }))) return no("invalid_bull_agreement_not_bound", payer);
  if (arbiter === low(payer) || arbiter === low(a.payee)) return no("invalid_bull_arbiter", payer);
  if (cs.length !== 1 || Number(cs[0].kind) !== 5) return no("invalid_bull_agreement_conditions", payer);
  if (low(cs[0].target) !== arbiter) return no("invalid_bull_agreement_conditions", payer);
  const ends = Number(cs[0].value), maxWin = Math.min(Number(rq.extra?.maxWindowSeconds) || MAX_WINDOW, MAX_WINDOW), offered = Math.max(MIN_WINDOW, Number(rq.extra?.windowSeconds) || DEFAULT_WINDOW);
  if (status === "open" && ends > now + Math.min(offered, maxWin) + QUOTE_SLACK) return no("invalid_bull_agreement_window_too_long", payer);
  if (Number(a.expiry) < ends + MIN_GRACE) return no("invalid_bull_agreement_expiry_too_short", payer);
  if (status === "open" && Number(a.expiry) < now + Number(rq.maxTimeoutSeconds || 0)) return no("invalid_bull_agreement_expiry_too_short", payer);
  if (status === "open" && chain.objected) return no("invalid_bull_agreement_objected", payer);
  const used = (usedNonces || []).find((u) => low(u.payTo) === low(rq.payTo) && u.nonce === nonce);
  if (used && String(used.agreementId) !== idRaw) return no("invalid_bull_nonce_used", payer);
  return { isValid: true, payer, agreementId: idRaw, releasableAt: ends, released: status === "released" };
}
