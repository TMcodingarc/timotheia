// Template parameters to agreement bodies. Mirrors lib/templates.ts toAgreement and milestoneParts and the multi-agreement templates of app/api/v1/templates/route.ts.
// tests/sim-parity.cjs compares toAgreement and milestoneParts against the real functions over a case matrix.
import { SimError } from "./util.mjs";

export function milestoneParts(total, n) {
  const totalMicro = Math.round(total * 1e6), each = Math.floor(totalMicro / n);
  if (each < 1) return null;
  const micro = Array.from({ length: n }, (_, i) => (i === 0 ? each + (totalMicro - each * n) : each));
  return micro.map((m) => (m / 1e6).toFixed(6).replace(/\.?0+$/, ""));
}
const bad = (m) => { throw new SimError("bad_request", m); };

export function toAgreement(t, p) {
  const base = { payer: p.payer, payee: p.payee, asset: p.asset, amount: p.amount, expiryHours: p.expiryHours, terms: p.terms, ref: p.ref };
  const third = (w) => {
    const x = String(w ?? "").toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(x) && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(String(w ?? ""))) bad("arbiter must be a wallet address.");
    if (x === "0x0000000000000000000000000000000000000000") bad("arbiter must be a wallet address.");
    if (x === String(p.payer).toLowerCase() || x === String(p.payee).toLowerCase()) bad("arbiter must be a third wallet, not the payer or the payee.");
  };
  if (["arbiter_escrow", "confirmed_with_cooling", "performance_bond", "two_of_three"].includes(t)) third(p.arbiter);
  if (t === "panel" && Array.isArray(p.arbiters)) for (const w of p.arbiters) third(w);
  if (t === "scheduled_payment" && !(Number(p.afterHours) > 0)) bad("afterHours must be a number above 0 (hours from now until the payment unlocks).");
  if (t === "panel") {
    const k = Number(p.k), n = Array.isArray(p.arbiters) ? p.arbiters.length : 0;
    if (!Number.isInteger(k) || k < 1 || (n > 0 && k > n)) bad(`k must be a whole number from 1 to ${n || "the number of arbiters"} (how many arbiters must vote).`);
  }
  for (const k of ["windowHours", "expiryHours", "stepHours"]) if (p[k] !== undefined && p[k] !== null && p[k] !== "" && Number(p[k]) === 0) bad(`${k} must be above 0 (leave it out for the default).`);
  for (const k of ["windowHours", "afterHours", "expiryHours", "stepHours"]) if (p[k] !== undefined && p[k] !== "" && !(Number(p[k]) >= 0)) bad(`${k} must be a number of hours, 0 or more.`);
  const late = t === "scheduled_payment" ? "afterHours" : t === "optimistic" || t === "confirmed_with_cooling" ? "windowHours" : "";
  if (late && Number(p[late]) > 8736) bad(`${late} must be at most 8736: the payment needs 24 hours after it before the 8760-hour expiry limit.`);
  switch (t) {
    case "arbiter_escrow": return { ...base, conditions: [{ type: "attest", by: p.arbiter }] };
    case "optimistic": { const win = Number(p.windowHours) || 24; return { ...base, expiryHours: Math.max(Number(p.expiryHours) || 72, win + 24), conditions: [{ type: "unless", by: p.payer, afterHours: win }] }; }
    case "panel": return { ...base, conditions: [{ type: "quorum", by: p.arbiters, k: Number(p.k) }] };
    case "two_of_three": return { ...base, conditions: [{ type: "quorum", by: [p.payer, p.payee, p.arbiter], k: 2 }] };
    case "scheduled_payment": return { ...base, expiryHours: Math.max(Number(p.expiryHours) || 72, Number(p.afterHours) + 24), conditions: [{ type: "time_after", afterHours: Number(p.afterHours) }] };
    case "confirmed_with_cooling": { const win = Number(p.windowHours) || 24; return { ...base, expiryHours: Math.max(Number(p.expiryHours) || 72, win + 24), conditions: [{ type: "attest", by: p.arbiter }, { type: "veto", by: p.payer, afterHours: win, attestIndex: 0 }] }; }
    case "after_deal": return { ...base, conditions: [{ type: "deal_settled", dealId: String(p.dealId) }] };
    case "performance_bond": return { ...base, conditions: [{ type: "attest", by: p.arbiter }] };
    case "balance_trigger": return { ...base, conditions: [{ type: "token_balance_gte", token: p.token, holder: p.holder, min: p.min }] };
    case "price_trigger": { if (p.op !== "gte" && p.op !== "lte") bad('op must be "gte" or "lte".'); return { ...base, conditions: [{ type: p.op === "lte" ? "call_lte" : "call_gte", target: p.target, data: p.data, value: String(p.value) }] }; }
    default: bad("Unknown template.");
  }
}

