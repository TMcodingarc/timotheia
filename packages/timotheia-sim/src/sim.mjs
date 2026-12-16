// The Timotheia simulator core: a deterministic, in-memory model of the Timotheia layer. No network, no chain, no real funds.
// All state is plain JSON (amounts are decimal strings of raw units), so a sandbox account can be stored in a KV and restored (snapshot / restore).
// Chain rules (conditions, expiry, veto windows, streams, fees) are modelled on contracts/BullAgreement.sol, contracts/BullStream.sol and lib/fees.ts.
import registry from "../data/registry.mjs";
import { feeBpsFor, discountedBps, lockFeeUsd, chargedBps, chargedLockFeeUsd } from "./fees.mjs";
import { SimError, sha, ZERO, DEAD, isEvm, isSol, familyOfAddress, walletFor, wkey, sameWallet, strictUnits, formatUnits, rngNext } from "./util.mjs";
import { toAgreement, multiBodies } from "./templates.mjs";

export const START_TIME = 1_790_000_000; // 2026-09-21, fixed so every run starts from the same clock
const MAX_HOURS = 8760, STREAM_MAX_SECS = 3650 * 86400, QUOTE_TTL = 3600;
export const SANDBOX_PRICES = { ETH: 3000, SOL: 150, HYPE: 40, USDC: 1 }; // simulated gas-coin prices in USD: constants of the sandbox, not market data
const UNIQUE = new Set(["create", "createStream"]), ANYONE = new Set(["release", "refund", "withdrawStream"]);
const KIND = { time_after: 0, attest: 1, call_gte: 2, call_lte: 3, deal_settled: 4, unless: 5, quorum: 6, veto: 9 };
const KIND_NAME = Object.fromEntries(Object.entries(KIND).map(([k, v]) => [v, k]));

export const chains = () => registry.chains;
export const chainByKey = (k) => registry.chains.find((c) => c.key === String(k || "").trim().toLowerCase()) || null;

export class Sim {
  constructor(o = {}) {
    this.autoAgents = o.agents !== false; this.keeperOn = !!o.keeper;
    if (o.state) { this.s = JSON.parse(JSON.stringify(o.state)); return; }
    const seed = o.seed === undefined ? 1 : o.seed;
    this.s = { v: 1, seed: String(seed), rng: parseInt(sha("rng" + seed).slice(0, 8), 16) >>> 0, now: o.startTime ?? START_TIME, start: o.startTime ?? START_TIME,
      n: { op: 0, tx: 0, rfq: 0, quote: 0, agr: {}, stream: {}, deal: {} }, bal: {}, approved: {}, treasury: {}, agreements: {}, streams: {}, deals: {}, rfqs: {}, quotes: {}, ops: {}, agents: {}, prices: {}, bull: {}, log: [] };
  }
  snapshot() { return JSON.parse(JSON.stringify(this.s)); }
  get now() { return this.s.now; }