const amt = (micro) => (micro / 1e6).toFixed(6).replace(/\.?0+$/, "");
/** The agreement bodies of the templates that open several agreements (milestones, recurring_payment, split_payment). null for the others. */
export function multiBodies(name, b) {
  if (name === "recurring_payment") {
    const n = Number(b.payments), every = b.everyHours === undefined || b.everyHours === null || b.everyHours === "" ? 168 : Number(b.everyHours), per = Number(b.amount);
    if (!(Number.isInteger(n) && n >= 2 && n <= 12)) bad("payments must be a whole number from 2 to 12.");
    if (!(every >= 1) || !isFinite(every) || every > 24 * 365) bad("everyHours must be at least 1 and at most one year.");
    if (!(per > 0)) bad("amount must be above 0.");
    const out = [];
    for (let i = 1; i <= n; i++) out.push({ payer: b.payer, payee: b.payee, asset: b.asset, amount: String(b.amount).trim(), expiryHours: Math.max(Number(b.expiryHours) || 0, i * every + 24), terms: `${b.terms ? b.terms + " - " : ""}Payment ${i} of ${n}`, ref: b.ref, conditions: [{ type: "time_after", afterHours: i * every }] });
    return { label: "payment", bodies: out };
  }
  if (name === "split_payment") {
    const payees = Array.isArray(b.payees) ? b.payees.map((x) => String(x).trim()) : [];
    const shares = Array.isArray(b.shares) ? b.shares.map((x) => Number(x)) : [];
    if (payees.length < 2 || payees.length > 10) bad("payees must list 2 to 10 wallets.");
    if (shares.length !== payees.length || shares.some((x) => !(x > 0) || !isFinite(x))) bad("shares must be one positive number per payee.");
    if (new Set(payees.map((x) => x.toLowerCase())).size !== payees.length) bad("payees must be different wallets.");
    const total = Number(b.amount);
    if (!(total > 0)) bad("amount must be above 0.");
    const arbiter = String(b.arbiter ?? "").trim(), after = Number(b.afterHours) || 0;
    if (arbiter && after > 0) bad("Give either arbiter or afterHours, not both: a split has one release condition.");
    if (!arbiter && after > 8736) bad("afterHours must be at most 8736: the shares need 24 hours after unlocking before the 8760-hour expiry limit.");
    if (!arbiter && !(after > 0)) bad("Give an arbiter (confirms the release) or afterHours above 0 (unlocks at a set time).");
    if (arbiter && [b.payer, ...payees].some((w) => String(w ?? "").toLowerCase() === arbiter.toLowerCase())) bad("arbiter must be a third wallet, not the payer or a payee.");
    const sum = shares.reduce((a, c) => a + c, 0), totalMicro = Math.round(total * 1e6);
    const micro = shares.map((s) => Math.floor((totalMicro * s) / sum));
    micro[0] += totalMicro - micro.reduce((a, c) => a + c, 0);
    if (micro.some((m) => m < 1)) bad("A share is too small: it rounds to zero.");
    const expiryHours = Math.max(Number(b.expiryHours) || 72, arbiter ? 0 : after + 24);
    return { label: "share", bodies: payees.map((p, i) => ({ payer: b.payer, payee: p, asset: b.asset, amount: amt(micro[i]), expiryHours, terms: `${b.terms ? b.terms + " - " : ""}Share ${i + 1} of ${payees.length}`, ref: b.ref, conditions: arbiter ? [{ type: "attest", by: arbiter }] : [{ type: "time_after", afterHours: after }] })) };
  }
  if (name === "milestones") {
    const n = Number(b.milestones);
    if (!(n >= 2 && n <= 8) || !Number.isInteger(n)) bad("milestones must be a whole number from 2 to 8.");
    for (const k of ["stepHours", "expiryHours"]) if (b[k] !== undefined && b[k] !== "" && !(Number(b[k]) >= 0)) bad(`${k} must be a number of hours, 0 or more.`);
    if ([b.payer, b.payee].some((w) => String(w ?? "").toLowerCase() === String(b.arbiter ?? "").toLowerCase())) bad("arbiter must be a third wallet, not the payer or the payee.");
    const total = Number(b.amount);
    if (!(total > 0)) bad("amount must be above 0.");
    const parts0 = milestoneParts(total, n);
    if (!parts0) bad("A milestone is too small: the amount divided by milestones rounds to zero.");
    const stepH = Number(b.stepHours) || 168, base = Number(b.expiryHours) || 72;
    const out = [];
    for (let i = 1; i <= n; i++) out.push({ payer: b.payer, payee: b.payee, asset: b.asset, amount: parts0[i - 1], expiryHours: Math.max(base, stepH * i), terms: `${b.terms ? b.terms + " - " : ""}Milestone ${i} of ${n}`, ref: b.ref, conditions: [{ type: "attest", by: b.arbiter }] });
    return { label: "milestone", bodies: out };
  }
  return null;
}