  // ---- chains, wallets, balances ----
  chain(k) { const c = chainByKey(k || registry.chains.find((x) => x.isDefault)?.key); if (!c) throw new SimError("bad_request", `chain must be one of: ${registry.chains.map((x) => x.key).join(", ")}.`); return c; }
  wallet(name, chain) { const c = this.chain(chain); return walletFor(this.s.seed, name, c.family === "solana" ? "solana" : "evm"); }
  #bk(chain, w, asset) { return `${chain}|${wkey(w)}|${asset}`; }
  balanceRaw(chain, w, asset = "stable") { return BigInt(this.s.bal[this.#bk(chain, w, asset)] || "0"); }
  #credit(chain, w, asset, raw) { const k = this.#bk(chain, w, asset); this.s.bal[k] = (BigInt(this.s.bal[k] || "0") + BigInt(raw)).toString(); }
  #debit(chain, w, asset, raw, what = "balance") {
    const k = this.#bk(chain, w, asset), have = BigInt(this.s.bal[k] || "0");
    if (have < BigInt(raw)) throw new SimError("insufficient_funds", `The wallet has ${this.#fmt(chain, asset, have)} ${this.#sym(chain, asset)}, needs ${this.#fmt(chain, asset, raw)}.`, 400, { action: "fund_wallet", next: `Call the faucet: POST /api/v1/sandbox/faucet {"wallet":"${w}","chain":"${chain}"}. Simulated funds only.`, endpoint: { method: "POST", path: "/api/v1/sandbox/faucet" }, retryable: false });
    this.s.bal[k] = (have - BigInt(raw)).toString();
  }
  #treasury(chain, asset, raw) { const t = (this.s.treasury[chain] ||= {}); t[asset] = (BigInt(t[asset] || "0") + BigInt(raw)).toString(); }
  assetInfo(chain, asset) {
    const c = typeof chain === "string" ? this.chain(chain) : chain;
    if (asset === "native") return { id: "native", symbol: c.gas, decimals: c.gasDecimals };
    if (asset === "stable") return { id: "stable", symbol: c.stable, decimals: c.stableDecimals };
    return { id: asset, symbol: "TOKEN", decimals: this.s.tokens?.[asset]?.decimals ?? (c.family === "solana" ? 6 : 18) };
  }
  #sym(chain, asset) { return this.assetInfo(chain, asset).symbol; }
  #fmt(chain, asset, raw) { return formatUnits(raw, this.assetInfo(chain, asset).decimals); }
  balance(wallet, chain, asset = "stable") { const c = this.chain(chain), a = this.resolveAsset(c, asset, true); return formatUnits(this.balanceRaw(c.key, wallet, a.id), a.decimals); }
  balances(wallet, chain) {
    const c = this.chain(chain), st = this.balance(wallet, c.key, "stable"), gas = this.balance(wallet, c.key, "native"), out = { chain: c.key, wallet, stable: st, stableSymbol: c.stable, gas, gasSymbol: c.gas };
    out[c.gas.toLowerCase()] = gas; out[c.stable.toLowerCase()] = st; // by symbol too; where both coins share a symbol (Arc: USDC) the stablecoin wins, `gas` stays exact
    return out;
  }
  /** Simulated funds for a wallet: `amount` of the chain's stablecoin and `gas` of its gas coin (or `asset` = a token address, minted on the spot with 18 decimals, 6 on Solana). */
  faucet({ wallet, chain, amount = "1000", gas = "1", asset } = {}) {
    const c = this.chain(chain);
    if (familyOfAddress(wallet) !== (c.family === "solana" ? "solana" : "evm")) throw new SimError("bad_request", `wallet must be a ${c.family === "solana" ? "Solana" : "EVM"} address for ${c.name}.`);
    if (asset && asset !== "stable" && asset !== "native") {
      const id = c.family === "solana" ? String(asset) : String(asset).toLowerCase();
      if (c.family !== "solana" && !isEvm(id)) throw new SimError("bad_request", "asset must be a token address.");
      (this.s.tokens ||= {})[id] ??= { decimals: c.family === "solana" ? 6 : 18 };
      const raw = strictUnits(amount, this.s.tokens[id].decimals); if (raw === null) throw new SimError("bad_request", "amount must be a plain decimal number.");
      this.#credit(c.key, wallet, id, raw);
    } else {
      const sr = strictUnits(amount, c.stableDecimals), gr = strictUnits(gas, c.gasDecimals);
      if (sr === null || gr === null) throw new SimError("bad_request", "amount and gas must be plain decimal numbers.");
      if (sr > 10n ** BigInt(c.stableDecimals + 7) || gr > 10n ** BigInt(c.gasDecimals + 3)) throw new SimError("bad_request", "The faucet gives at most 10,000,000 of the stablecoin and 1,000 of the gas coin per call.");
      this.#credit(c.key, wallet, "stable", sr); this.#credit(c.key, wallet, "native", gr);
    }
    return { sandbox: true, wallet, chain: c.key, balances: this.balances(wallet, c.key) };
  }
  setPrice(asset, usd) { this.s.prices[String(asset).toLowerCase()] = Number(usd); return this; }
  setBullHoldings(wallet, usd) { this.s.bull[wkey(wallet)] = Number(usd); return this; }
  /** USD price of the chain's gas coin: the sandbox constants (ETH, SOL, HYPE, USDC) or a price you set with setPrice(symbol, usd). A gas coin with no price is REFUSED like the live API does (price_unavailable): a made-up 1 would mis-price every fee on a new chain. */
  nativeUsd(chain) {
    const c = this.chain(chain), p = SANDBOX_PRICES[c.gas] ?? this.s.prices?.[String(c.gas).toLowerCase()];
    if (!(p > 0)) throw new SimError("price_unavailable", `The sandbox has no USD price for ${c.gas}, the gas coin of ${c.name}.`, 503, { action: "set_price", next: `Set one: sim.setPrice("${c.gas}", usd).` });
    return p;
  }
  resolveAsset(c, input, lenient = false) {
    const a = String(input ?? "").trim(), low = a.toLowerCase();
    const stableNames = [c.asset, c.stable.toLowerCase()];
    if (!a) return c.nativePayable ? this.assetInfo(c, "native") : this.assetInfo(c, "stable");
    if (low === "eth" || low === "native" || (low === c.gas.toLowerCase() && !stableNames.includes(low))) {
      if (!c.nativePayable && !lenient) throw new SimError("bad_request", `${c.name} pays in ${c.stable} (asset: "${c.asset}" or a token address), not in the native coin.`);
      return this.assetInfo(c, "native");
    }
    if (low === "stable") return this.assetInfo(c, "stable");
    if (stableNames.includes(low) || (low === "usdc" && c.asset === "usdc")) return this.assetInfo(c, "stable");
    if (low === "usdg" || low === "usdc") throw new SimError("bad_request", `${c.name} pays in ${c.stable}: use asset "${c.asset}".`);
    const id = c.family === "solana" ? a : low;
    if ((c.family === "solana" ? !isSol(a) : !isEvm(a))) throw new SimError("bad_request", `asset must be ${c.nativePayable ? '"eth", ' : ""}"${c.asset}" or a token ${c.family === "solana" ? "mint" : "address"}.`);
    if (!this.s.tokens?.[id]) throw new SimError("bad_request", `asset is not a token known to the sandbox on ${c.name}. Mint it first with the faucet (asset: the token address) and set its price.`);
    return this.assetInfo(c, id);
  }
  usdOf(c, asset, raw) {
    const a = this.assetInfo(c, asset), human = Number(formatUnits(raw, a.decimals));
    if (asset === "stable") return human;
    if (asset === "native") return human * this.nativeUsd(c.key);
    const p = this.s.prices[asset];
    if (!(p > 0)) throw new SimError("bad_request", "This token has no price in the sandbox, so the fee cannot be set. Use the stablecoin, the native coin or a token with a price (setPrice).");
    return human * p;
  }
  #feeNative(c, usd) { const f = chargedLockFeeUsd(usd), p = this.nativeUsd(c.key); return { feeUsd: f, raw: BigInt(Math.round((f / p) * 1e9)) * 10n ** BigInt(c.gasDecimals - 9) }; }
  contract(chain, role) { return role === "treasury" ? "0x" + sha(`${this.s.seed}|treasury`).slice(0, 40) : (this.chain(chain).family === "solana" ? sha(`${this.s.seed}|${chain}|${role}`).slice(0, 32) : "0x" + sha(`${this.s.seed}|${chain}|${role}`).slice(0, 40)); }

  // ---- clock ----
  advance(seconds) {
    const n = Number(seconds); if (!Number.isFinite(n) || n < 0 || n > 10 * 365 * 86400) throw new SimError("bad_request", "seconds must be a number from 0 to 315360000 (ten years).");
    this.s.now += Math.floor(n); this.#after(); return this.s.now;
  }
  setTime(t) { if (!(t >= this.s.now)) throw new SimError("bad_request", "The clock never goes back."); this.s.now = Math.floor(t); this.#after(); return this.s.now; }
  #after() { if (this.autoAgents) this.runAgents(); if (this.keeperOn) this.keeper(); }

  // ---- ops and transactions ----
  #op(kind, chain, from, params, value = "0", ttl = QUOTE_TTL * 100) {
    const unique = UNIQUE.has(kind) ? ++this.s.n.op : 0;
    const data = "0x" + sha(`${this.s.seed}|op|${kind}|${chain}|${wkey(from)}|${JSON.stringify(params)}|${unique}`);
    this.s.ops[data] ??= { kind, chain, from: wkey(from), params, value: String(value), expires: this.s.now + ttl, done: false };
    return data;
  }
  #tx(chain, from, to, kind, params, value = "0", fn = kind, ttl) {
    const c = this.chain(chain);
    return { from, to, value: String(value), data: this.#op(kind, c.key, from, params, value, ttl), ...(c.id ? { chainId: c.id } : {}), fn };
  }
  /** Sends a transaction returned by the simulator, as `from`. Pass the `transaction` of a step. Returns { transactionHash, status, events }. */
  send(tx) {
    tx = tx?.transaction || tx;
    const op = this.s.ops[tx?.data];
    if (!op) throw new SimError("reverted", "The sandbox does not know this transaction. Send only transactions that a sandbox call returned.", 400, { action: "refetch", next: "Ask the sandbox for the transaction again (GET the agreement or stream, or repeat the create call).", retryable: false });
    if (op.done) throw new SimError("reverted", "This transaction was already sent.", 400);
    if (!ANYONE.has(op.kind) && wkey(tx.from) !== op.from) throw new SimError("reverted", "This transaction must be sent from " + op.from + ".", 400, { action: "use_wallet", next: "Send it from the wallet the sandbox named in `from`.", retryable: false });
    if (tx.value !== undefined && String(tx.value) !== op.value) throw new SimError("reverted", "WrongAmount: the transaction carries a different native value than the quote.", 400);
    if (op.kind !== "approve" && op.expires < this.s.now && ["create", "createStream"].includes(op.kind)) throw new SimError("reverted", "BadQuote: the quote has expired.", 400, { action: "refetch", next: "Create the agreement or stream again and send the new transaction.", retryable: true });
    const events = this.#run(op);
    if (UNIQUE.has(op.kind)) op.done = true; // creates and approvals are one-shot; an action op (attest, release, withdraw) is guarded by the state it acts on
    const hash = "0x" + sha(`${this.s.seed}|tx|${++this.s.n.tx}`);
    this.s.log.push({ t: this.s.now, tx: hash, kind: op.kind, chain: op.chain }); if (this.s.log.length > 500) this.s.log.shift();
    if (this.autoAgents) this.runAgents();
    if (this.keeperOn) this.keeper();
    return { sandbox: true, transactionHash: hash, status: "success", chain: op.chain, events };
  }
  #run(op) {
    const P = op.params, k = op.chain, f = this[`_do_${op.kind}`];
    if (!f) throw new SimError("reverted", `Unknown operation ${op.kind}.`);
    return f.call(this, op, P, k);
  }
  _do_approve(op, P, k) { const key = `${k}|${op.from}|${P.asset}`; this.s.approved[key] = (BigInt(this.s.approved[key] || "0") + BigInt(P.amount)).toString(); op.keep = false; return [{ name: "Approval", args: { owner: op.from, asset: P.asset, amount: P.amount } }]; }
  #spendApproval(k, from, asset, amount) {
    const key = `${k}|${wkey(from)}|${asset}`, have = BigInt(this.s.approved[key] || "0");
    if (have < BigInt(amount)) throw new SimError("reverted", "ERC20: insufficient allowance. Send the approve step first.", 400, { action: "send_step", next: "Send the approve step before the create step.", retryable: false });
    this.s.approved[key] = (have - BigInt(amount)).toString();
  }

  // ---- conditions ----
  #parseConditions(c, list, payer, payee, expiry, now) {
    if (!Array.isArray(list) || !list.length || list.length > 8) throw new SimError("bad_request", "Send 1 to 8 conditions.");
    const A = (v) => String(v ?? "").trim(), valid = (w) => (c.family === "solana" ? isSol(w) : isEvm(w));
    const dead = (w) => w.toLowerCase() === ZERO || w.toLowerCase() === DEAD;
    const out = [];
    for (const x of list) {
      const t = A(x?.type);
      if (t === "time_after") {
        if (!(Number(x.at) > 0) && !(Number(x.afterHours) >= 0)) throw new SimError("bad_request", "time_after needs at (unix seconds) or afterHours (0 or more).");
        out.push({ kind: KIND.time_after, target: null, data: null, value: String(Number(x.at) > 0 ? Math.floor(Number(x.at)) : now + Math.round(Number(x.afterHours) * 3600)) });
      } else if (t === "attest") {
        if (x.k !== undefined || x.voters !== undefined) throw new SimError("bad_request", 'attest takes one wallet (by) and has no k or voters. For several confirmers use a quorum condition ({type:"quorum", by:[...], k}).');
        if (!valid(A(x.by)) || dead(A(x.by))) throw new SimError("bad_request", "attest needs by: a wallet that can confirm (not the zero or burn address).");
        if (sameWallet(A(x.by), payee)) throw new SimError("bad_request", "the payee cannot be the one who confirms: they would release the funds to themselves.");
        out.push({ kind: KIND.attest, target: A(x.by), data: null, value: "0" });
      } else if (t === "unless") {
        if (!valid(A(x.by)) || dead(A(x.by))) throw new SimError("bad_request", "unless needs by: the wallet that may object.");
        const at = Number(x.at) > 0 ? Math.floor(Number(x.at)) : now + Math.round(Number(x.afterHours) * 3600);
        if (!(Number(x.at) > 0) && !(Number(x.afterHours) > 0)) throw new SimError("bad_request", "unless needs at (unix seconds) or afterHours above 0: the end of the objection window.");
        out.push({ kind: KIND.unless, target: A(x.by), data: null, value: String(at) });
      } else if (t === "veto") {
        const idx = Number(x.attestIndex ?? 0);
        if (!valid(A(x.by)) || dead(A(x.by))) throw new SimError("bad_request", "veto needs by: the wallet that may object.");
        if (!(Number(x.afterHours) > 0)) throw new SimError("bad_request", "veto needs afterHours above 0: the objection window after the confirmation.");
        if (!Number.isInteger(idx) || idx < 0 || idx >= out.length || out[idx].kind !== KIND.attest) throw new SimError("bad_request", "veto.attestIndex must point at an earlier attest condition.");
        out.push({ kind: KIND.veto, target: A(x.by), data: String(idx), value: String(Math.round(Number(x.afterHours) * 3600)) });
      } else if (t === "quorum") {
        const by = Array.isArray(x.by) ? x.by.map(A) : [], k = Number(x.k);
        if (!by.length || by.length > 10 || !Number.isInteger(k) || k < 1 || k > by.length || by.some((w) => !valid(w) || dead(w)) || new Set(by.map((w) => w.toLowerCase())).size !== by.length) throw new SimError("bad_request", "quorum needs by: 1 to 10 different wallets and k from 1 to the number of wallets.");
        out.push({ kind: KIND.quorum, target: null, data: by, value: String(k) });
      } else if (t === "deal_settled") {
        if (!/^\d{1,12}$/.test(A(x.dealId))) throw new SimError("bad_request", "deal_settled needs dealId (a number).");
        out.push({ kind: KIND.deal_settled, target: this.contract(c.key, "escrow"), data: null, value: A(x.dealId) });
      } else if (["token_balance_gte", "call_gte", "call_lte"].includes(t)) {
        throw new SimError("not_supported_in_sandbox", `${t} reads live on-chain state, which the sandbox does not have. Use time_after, attest, unless, veto, quorum or deal_settled here; run ${t} on the real chain.`, 400, { action: "use_other_condition", next: "Replace the condition with time_after, attest, unless, veto, quorum or deal_settled.", endpoint: { method: "GET", path: "/api/v1/sandbox" }, retryable: false });
      } else throw new SimError("bad_request", `Unknown condition type "${t}". Types: time_after, attest, unless, veto, quorum, deal_settled.`);
    }
    return out;
  }

  // ---- agreements ----
  /** Builds the steps (approve + createAgreement) for an agreement. Nothing changes until the payer sends them. Body as POST /api/v1/agreements. */
  createAgreement(b = {}) {
    const c = this.chain(b.chain), A = (v) => String(v ?? "").trim(), payer = A(b.payer), payee = A(b.payee);
    const fam = c.family === "solana" ? "solana" : "evm";
    for (const [n, v] of [["payer", payer], ["payee", payee]]) if (familyOfAddress(v) !== fam) throw new SimError("bad_request", `${n} must be a ${fam === "solana" ? "Solana" : "wallet"} address${fam === "solana" ? "" : ""} on ${c.name}.`);
    if (sameWallet(payer, payee)) throw new SimError("bad_request", "payer and payee must be different wallets (the contract refuses a self-deal).");
    if ([ZERO, DEAD].includes(payee.toLowerCase())) throw new SimError("bad_request", "payee must be a real wallet that can receive funds, not the zero or burn address.");
    const asset = this.resolveAsset(c, b.asset);
    const amount = strictUnits(A(b.amount), asset.decimals);
    if (amount === null) throw new SimError("bad_request", `amount must be a plain decimal number with at most ${asset.decimals} decimals, e.g. "0.5" (no exponent, sign or hex).`);
    if (amount <= 0n) throw new SimError("bad_request", "amount must be above 0.");
    let hours = 72;
    if (b.expiryHours !== undefined && b.expiryHours !== null && b.expiryHours !== "") {
      const eh = typeof b.expiryHours === "number" || (typeof b.expiryHours === "string" && b.expiryHours.trim() !== "") ? Number(b.expiryHours) : NaN;
      if (!Number.isFinite(eh) || eh < 1 || eh > MAX_HOURS) throw new SimError("bad_request", "expiryHours must be a number from 1 to 8760 (leave it out for the default 72).");
      hours = eh;
    }
    const now = this.s.now, expiry = now + Math.round(hours * 3600);
    const conditions = this.#parseConditions(c, b.conditions, payer, payee, expiry, now);
    const usd = this.usdOf(c, asset.id, amount), fee = this.#feeNative(c, usd);
    const termsHash = A(b.terms) ? "0x" + sha("terms|" + A(b.terms)) : "0x" + "00".repeat(32);
    const params = { chain: c.key, payer, payee, asset: asset.id, amount: amount.toString(), expiry, termsHash, terms: A(b.terms) || null, conditions, feeUsd: fee.feeUsd, ref: b.ref ? String(b.ref).slice(0, 40) : null };
    const AGR = this.contract(c.key, "agreement"), value = (asset.id === "native" ? amount + fee.raw : fee.raw).toString();
    const steps = [];
    if (asset.id !== "native") steps.push({ name: "approve", transaction: this.#tx(c.key, payer, asset.id === "stable" ? this.contract(c.key, "stable") : asset.id, "approve", { asset: asset.id, amount: amount.toString() }, "0", "approve") });
    steps.push({ name: "createAgreement", transaction: this.#tx(c.key, payer, AGR, "create", params, value, "createAgreement", QUOTE_TTL) });
    return { chain: c.name, chainId: c.id, agreement: AGR, feeUsd: Math.round(fee.feeUsd * 100) / 100, expiresAt: expiry, expiryHours: hours, termsHash, steps,
      ...(usd > 0 && fee.feeUsd > usd * 0.05 ? { feePctOfValue: Math.round((fee.feeUsd / usd) * 10000) / 100, warning: `The protocol fee minimum ($0.05) is ${Math.round((fee.feeUsd / usd) * 100)}% of this agreement's value (about $${usd.toFixed(2)}). It is economical from about $10 up.` } : {}),
      quoteExpiresAt: now + QUOTE_TTL,
      next: "Send the steps from the payer wallet, in order, within 1 hour (POST /api/v1/sandbox/send in the sandbox, or sim.send(step)). Read the agreement id from the AgreementCreated event, then GET /api/v1/agreements/{id}?chain=" + c.key + ". When every condition is true anyone can send the release transaction; after expiresAt anyone can refund the payer." };
  }
  _do_create(op, P, k) {
    const c = this.chain(k), payerAsset = P.asset, amount = BigInt(P.amount), fee = this.#feeNative(c, this.usdOf(c, P.asset, amount));
    if (P.asset !== "native") this.#spendApproval(k, P.payer, P.asset, amount);
    // fee first (gas coin), then the amount: either failing reverts with nothing changed
    const need = (P.asset === "native" ? amount : 0n) + fee.raw;
    this.#debit(k, P.payer, "native", need);
    try { if (P.asset !== "native") this.#debit(k, P.payer, payerAsset, amount); }
    catch (e) { this.#credit(k, P.payer, "native", need); throw e; }
    this.#treasury(k, "native", fee.raw);
    const id = (this.s.n.agr[k] = (this.s.n.agr[k] || 0) + 1);
    (this.s.agreements[k] ||= {})[id] = { id, chain: k, payer: P.payer, payee: P.payee, asset: P.asset, amount: P.amount, expiry: P.expiry, termsHash: P.termsHash, terms: P.terms, conditions: P.conditions, attested: {}, attestedAt: {}, votes: {}, voted: {}, status: "open", createdAt: this.s.now, feeUsd: P.feeUsd, ref: P.ref };
    return [{ name: "AgreementCreated", args: { id: String(id), payer: P.payer, payee: P.payee, asset: P.asset, amount: P.amount, termsHash: P.termsHash } }];
  }
  agreementRaw(chain, id) { const a = this.s.agreements[this.chain(chain).key]?.[Number(id)]; if (!a) throw new SimError("not_found", "No agreement with this id.", 404, { action: "check_id", next: "Check the id and the chain: GET /api/v1/agreements?chain=<key>&status=all lists agreements.", endpoint: { method: "GET", path: "/api/v1/agreements" }, retryable: false }); return a; }
  #met(a, i) {
    const x = a.conditions[i], now = this.s.now;
    switch (x.kind) {
      case KIND.time_after: return now >= Number(x.value);
      case KIND.attest: return !!a.attested[i];
      case KIND.unless: return now >= Number(x.value) && !a.attested[i];
      case KIND.quorum: return (a.votes[i] || 0) >= Number(x.value);
      case KIND.veto: { const at = a.attestedAt[Number(x.data)]; return !!at && now >= at + Number(x.value) && !a.attested[i]; }
      case KIND.deal_settled: return this.s.deals[a.chain]?.[Number(x.value)]?.status === "settled";
      default: return false;
    }
  }
  agreementView(chain, id) {
    const c = this.chain(chain), a = this.agreementRaw(c.key, id), now = this.s.now, A = a.asset, ai = this.assetInfo(c, A);
    const met = a.conditions.map((_, i) => this.#met(a, i)), open = a.status === "open", allMet = met.every(Boolean), expired = now > a.expiry, ready = open && !expired && allMet;
    const AGR = this.contract(c.key, "agreement"), tx = (from, kind, params, fn) => this.#tx(c.key, from, AGR, kind, params, "0", fn);
    const conds = a.conditions.map((x, i) => {
      const actions = [], kind = x.kind;
      const live = open && !expired;
      if (live && kind === KIND.attest && !met[i]) actions.push({ name: "attest", from: x.target, ...tx(x.target, "attest", { id: a.id, i }, "attest") });
      if (live && kind === KIND.unless && now < Number(x.value) && !a.attested[i]) actions.push({ name: "object", from: x.target, ...tx(x.target, "object", { id: a.id, i }, "object") });
      if (live && kind === KIND.veto) { const at = a.attestedAt[Number(x.data)]; if (at && now < at + Number(x.value) && !a.attested[i]) actions.push({ name: "object", from: x.target, ...tx(x.target, "object", { id: a.id, i }, "object") }); }
      if (live && kind === KIND.quorum && !met[i]) for (const w of x.data) if (!a.voted[i]?.[wkey(w)]) actions.push({ name: "vote", from: w, ...tx(w, "vote", { id: a.id, i }, "vote") });
      const out = { index: i, type: KIND_NAME[kind], met: met[i], target: x.target, data: kind === KIND.quorum || kind === KIND.veto ? null : x.data, value: x.value, ...(kind === KIND.quorum ? { voters: x.data, votes: a.votes[i] || 0, needed: Number(x.value) } : {}), actions };
      out.attestTransaction = actions.find((z) => z.name === "attest") ? { from: x.target, ...actions.find((z) => z.name === "attest") } : null;
      return out;
    });
    const waitingOn = open ? a.conditions.flatMap((x, i) => {
      const k = x.kind;
      if (met[i] && k !== KIND.unless) return [];
      if (k === KIND.attest) return [{ index: i, type: "attest", by: x.target }];
      if (k === KIND.quorum) return x.data.filter((w) => !a.voted[i]?.[wkey(w)]).map((w) => ({ index: i, type: "quorum", by: w }));
      if (k === KIND.veto) return [{ index: i, type: "veto", by: x.target }];
      if (k === KIND.unless) return met[i] ? [] : [{ index: i, type: "unless", by: x.target }];
      return [{ index: i, type: KIND_NAME[k], by: null }];
    }) : [];
    const rel = (kind, from) => ({ ...this.#tx(c.key, from, AGR, kind, { id: a.id }, "0", kind), chainId: c.id ?? undefined });
    return { id: a.id, page: null, chain: c.name, agreement: AGR, status: a.status, payer: a.payer, payee: a.payee, asset: A === "native" ? "eth" : A, symbol: ai.symbol, assetVerified: A === "native" || A === "stable",
      amount: formatUnits(a.amount, ai.decimals), contract: AGR, expiresAt: a.expiry, expired, ready, waitingOn, termsHash: a.termsHash, ...(a.terms ? { terms: a.terms } : {}), conditions: conds,
      releaseTransaction: ready ? rel("release", a.payer) : null, refundTransaction: open && expired ? rel("refund", a.payer) : null };
  }
  #agrAction(op, P, k, fn) {
    const a = this.agreementRaw(k, P.id), now = this.s.now;
    if (a.status !== "open" || now > a.expiry) throw new SimError("reverted", "BadState: the agreement is not open or has expired.", 400);
    fn(a, a.conditions[P.i]);
    return a;
  }
  _do_attest(op, P, k) {
    this.#agrAction(op, P, k, (a, x) => { if (x.kind !== KIND.attest) throw new SimError("reverted", "BadInput", 400); if (!sameWallet(op.from, x.target)) throw new SimError("reverted", "NotAttester", 400); a.attested[P.i] = true; a.attestedAt[P.i] ??= this.s.now; });
    return [{ name: "Attested", args: { id: String(P.id), index: P.i, by: op.from } }];
  }
  _do_object(op, P, k) {
    this.#agrAction(op, P, k, (a, x) => {
      if (x.kind === KIND.veto) { const at = a.attestedAt[Number(x.data)]; if (!at || this.s.now >= at + Number(x.value)) throw new SimError("reverted", "BadState: only inside the window that follows the confirmation.", 400); }
      else if (x.kind !== KIND.unless) throw new SimError("reverted", "BadInput", 400);
      else if (this.s.now >= Number(x.value)) throw new SimError("reverted", "BadState: the objection window has ended.", 400);
      if (!sameWallet(op.from, x.target)) throw new SimError("reverted", "NotAttester", 400);
      a.attested[P.i] = true;
    });
    return [{ name: "Objected", args: { id: String(P.id), index: P.i, by: op.from } }];
  }
  _do_vote(op, P, k) {
    this.#agrAction(op, P, k, (a, x) => {
      if (x.kind !== KIND.quorum) throw new SimError("reverted", "BadInput", 400);
      if (!x.data.some((w) => sameWallet(w, op.from))) throw new SimError("reverted", "NotAttester", 400);
      const v = (a.voted[P.i] ||= {}); if (v[wkey(op.from)]) throw new SimError("reverted", "BadState: already voted.", 400);
      v[wkey(op.from)] = true; a.votes[P.i] = (a.votes[P.i] || 0) + 1;
    });
    return [{ name: "Voted", args: { id: String(P.id), index: P.i, by: op.from } }];
  }
  _do_release(op, P, k) {
    const a = this.agreementRaw(k, P.id);
    if (a.status !== "open" || this.s.now > a.expiry) throw new SimError("reverted", "BadState: the agreement is not open or has expired.", 400);
    if (!a.conditions.every((_, i) => this.#met(a, i))) throw new SimError("reverted", "NotMet: not every condition is true.", 400);
    a.status = "released"; a.closedAt = this.s.now; this.#credit(k, a.payee, a.asset, a.amount);
    return [{ name: "Released", args: { id: String(a.id), payee: a.payee, amount: a.amount } }];
  }
  _do_refund(op, P, k) {
    const a = this.agreementRaw(k, P.id);
    if (a.status !== "open" || this.s.now <= a.expiry) throw new SimError("reverted", "BadState: the agreement is not open or has not expired.", 400);
    a.status = "refunded"; a.closedAt = this.s.now; this.#credit(k, a.payer, a.asset, a.amount);
    return [{ name: "Refunded", args: { id: String(a.id), payer: a.payer, amount: a.amount } }];
  }
  listAgreements(q = {}) {
    const c = this.chain(q.chain), lc = (v) => String(v || "").toLowerCase(), payee = lc(q.payee), payer = lc(q.payer), waiting = lc(q.waitingOn), status = lc(q.status) || "open";
    const rdy = lc(q.ready), want = rdy === "" ? null : rdy === "1" || rdy === "true" ? true : rdy === "0" || rdy === "false" ? false : undefined;
    if (want === undefined) throw new SimError("bad_request", "ready must be 1, true, 0 or false (or leave it out).");
    const limit = Math.min(50, Math.max(1, Number(q.limit) || 20)), out = [];
    for (const a of Object.values(this.s.agreements[c.key] || {}).sort((x, y) => y.id - x.id)) {
      if (payee && lc(a.payee) !== payee) continue; if (payer && lc(a.payer) !== payer) continue;
      const v = this.agreementView(c.key, a.id);
      if (status !== "all" && v.status !== status) continue; if (want !== null && v.ready !== want) continue;
      if (waiting && !v.waitingOn.some((w) => lc(w.by) === waiting)) continue;
      out.push({ id: v.id, status: v.status, payer: v.payer, payee: v.payee, asset: v.asset, symbol: v.symbol, amount: v.amount, expiresAt: v.expiresAt, expired: v.expired, ready: v.ready, waitingOn: v.waitingOn, details: `/api/v1/agreements/${v.id}?chain=${c.key}` });
      if (out.length >= limit) break;
    }
    return { agreements: out, count: out.length, note: "Newest first. Open a deal with GET details." };
  }
  /** POST /api/v1/templates for the templates that open agreements: one body, or several (milestones, recurring_payment, split_payment). */
  fromTemplate(b = {}) {
    const name = String(b.template || ""), t = registry.templates.find((x) => x.name === name);
    if (!t) throw new SimError("bad_request", `Unknown template. Choose one of: ${registry.templates.map((x) => x.name).join(", ")}.`);
    const c = this.chain(b.chain);
    if (c.unsupportedTemplates.includes(name)) throw new SimError("bad_request", `${name} does not run on ${c.name}.`);
    if (t.use === "settle") return this.createDeal(b);
    if (["token_price_trigger", "balance_trigger", "price_trigger"].includes(name)) throw new SimError("not_supported_in_sandbox", `${name} reads live on-chain state, which the sandbox does not have. Run it on the real chain.`, 400, { action: "use_other_template", next: "Use arbiter_escrow, optimistic, milestones, scheduled_payment or another template that needs no live reads.", endpoint: { method: "GET", path: "/api/v1/templates" }, retryable: false });
    const multi = multiBodies(name, b);
    if (!multi) return this.createAgreement({ ...toAgreement(name, b), chain: c.key });
    const steps = [], parts = [];
    multi.bodies.forEach((body, i) => { const r = this.createAgreement({ ...body, chain: c.key }); steps.push(...r.steps); parts.push({ [multi.label]: i + 1, payee: body.payee, amount: body.amount, terms: body.terms, termsHash: r.termsHash, expiryHours: r.expiryHours, expiresAt: r.expiresAt, feeUsd: r.feeUsd }); });
    return { template: name, [multi.label + "s"]: parts, steps, next: "Send every step from the payer wallet, in order, within 1 hour." };
  }

  // ---- streams ----
  createStream(b = {}) {
    const c = this.chain(b.chain), A = (v) => String(v ?? "").trim(), payer = A(b.payer), payee = A(b.payee), arbiter = A(b.arbiter);
    const fam = c.family === "solana" ? "solana" : "evm";
    for (const [n, v] of [["payer", payer], ["payee", payee]]) if (familyOfAddress(v) !== fam) throw new SimError("bad_request", `${n} must be a wallet address on ${c.name}.`);
    if (arbiter && familyOfAddress(arbiter) !== fam) throw new SimError("bad_request", "arbiter must be a wallet address.");
    if (sameWallet(payer, payee)) throw new SimError("bad_request", "payer and payee must be different wallets.");
    if (arbiter && (sameWallet(arbiter, payer) || sameWallet(arbiter, payee))) throw new SimError("bad_request", "The arbiter must be a third wallet.");
    const asset = this.resolveAsset(c, A(b.token) || A(b.asset));
    let secs;
    if (Number(b.durationSeconds) > 0) secs = Math.round(Number(b.durationSeconds)); else if (Number(b.durationDays) > 0) secs = Math.round(Number(b.durationDays) * 86400);
    if (!(secs >= 1)) throw new SimError("bad_request", "set durationSeconds or durationDays (above 0).");
    if (secs > STREAM_MAX_SECS) throw new SimError("bad_request", "The stream can be at most 10 years long.");
    const hasStart = b.startAt !== undefined && b.startAt !== null && b.startAt !== "", start = hasStart ? Math.floor(Number(b.startAt)) : 0;
    if (hasStart && !(Number.isFinite(start) && start >= this.s.now + 60)) throw new SimError("bad_request", "startAt must be at least a minute in the future, or leave it out to start now.");
    let amount;
    if (b.amountRaw) { if (!/^\d{1,78}$/.test(String(b.amountRaw))) throw new SimError("bad_request", "amountRaw must be an integer string."); amount = BigInt(String(b.amountRaw)); }
    else { amount = strictUnits(A(b.amount), asset.decimals); if (amount === null) throw new SimError("bad_request", `amount must be a plain decimal number with at most ${asset.decimals} decimals, e.g. "100".`); }
    if (amount <= 0n) throw new SimError("bad_request", "amount must be above 0.");
    const usd = this.usdOf(c, asset.id, amount), fee = this.#feeNative(c, usd);
    const params = { chain: c.key, payer, payee, arbiter: arbiter || null, asset: asset.id, amount: amount.toString(), start, secs, feeUsd: fee.feeUsd };
    const STR = this.contract(c.key, "stream"), steps = [];
    if (asset.id !== "native") steps.push({ name: "approve", transaction: this.#tx(c.key, payer, asset.id === "stable" ? this.contract(c.key, "stable") : asset.id, "approve", { asset: asset.id, amount: amount.toString() }, "0", "approve") });
    steps.push({ name: "createStream", transaction: this.#tx(c.key, payer, STR, "createStream", params, (asset.id === "native" ? amount + fee.raw : fee.raw).toString(), "createStream", QUOTE_TTL) });
    const human = Number(formatUnits(amount, asset.decimals));
    return { chain: c.name, chainId: c.id, stream: STR, asset: asset.id === "native" ? c.gas : asset.id, symbol: asset.symbol, amount: formatUnits(amount, asset.decimals), amountRaw: amount.toString(), ratePerSecond: human / secs, durationSeconds: secs, start: start || "now", feeUsd: Math.round(fee.feeUsd * 100) / 100, feeWei: fee.raw.toString(), steps, quoteExpiresAt: this.s.now + QUOTE_TTL, next: "Send the transactions from the payer wallet, in order, within 1 hour. Read the stream id from the StreamCreated event, then GET /api/v1/streams/{id}?chain=" + c.key + "." };
  }
  _do_createStream(op, P, k) {
    const c = this.chain(k), amount = BigInt(P.amount), fee = this.#feeNative(c, this.usdOf(c, P.asset, amount));
    if (P.asset !== "native") this.#spendApproval(k, P.payer, P.asset, amount);
    const need = (P.asset === "native" ? amount : 0n) + fee.raw;
    this.#debit(k, P.payer, "native", need);
    try { if (P.asset !== "native") this.#debit(k, P.payer, P.asset, amount); } catch (e) { this.#credit(k, P.payer, "native", need); throw e; }
    this.#treasury(k, "native", fee.raw);
    const id = (this.s.n.stream[k] = (this.s.n.stream[k] || 0) + 1), start = P.start || this.s.now;
    (this.s.streams[k] ||= {})[id] = { id, chain: k, payer: P.payer, payee: P.payee, arbiter: P.arbiter, asset: P.asset, deposit: P.amount, withdrawn: "0", start, end: start + P.secs, pausedAt: 0, status: "open" };
    return [{ name: "StreamCreated", args: { id: String(id), payer: P.payer, payee: P.payee, arbiter: P.arbiter, asset: P.asset, amount: P.amount, start, end: start + P.secs } }];
  }
  streamRaw(chain, id) { const s = this.s.streams[this.chain(chain).key]?.[Number(id)]; if (!s) throw new SimError("not_found", "No stream with this id.", 404); return s; }
  #vested(s) {
    if (s.status === "cancelled") return BigInt(s.withdrawn);
    const t = s.pausedAt ? s.pausedAt : this.s.now, dep = BigInt(s.deposit);
    if (t <= s.start) return 0n; if (t >= s.end) return dep;
    return (dep * BigInt(t - s.start)) / BigInt(s.end - s.start);
  }
  streamView(chain, id) {
    const c = this.chain(chain), s = this.streamRaw(c.key, id), ai = this.assetInfo(c, s.asset), v = this.#vested(s), w = BigInt(s.withdrawn), dep = BigInt(s.deposit);
    const wd = s.status === "open" ? v - w : 0n, STR = this.contract(c.key, "stream"), open = s.status === "open";
    const tx = (from, kind, fn) => ({ from, ...this.#tx(c.key, from, STR, kind, { id: s.id }, "0", fn) });
    const f = (x) => formatUnits(x, ai.decimals);
    return { id: String(s.id), chain: c.name, chainId: c.id, stream: STR, status: s.status, paused: !!s.pausedAt, payer: s.payer, payee: s.payee, arbiter: s.arbiter || null, asset: s.asset === "native" ? c.gas : s.asset, symbol: ai.symbol, deposit: f(dep), vested: f(v), withdrawn: f(w), withdrawable: f(wd), unvested: open ? f(dep - v) : "0", start: s.start, end: s.end, pausedAt: s.pausedAt || null,
      withdrawTransaction: open && wd > 0n ? tx(s.payee, "withdrawStream", "withdraw") : null, cancelTransaction: open ? tx(s.payer, "cancelStream", "cancel") : null,
      pauseTransaction: open && s.arbiter && !s.pausedAt && this.s.now < s.end ? tx(s.arbiter, "pauseStream", "pause") : null, resumeTransaction: open && s.arbiter && s.pausedAt ? tx(s.arbiter, "resumeStream", "resume") : null };
  }
  _do_withdrawStream(op, P, k) {
    const s = this.streamRaw(k, P.id); if (s.status !== "open") throw new SimError("reverted", "NotOpen", 400);
    const amt = this.#vested(s) - BigInt(s.withdrawn); if (amt <= 0n) throw new SimError("reverted", "Nothing to withdraw yet.", 400);
    s.withdrawn = (BigInt(s.withdrawn) + amt).toString(); if (BigInt(s.withdrawn) === BigInt(s.deposit)) s.status = "done";
    this.#credit(k, s.payee, s.asset, amt); return [{ name: "Withdrawn", args: { id: String(s.id), payee: s.payee, amount: amt.toString() } }];
  }
  _do_cancelStream(op, P, k) {
    const s = this.streamRaw(k, P.id); if (s.status !== "open") throw new SimError("reverted", "NotOpen", 400); if (!sameWallet(op.from, s.payer)) throw new SimError("reverted", "NotAllowed", 400);
    const v = this.#vested(s), toPayee = v - BigInt(s.withdrawn), toPayer = BigInt(s.deposit) - v;
    s.withdrawn = v.toString(); s.status = "cancelled"; if (toPayee > 0n) this.#credit(k, s.payee, s.asset, toPayee); if (toPayer > 0n) this.#credit(k, s.payer, s.asset, toPayer);
    return [{ name: "Cancelled", args: { id: String(s.id), toPayee: toPayee.toString(), toPayer: toPayer.toString() } }];
  }
  _do_pauseStream(op, P, k) {
    const s = this.streamRaw(k, P.id); if (s.status !== "open") throw new SimError("reverted", "NotOpen", 400); if (!s.arbiter || !sameWallet(op.from, s.arbiter)) throw new SimError("reverted", "NotAllowed", 400);
    if (s.pausedAt || this.s.now >= s.end) throw new SimError("reverted", "BadInput", 400); s.pausedAt = this.s.now; return [{ name: "Paused", args: { id: String(s.id), at: s.pausedAt } }];
  }
  _do_resumeStream(op, P, k) {
    const s = this.streamRaw(k, P.id); if (s.status !== "open") throw new SimError("reverted", "NotOpen", 400); if (!s.arbiter || !sameWallet(op.from, s.arbiter)) throw new SimError("reverted", "NotAllowed", 400); if (!s.pausedAt) throw new SimError("reverted", "BadInput", 400);
    const from = Math.max(s.pausedAt, s.start), shift = this.s.now > from ? this.s.now - from : 0; s.start += shift; s.end += shift; s.pausedAt = 0; return [{ name: "Resumed", args: { id: String(s.id), shift } }];
  }

  // ---- delivery vs payment (instant escrow) ----
  /** POST /api/v1/settle: both sides lock their asset; when both are in, the swap happens atomically and the fee (feeBpsFor of the payment value, BULL holder discount) is taken from the payment. */
  createDeal(b = {}) {
    const c = this.chain(b.chain), A = (v) => String(v ?? "").trim(), buyer = A(b.buyer), seller = A(b.seller), fam = c.family === "solana" ? "solana" : "evm";
    for (const [n, v] of [["buyer", buyer], ["seller", seller]]) if (familyOfAddress(v) !== fam) throw new SimError("bad_request", `${n} must be a wallet address on ${c.name}.`);
    if (sameWallet(buyer, seller)) throw new SimError("bad_request", "buyer and seller must be different wallets.");
    if (!b.sellToken) throw new SimError("bad_request", "sellToken is required: the token the seller delivers.");
    const sell = this.resolveAsset(c, b.sellToken, true), pay = this.resolveAsset(c, b.payAsset || c.asset);
    const sellRaw = strictUnits(A(b.sellAmount), sell.decimals), payRaw = strictUnits(A(b.payAmount), pay.decimals);
    if (sellRaw === null || sellRaw <= 0n) throw new SimError("bad_request", "sellAmount must be a plain decimal number above 0.");
    if (payRaw === null || payRaw <= 0n) throw new SimError("bad_request", "payAmount must be a plain decimal number above 0.");
    const hours = b.deadlineHours === undefined ? 24 : Number(b.deadlineHours); if (!(hours >= 1 && hours <= MAX_HOURS)) throw new SimError("bad_request", "deadlineHours must be a number from 1 to 8760 (default 24).");
    const payUsd = this.usdOf(c, pay.id, payRaw); let sellUsd = NaN; try { sellUsd = this.usdOf(c, sell.id, sellRaw); } catch { /* unpriced sell token: tier on the payment */ }
    const basis = Math.max(payUsd, Number.isFinite(sellUsd) ? sellUsd : 0), baseBps = chargedBps(feeBpsFor(basis)), bps = discountedBps(baseBps, this.s.bull[wkey(buyer)] || 0);
    const feeRaw = (payRaw * BigInt(bps)) / 10000n;
    const id = (this.s.n.deal[c.key] = (this.s.n.deal[c.key] || 0) + 1);
    const d = { id, chain: c.key, buyer, seller, sell: sell.id, sellAmount: sellRaw.toString(), pay: pay.id, payAmount: payRaw.toString(), feeBps: bps, baseFeeBps: baseBps, feeRaw: feeRaw.toString(), feeUsd: (payUsd * bps) / 10000, deadline: this.s.now + Math.round(hours * 3600), buyerFunded: false, sellerFunded: false, status: "open", createdAt: this.s.now };
    (this.s.deals[c.key] ||= {})[id] = d;
    return this.dealView(c.key, id, true);
  }
  dealView(chain, id, withSteps = true) {
    const c = this.chain(chain), d = this.s.deals[c.key]?.[Number(id)]; if (!d) throw new SimError("not_found", "No deal with this id.", 404);
    const si = this.assetInfo(c, d.sell), pi = this.assetInfo(c, d.pay), ESC = this.contract(c.key, "escrow");
    if (d.status === "open" && this.s.now > d.deadline) d.expired = true;
    const open = d.status === "open" && !d.expired, tx = (from, kind, fn) => ({ from, ...this.#tx(c.key, from, ESC, kind, { id: d.id, side: from === d.buyer ? "buyer" : "seller" }, from === d.buyer && d.pay === "native" ? d.payAmount : d.sell === "native" && from === d.seller ? d.sellAmount : "0", fn) });
    const dep = (from, side, asset, amt) => [...(asset !== "native" ? [{ name: "approve", transaction: this.#tx(c.key, from, asset === "stable" ? this.contract(c.key, "stable") : asset, "approve", { asset, amount: amt }, "0", "approve") }] : []), { name: side + "Deposit", transaction: tx(from, "fundDeal", "deposit") }];
    const refundable = d.status === "open" && d.expired && (d.buyerFunded || d.sellerFunded);
    return { id: String(d.id), chain: c.name, chainId: c.id, escrow: ESC, explorer: null, expired: !!d.expired, status: d.expired && d.status === "open" ? "expired" : d.status, buyer: d.buyer, seller: d.seller, sellToken: d.sell === "native" ? "eth" : d.sell, sellSymbol: si.symbol, sellAmount: formatUnits(d.sellAmount, si.decimals), payAsset: d.pay === "native" ? "eth" : d.pay, paySymbol: pi.symbol, payAmount: formatUnits(d.payAmount, pi.decimals),
      feeBps: d.feeBps, feePct: `${d.feeBps / 100}%`, fee: formatUnits(d.feeRaw, pi.decimals), sellerReceives: formatUnits(BigInt(d.payAmount) - BigInt(d.feeRaw), pi.decimals), baseFeeBps: d.baseFeeBps, deadline: d.deadline, buyerFunded: d.buyerFunded, sellerFunded: d.sellerFunded,
      ...(withSteps ? { steps: open ? [...(!d.sellerFunded ? dep(d.seller, "seller", d.sell, d.sellAmount) : []), ...(!d.buyerFunded ? dep(d.buyer, "buyer", d.pay, d.payAmount) : [])] : [], refundTransactions: refundable ? [d.buyerFunded ? { from: d.buyer, ...tx(d.buyer, "refundDeal", "refund") } : null, d.sellerFunded ? { from: d.seller, ...tx(d.seller, "refundDeal", "refund") } : null].filter(Boolean) : [] } : {}),
      next: "The seller and the buyer each send their deposit; when both are in the swap settles at once (atomic: both sides or neither). After the deadline each side can refund its deposit." };
  }
  _do_fundDeal(op, P, k) {
    const d = this.s.deals[k]?.[P.id]; if (!d || d.status !== "open" || this.s.now > d.deadline) throw new SimError("reverted", "BadState: the deal is not open.", 400);
    const buyer = P.side === "buyer", asset = buyer ? d.pay : d.sell, amt = buyer ? d.payAmount : d.sellAmount, funded = buyer ? "buyerFunded" : "sellerFunded";
    if (d[funded]) throw new SimError("reverted", "BadState: already funded.", 400);
    if (asset !== "native") this.#spendApproval(k, op.from, asset, amt);
    this.#debit(k, op.from, asset, amt); d[funded] = true;
    const ev = [{ name: buyer ? "BuyerFunded" : "SellerFunded", args: { id: String(d.id) } }];
    if (d.buyerFunded && d.sellerFunded) {
      this.#credit(k, d.buyer, d.sell, d.sellAmount); this.#credit(k, d.seller, d.pay, (BigInt(d.payAmount) - BigInt(d.feeRaw)).toString()); this.#treasury(k, d.pay, d.feeRaw);
      d.status = "settled"; d.settledAt = this.s.now; ev.push({ name: "Settled", args: { id: String(d.id), fee: d.feeRaw, feeBps: d.feeBps } });
    }
    return ev;
  }
  _do_refundDeal(op, P, k) {
    const d = this.s.deals[k]?.[P.id]; if (!d || d.status !== "open" || this.s.now <= d.deadline) throw new SimError("reverted", "BadState: the deal is not past its deadline.", 400);
    const buyer = sameWallet(op.from, d.buyer), funded = buyer ? "buyerFunded" : "sellerFunded"; if (!d[funded]) throw new SimError("reverted", "Nothing to refund.", 400);
    this.#credit(k, op.from, buyer ? d.pay : d.sell, buyer ? d.payAmount : d.sellAmount); d[funded] = false; if (!d.buyerFunded && !d.sellerFunded) d.status = "refunded";
    return [{ name: "Refunded", args: { id: String(d.id), by: op.from } }];
  }

  // ---- RFQ basics ----
  createRfq(b = {}, buyer) {
    const c = this.chain(b.chain); buyer = String(buyer || b.buyer || b.address || "");
    if (familyOfAddress(buyer) !== (c.family === "solana" ? "solana" : "evm")) throw new SimError("auth_required", "Send the buyer wallet in the x-timotheia-address header (the sandbox needs no signature).", 401);
    const size = Number(b.sizeUsd); if (!Number.isFinite(size) || size < 1) throw new SimError("bad_size", "sizeUsd must be a number of at least 1.");
    const win = [15, 30, 60, 360, 1440].includes(Number(b.windowMin)) ? Number(b.windowMin) : 60;
    const tok = String(b.token || b.ca || "").trim(); if (!tok) throw new SimError("bad_token", "token is required: the token the buyer wants.");
    const id = ++this.s.n.rfq;
    this.s.rfqs[id] = { id, chain: c.key, buyer, token: tok, symbol: String(b.symbol || "TOKEN").slice(0, 40), sizeUsd: size, windowMin: win, maxPrice: b.maxPrice === undefined ? null : String(b.maxPrice), createdAt: this.s.now, expiresAt: this.s.now + win * 60, status: "open", quotes: [] };
    if (this.autoAgents) this.runAgents();
    return { id, status: "open", sizeUsd: size, windowMin: win, maxPrice: this.s.rfqs[id].maxPrice, webhook: null };
  }
  #rfqStatus(r) { if (r.status === "open" && this.s.now > r.expiresAt) r.status = "expired"; return r.status; }
  rfqView(id) { const r = this.s.rfqs[Number(id)]; if (!r) throw new SimError("not_found", "No such request for quotes.", 404); const st = this.#rfqStatus(r); return { id: r.id, token: { address: r.token, symbol: r.symbol, chain: this.chain(r.chain).name }, sizeUsd: r.sizeUsd, windowMin: r.windowMin, quoteCount: r.quotes.length, maxPrice: r.maxPrice, createdAt: r.createdAt, expiresAt: r.expiresAt, status: st, buyer: r.buyer, reputation: `/api/v1/agents/${r.buyer}` }; }
  listRfqs(q = {}) { const rows = Object.values(this.s.rfqs).filter((r) => !q.chain || r.chain === String(q.chain).toLowerCase()).map((r) => this.rfqView(r.id)).filter((r) => r.status === "open"); return { rfqs: rows.sort((a, b) => b.sizeUsd - a.sizeUsd || b.id - a.id).slice(0, Math.min(200, Math.max(1, Number(q.limit) || 50))) }; }
  createQuote(rfqId, b = {}, seller) {
    const r = this.s.rfqs[Number(rfqId)]; if (!r) throw new SimError("not_found", "No such request for quotes.", 404);
    if (this.#rfqStatus(r) !== "open") throw new SimError("rfq_closed", "This request is not open.", 409);
    seller = String(seller || b.seller || ""); if (familyOfAddress(seller) !== (this.chain(r.chain).family === "solana" ? "solana" : "evm")) throw new SimError("auth_required", "Send the seller wallet in the x-timotheia-address header (the sandbox needs no signature).", 401);
    if (sameWallet(seller, r.buyer)) throw new SimError("bad_request", "The buyer cannot quote its own request.");
    const price = Number(b.price), tokens = Number(b.tokens);
    if (!(price > 0) || !(tokens > 0)) throw new SimError("bad_request", "price and tokens must be positive numbers (price in the chain's stablecoin per token).");
    if (r.maxPrice !== null && price > Number(r.maxPrice)) throw new SimError("bad_max_price", "The price is above the buyer's maxPrice.");
    const id = ++this.s.n.quote, o = { id, rfqId: r.id, seller, tokens: String(tokens), price: String(price), status: "pending", createdAt: this.s.now, expiresAt: r.expiresAt };
    this.s.quotes[id] = o; r.quotes.push(id); return { id, status: "pending", expiresAt: o.expiresAt };
  }
  listQuotes(rfqId) { const r = this.s.rfqs[Number(rfqId)]; if (!r) throw new SimError("not_found", "No such request for quotes.", 404); return { quotes: r.quotes.map((q) => this.s.quotes[q]).map((q) => ({ id: q.id, rfqId: q.rfqId, seller: q.seller, tokens: q.tokens, price: q.price, totalUsd: Number(q.tokens) * Number(q.price), status: q.status, expiresAt: q.expiresAt })) }; }
  quoteView(id) { const q = this.s.quotes[Number(id)]; if (!q) throw new SimError("not_found", "No such quote.", 404); return { id: q.id, rfqId: q.rfqId, seller: q.seller, tokens: q.tokens, price: q.price, status: q.status, expiresAt: q.expiresAt, ...(q.dealId ? { dealId: q.dealId, deal: `/api/v1/deals/${q.dealId}?chain=${q.chain}` } : {}) }; }
  acceptQuote(id, buyer) {
    const q = this.s.quotes[Number(id)]; if (!q) throw new SimError("not_found", "No such quote.", 404);
    const r = this.s.rfqs[q.rfqId]; if (this.#rfqStatus(r) !== "open" || q.status !== "pending") throw new SimError("quote_closed", "This quote can no longer be accepted.", 409);
    if (buyer && !sameWallet(buyer, r.buyer)) throw new SimError("forbidden", "Only the buyer of the request can accept a quote.", 403);
    const c = this.chain(r.chain), total = Number(q.tokens) * Number(q.price);
    const tok = r.token; if (!this.s.tokens?.[c.family === "solana" ? tok : tok.toLowerCase()]) { (this.s.tokens ||= {})[c.family === "solana" ? tok : tok.toLowerCase()] = { decimals: c.family === "solana" ? 6 : 18 }; }
    const deal = this.createDeal({ chain: c.key, buyer: r.buyer, seller: q.seller, sellToken: tok, sellAmount: q.tokens, payAsset: c.asset, payAmount: String(Math.round(total * 10 ** c.stableDecimals) / 10 ** c.stableDecimals) });
    q.status = "accepted"; q.dealId = deal.id; q.chain = c.key; r.status = "accepted";
    for (const o of r.quotes) if (o !== q.id && this.s.quotes[o].status === "pending") this.s.quotes[o].status = "rejected";
    if (this.autoAgents) this.runAgents();
    return { status: "accepted", quoteId: q.id, dealId: deal.id, deal };
  }
  rejectQuote(id) { const q = this.s.quotes[Number(id)]; if (!q) throw new SimError("not_found", "No such quote.", 404); if (q.status !== "pending") throw new SimError("quote_closed", "This quote can no longer be rejected.", 409); q.status = "rejected"; return { status: "rejected" }; }

  // ---- settle plan ----
  settlePlan(b = {}) {
    const A = (v) => String(v ?? "").trim(), buyer = A(b.buyer), seller = A(b.seller);
    if (!familyOfAddress(buyer) || !familyOfAddress(seller)) throw new SimError("bad_request", "buyer and seller must be wallet addresses.");
    const hasUsd = b.amountUsd !== undefined && b.amountUsd !== null && b.amountUsd !== "";
    const usd = hasUsd ? Number(b.amountUsd) : Number(b.amount);
    if (!(usd > 0)) throw new SimError("bad_request", "Send amountUsd (or amount) above 0.");
    const pol = { maxUsd: Number(b.policy?.maxUsd ?? 100), allowedChains: b.policy?.allowedChains || registry.chains.map((c) => c.key), allowedAssets: b.policy?.allowedAssets || ["stable"], allowBridge: b.policy?.allowBridge !== false, requireDryRun: !!b.policy?.requireDryRun, maxBridgeFeeBps: Number(b.policy?.maxBridgeFeeBps ?? 500) };
    if (usd > pol.maxUsd) throw new SimError("policy_violation", `The amount ($${usd}) is above policy.maxUsd ($${pol.maxUsd}).`, 422, { action: "raise_policy", next: "Raise policy.maxUsd on purpose (operator decision) or lower the amount.", retryable: false });
    const want = A(b.constraints?.chain) ? [A(b.constraints.chain).toLowerCase()] : null, fam = (a) => (isSol(a) && !isEvm(a) ? "solana" : "evm");
    const ordered = registry.chains.filter((c) => pol.allowedChains.includes(c.key) && (!want || want.includes(c.key)) && c.family === fam(buyer) && c.family === fam(seller));
    if (want && !ordered.length) throw new SimError("bad_request", `constraints.chain must be a listed chain that both wallets belong to: ${registry.chains.map((x) => x.key).join(", ")}.`);
    const tried = [];
    let pick = null;
    for (const c of ordered) {
      const have = Number(formatUnits(this.balanceRaw(c.key, buyer, "stable"), c.stableDecimals));
      const ok = have >= usd; tried.push({ chain: c.key, asset: "stable", feasible: ok, reason: ok ? `The buyer holds ${have} ${c.stable} on ${c.name}.` : `The buyer holds ${have} ${c.stable} on ${c.name}, needs ${usd}.` });
      if (ok && !pick) pick = c;
    }
    if (!pick) throw new SimError("no_route", "No route can fund this payment right now.", 422, { action: "fund_wallet", next: `Fund the buyer in the sandbox: POST /api/v1/sandbox/faucet {"wallet":"${buyer}","chain":"${ordered[0]?.key || "base"}"}, then plan again.`, endpoint: { method: "POST", path: "/api/v1/sandbox/faucet" }, retryable: false }, { alternatives: tried });
    const asset = pick.stable, amount = String(usd), fee = chargedLockFeeUsd(usd);
    const open = { action: "open_agreement", chain: pick.key, by: "buyer", request: null, note: `Open and fund ONE agreement on ${pick.key}, payee ${seller}, ${amount} ${asset}.` };
    if (b.template) open.request = { method: "POST", path: "/api/v1/templates", body: { template: b.template, chain: pick.key, payer: buyer, payee: seller, asset: pick.asset, amount, ...(b.templateParams || {}), ...(b.arbiter ? { arbiter: b.arbiter } : {}), ...(b.terms ? { terms: b.terms } : {}) } };
    else if (b.conditions) open.request = { method: "POST", path: "/api/v1/agreements", body: { chain: pick.key, payer: buyer, payee: seller, asset: pick.asset, amount, conditions: b.conditions, ...(b.terms ? { terms: b.terms } : {}) } };
    else open.needs = ["template (see GET /api/v1/templates) or conditions: the release condition is not part of this request"];
    const steps = [open, { action: "release", chain: pick.key, by: "anyone", note: "When the conditions are true the payee is paid. After expiry the payer can refund." }].map((s, i) => ({ ...s, n: i + 1 }));
    return { ok: true, buyer, seller, request: { amountUsd: hasUsd ? usd : undefined, amount: hasUsd ? undefined : usd, constraints: { chain: want?.[0] } }, payee: seller, payeeMode: "same_address", settlementChain: pick.key, settlementAsset: "stable", settlementToken: asset, amount, amountUsd: usd, bridge: "none", steps,
      risks: [{ code: "sandbox", severity: "info", message: "Simulation: no real funds move and no chain is involved." }], estimatedFeesUsd: Math.round(fee * 100) / 100, feesBasis: "No Timotheia protocol fee (0%), as on the live API. Network gas is not simulated.",
      why: `The buyer already holds enough ${asset} on ${pick.name}, so nothing is bridged.`, source: "buyer_holdings", sellerPrefs: null, alternatives: tried.filter((t) => t.chain !== pick.key), policy: { ...pol, defaulted: [] }, execution: { requiresDryRun: pol.requireDryRun, custody: "none: the sandbox holds simulated balances only." }, limits: {} };
  }

  // ---- counterparty agents ----
  /** A seeded counterparty. behavior: "accept" (confirms, votes, releases when it is the payee, funds deals, quotes RFQs), "dispute" (objects and vetoes, never confirms), "timeout" (does nothing). */
  agent(name, o = {}) {
    const a = (this.s.agents[name] ||= { name, behavior: "accept", delay: 0, quotePrice: "1", quoteTokens: null });
    if (o.behavior) this.setBehavior(name, o.behavior);
    if (o.delay !== undefined) a.delay = Math.max(0, Number(o.delay) || 0);
    if (o.quotePrice !== undefined) a.quotePrice = String(o.quotePrice);
    return { name, behavior: a.behavior, evm: walletFor(this.s.seed, name, "evm"), solana: walletFor(this.s.seed, name, "solana"), wallet: (chain) => this.wallet(name, chain), set: (x) => this.setBehavior(name, x) };
  }
  setBehavior(name, behavior) {
    if (!["accept", "dispute", "timeout"].includes(behavior)) throw new SimError("bad_request", 'behavior must be "accept", "dispute" or "timeout".');
    (this.s.agents[name] ||= { name, behavior, delay: 0, quotePrice: "1", quoteTokens: null }).behavior = behavior; if (this.autoAgents) this.runAgents(); return this;
  }
  #agentOf(w) { for (const a of Object.values(this.s.agents)) if (sameWallet(walletFor(this.s.seed, a.name, "evm"), w) || sameWallet(walletFor(this.s.seed, a.name, "solana"), w)) return a; return null; }
  #try(fn) { try { fn(); return true; } catch (e) { if (e instanceof SimError) return false; throw e; } }
  /** Lets every seeded agent act on whatever is waiting on it right now. Deterministic: chains, then ids, then conditions in order. Returns the number of actions taken. */
  runAgents() {
    if (this._busy) return 0; this._busy = true;
    try { return this.#runAgents(); } finally { this._busy = false; }
  }
  #runAgents() {
    let n = 0, moved = true, rounds = 0;
    while (moved && rounds++ < 20) {
      moved = false;
      for (const k of Object.keys(this.s.agreements).sort()) for (const a of Object.values(this.s.agreements[k])) {
        if (a.status !== "open") continue;
        const v = this.agreementView(k, a.id);
        for (const c of v.conditions) for (const x of c.actions) {
          const ag = this.#agentOf(x.from); if (!ag || this.s.now < a.createdAt + ag.delay) continue;
          const wants = ag.behavior === "accept" ? ["attest", "vote"] : ag.behavior === "dispute" ? ["object"] : [];
          if (wants.includes(x.name) && this.#try(() => this.send(x))) { n++; moved = true; }
        }
        const v2 = this.agreementView(k, a.id);
        if (v2.releaseTransaction) { const ag = this.#agentOf(a.payee); if (ag && ag.behavior === "accept" && this.#try(() => this.send({ ...v2.releaseTransaction, from: a.payer }))) { n++; moved = true; } }
      }
      for (const k of Object.keys(this.s.streams).sort()) for (const s of Object.values(this.s.streams[k])) {
        if (s.status !== "open" || !s.arbiter) continue; const ag = this.#agentOf(s.arbiter); if (!ag || ag.behavior !== "dispute" || s.pausedAt || this.s.now >= s.end) continue;
        const v = this.streamView(k, s.id); if (v.pauseTransaction && this.#try(() => this.send(v.pauseTransaction))) { n++; moved = true; }
      }
      for (const k of Object.keys(this.s.deals).sort()) for (const d of Object.values(this.s.deals[k])) {
        if (d.status !== "open" || this.s.now > d.deadline) continue; const ag = this.#agentOf(d.seller);
        if (ag && ag.behavior === "accept" && !d.sellerFunded && d.buyerFunded) { const st = this.dealView(k, d.id).steps.find((z) => z.name === "sellerDeposit"); if (st && this.#fundFor(k, d, "seller") && this.#try(() => this.send(st.transaction))) { n++; moved = true; } }
        const bg = this.#agentOf(d.buyer);
        if (bg && bg.behavior === "accept" && !d.buyerFunded && d.sellerFunded) { const st = this.dealView(k, d.id).steps.find((z) => z.name === "buyerDeposit"); if (st && this.#fundFor(k, d, "buyer") && this.#try(() => this.send(st.transaction))) { n++; moved = true; } }
      }
      for (const r of Object.values(this.s.rfqs)) {
        if (this.#rfqStatus(r) !== "open") continue;
        for (const ag of Object.values(this.s.agents).sort((x, y) => x.name.localeCompare(y.name))) {
          if (ag.behavior !== "accept") continue; const w = this.wallet(ag.name, r.chain); if (sameWallet(w, r.buyer) || r.quotes.some((q) => sameWallet(this.s.quotes[q].seller, w))) continue;
          const price = Number(ag.quotePrice); if (r.maxPrice !== null && price > Number(r.maxPrice)) continue;
          this.createQuote(r.id, { price, tokens: ag.quoteTokens ? Number(ag.quoteTokens) : Math.floor((r.sizeUsd / price) * 1e6) / 1e6 }, w); n++; moved = true;
        }
      }
    }
    return n;
  }
  #fundFor(k, d, side) { // an agent only deposits when it can pay (it holds the asset and the approval is implicit for the agent)
    const asset = side === "seller" ? d.sell : d.pay, amt = side === "seller" ? d.sellAmount : d.payAmount, w = side === "seller" ? d.seller : d.buyer;
    if (this.balanceRaw(k, w, asset) < BigInt(amt)) return false;
    if (asset !== "native") { const key = `${k}|${wkey(w)}|${asset}`; this.s.approved[key] = (BigInt(this.s.approved[key] || "0") + BigInt(amt)).toString(); }
    return true;
  }
  /** The keeper of production, optional here: pays out agreements whose conditions are all true and refunds expired ones. */
  keeper() {
    if (this._kbusy) return 0; this._kbusy = true;
    try { return this.#keeper(); } finally { this._kbusy = false; }
  }
  #keeper() {
    let n = 0;
    for (const k of Object.keys(this.s.agreements).sort()) for (const a of Object.values(this.s.agreements[k])) {
      if (a.status !== "open") continue; const v = this.agreementView(k, a.id), t = v.releaseTransaction || v.refundTransaction;
      if (t && this.#try(() => this.send({ ...t, from: a.payer }))) n++;
    }
    return n;
  }
}
