// timotheia-near.mjs: the Timotheia SDK for NEAR accounts. Same shape as timotheia.mjs (Base, Robinhood Chain) and timotheia-solana.mjs: createTimotheia({ chain: "near", ... }) answers with an object whose methods have the same names and return shapes.
// Zero dependencies (node:crypto, fetch). ed25519 keys; implicit account = the 64-hex public key; a named account signs with a FULL-ACCESS key.
//
//   import { createTimotheia, nearSignerFromSeed } from "https://api.timotheia.com/sdk/timotheia-near.mjs";
//   const signer = nearSignerFromSeed(seedHex, "alice.near");               // account "alice.near" signs with this key; omit the account for the implicit account
//   const timotheia = await createTimotheia({ chain: "near", signer, pins: { usdc: "17208628f84f5d6ad33f0da3bbbeb27ffcb398eac501a31bd6ad2011e36133a1" } });
//   const q = await timotheia.bridge.quote({ from: "near", to: "base", amount: "25", recipient: "0xYourBaseWallet" });   // NEAR Intents (1Click), third party; the recipient is YOUR OWN linked wallet
//   await timotheia.bridge.send(q);  await timotheia.bridge.wait(q.id);
//
// Verify-before-sign: the SDK never signs bytes the server built. It builds the NEAR transaction itself from a quote it checked against YOUR request and YOUR pinned values:
// one ft_transfer of the pinned USDC contract, exactly the amount you asked for, to the deposit address of this quote, 1 yoctoNEAR attached, signed by your own key. Nothing else is ever signed.
import { createHash, randomBytes, createPrivateKey, createPublicKey, sign as edSign, verify as edVerify } from "node:crypto";

export const NEAR_USDC = "17208628f84f5d6ad33f0da3bbbeb27ffcb398eac501a31bd6ad2011e36133a1", NEAR_USDC_DECIMALS = 6;
export const NEAR_UNSUPPORTED_TEMPLATES = ["after_deal", "price_trigger", "token_price_trigger"];
const GAS_FT = 30_000_000_000_000n, ONE_YOCTO = 1n;
export class TimotheiaNearError extends Error { constructor(code, message, extra) { super(message); this.code = code; Object.assign(this, extra || {}); } }
const bad = (code, message, extra) => { throw new TimotheiaNearError(code, message, extra); };

// ---------------------------------------------------------------- addresses, base58, keys
const PART = /^[a-z0-9]+([-_][a-z0-9]+)*$/;
export const isNearImplicit = (a) => typeof a === "string" && /^[0-9a-f]{64}$/.test(a);
export const isNearAccount = (a) => { if (typeof a !== "string" || a.length < 2 || a.length > 64 || /^0x[0-9a-fA-F]{40}$/.test(a)) return false; return isNearImplicit(a) || a.split(".").every((p) => PART.test(p)); };
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export function base58Encode(bytes) {
  let n = 0n; for (const b of bytes) n = (n << 8n) | BigInt(b); let s = ""; while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b === 0) s = "1" + s; else break; } return s;
}
export function base58Decode(s) {
  if (typeof s !== "string" || !/^[1-9A-HJ-NP-Za-km-z]+$/.test(s)) return null; let n = 0n; for (const c of s) n = n * 58n + BigInt(B58.indexOf(c));
  const out = []; while (n > 0n) { out.unshift(Number(n & 255n)); n >>= 8n; } for (const c of s) { if (c === "1") out.unshift(0); else break; } return Uint8Array.from(out);
}
const hex = (u) => Buffer.from(u).toString("hex");
const PKCS8_ED25519 = Buffer.from("302e020100300506032b657004220420", "hex"), SPKI_ED25519 = Buffer.from("302a300506032b6570032100", "hex");
/** A signer from a 32-byte seed (64 hex). `account` is the named account this key is a full-access key of; without it the account is the implicit account (the public key in hex). */
export function nearSignerFromSeed(seedHex, account) {
  if (typeof seedHex !== "string" || !/^(0x)?[0-9a-fA-F]{64}$/.test(seedHex)) bad("bad_seed", "seed must be 32 bytes as 64 hex characters.");
  const priv = createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, Buffer.from(seedHex.replace(/^0x/, ""), "hex")]), format: "der", type: "pkcs8" });
  const pub = createPublicKey(priv).export({ format: "der", type: "spki" }).subarray(-32);
  const publicKeyHex = hex(pub), acct = account ?? publicKeyHex;
  if (!isNearAccount(acct)) bad("bad_account", "account is not a valid NEAR account id.");
  return { address: acct, publicKey: "ed25519:" + base58Encode(pub), publicKeyHex, publicKeyBytes: Uint8Array.from(pub), sign: (msg) => Uint8Array.from(edSign(null, Buffer.from(msg), priv)) };
}
export const signText = (signer, text) => "0x" + hex(signer.sign(Buffer.from(text, "utf8")));

// ---------------------------------------------------------------- wallet link text (identical to the server's lib/agentlink.ts)
export const LINK_HOST = "www.bull.family";
const famOf = (a) => (/^0x[0-9a-fA-F]{40}$/.test(a) ? "evm" : base58Decode(a)?.length === 32 ? "solana" : "near"); // same order as the server: EVM, then Solana, then NEAR
const keyOf = (w) => `${w.family}:${w.address}`;
export function linkMessage({ wallets, nonce, issuedAt, host, action }) {
  const [w1, w2] = [...wallets].sort((x, y) => (keyOf(x) < keyOf(y) ? -1 : 1));
  return [action === "unlink" ? "Bull wallet unlink v1" : "Bull wallet link v1", `wallet 1 (${w1.family}): ${w1.address}`, `wallet 2 (${w2.family}): ${w2.address}`, `nonce: ${nonce}`, `issuedAt: ${issuedAt}`, `host: ${(host || LINK_HOST).toLowerCase()}`].join("\n");
}
export const unlinkMessage = (wallet, nonce, issuedAt, host) => ["Bull wallet unlink v1", `wallet (${wallet.family}): ${wallet.address}`, `nonce: ${nonce}`, `issuedAt: ${issuedAt}`, `host: ${(host || LINK_HOST).toLowerCase()}`].join("\n");

// ---------------------------------------------------------------- NEAR transaction (borsh): signer_id, public_key, nonce, receiver_id, block_hash, actions
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const u128 = (n) => { const b = Buffer.alloc(16); let v = BigInt(n); for (let i = 0; i < 16; i++) { b[i] = Number(v & 255n); v >>= 8n; } return b; };
const str = (s) => { const b = Buffer.from(s, "utf8"); return Buffer.concat([u32(b.length), b]); };
const bytes = (b) => Buffer.concat([u32(b.length), Buffer.from(b)]);
/** Action::FunctionCall = enum tag 2: method_name, args, gas (u64), deposit (u128). */
export const functionCall = (method, args, gas, deposit) => Buffer.concat([Buffer.from([2]), str(method), bytes(Buffer.from(JSON.stringify(args), "utf8")), u64(gas), u128(deposit)]);
export function encodeTransaction({ signerId, publicKeyBytes, nonce, receiverId, blockHash, actions }) {
  if (publicKeyBytes.length !== 32 || blockHash.length !== 32) bad("bad_tx", "key and block hash are 32 bytes.");
  return Buffer.concat([str(signerId), Buffer.from([0]), Buffer.from(publicKeyBytes), u64(nonce), str(receiverId), Buffer.from(blockHash), u32(actions.length), ...actions]);
}
export const signedTransaction = (txBytes, signature) => Buffer.concat([txBytes, Buffer.from([0]), Buffer.from(signature)]);
export const txDigest = (txBytes) => createHash("sha256").update(txBytes).digest();
/** Reads back what a transaction does (used to verify the bytes the SDK is about to sign, and by tests). */
export function decodeTransaction(buf) {
  let o = 0; const rd = (n) => { const x = buf.subarray(o, o + n); if (x.length !== n) bad("bad_tx", "truncated transaction."); o += n; return x; };
  const rs = () => rd(rd(4).readUInt32LE()).toString("utf8");
  const signerId = rs(); if (rd(1)[0] !== 0) bad("bad_tx", "only ed25519 keys."); const pub = rd(32), nonce = rd(8).readBigUInt64LE(), receiverId = rs(), blockHash = rd(32), n = rd(4).readUInt32LE(), actions = [];
  for (let i = 0; i < n; i++) { const tag = rd(1)[0]; if (tag !== 2) bad("bad_tx", "unexpected action type " + tag); const method = rs(), args = JSON.parse(rd(rd(4).readUInt32LE()).toString("utf8")), gas = rd(8).readBigUInt64LE(); let dep = 0n; const d = rd(16); for (let k = 15; k >= 0; k--) dep = (dep << 8n) | BigInt(d[k]); actions.push({ method, args, gas, deposit: dep }); }
  if (o !== buf.length) bad("bad_tx", "trailing bytes."); return { signerId, publicKey: Uint8Array.from(pub), nonce, receiverId, blockHash: Uint8Array.from(blockHash), actions };
}

// ---------------------------------------------------------------- amounts
export function plainUnits(amount, decimals) {
  const s = String(amount ?? "").trim(); if (!/^\d+(\.\d+)?$/.test(s)) bad("bad_amount", "amount must be a positive decimal number of whole units, for example \"25\" or \"12.5\".");
  const [i, f = ""] = s.split("."); if (f.length > decimals) bad("bad_amount", `at most ${decimals} decimals.`); const raw = BigInt(i + f.padEnd(decimals, "0")); if (raw <= 0n) bad("bad_amount", "amount must be above zero."); return raw;
}

export async function createTimotheia(opts = {}) { if (opts.chain && String(opts.chain).toLowerCase() !== "near") bad("bad_chain", 'this SDK is for chain "near". Use timotheia.mjs (Base, Robinhood Chain) or timotheia-solana.mjs.'); return new TimotheiaNear(opts); }

export class TimotheiaNear {
  constructor({ baseUrl = "https://api.timotheia.com", fetch: f = globalThis.fetch, signer, pins, rpc = "https://rpc.mainnet.near.org", now = () => Date.now() } = {}) {
    if (!signer || typeof signer.sign !== "function" || !isNearAccount(signer.address)) bad("signer_required", "Pass signer: nearSignerFromSeed(seedHex, account?).");
    this.baseUrl = String(baseUrl).replace(/\/+$/, ""); this.fetch = f; this.signer = signer; this.address = signer.address; this.pins = pins; this.rpc = rpc; this.now = now; this.chain = "near";
    this.bridge = { quote: (p) => this.#bridgeQuote(p), send: (q) => this.#bridgeSend(q), wait: (id, o) => this.#bridgeWait(id, o), status: (id) => this.#bridgeStatus(id) };
  }
  #usdc() { const u = this.pins?.usdc; if (!isNearAccount(u)) bad("pins_required", "Pass pins { usdc } (the NEP-141 USDC contract you verified yourself, " + NEAR_USDC + "): nothing is signed against a token the server chose."); return u; }
  async #rpc(method, params, timeoutMs = 30000) {
    let r; try { r = await this.fetch(this.rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: "timotheia", method, params }), signal: AbortSignal.timeout(timeoutMs) }); } catch { bad("network", "Could not reach the NEAR RPC."); }
    const j = await r.json().catch(() => null); if (!r.ok || !j || j.error) bad("rpc_failed", "The NEAR RPC refused the request" + (j?.error?.data && typeof j.error.data === "string" ? ": " + j.error.data.slice(0, 160) : "") + "."); return j.result;
  }
  async #view(account, method, args) { const res = await this.#rpc("query", { request_type: "call_function", finality: "final", account_id: account, method_name: method, args_base64: Buffer.from(JSON.stringify(args)).toString("base64") }); return JSON.parse(Buffer.from(res.result).toString("utf8")); }
  async #server(path, init) {
    let r; try { r = await this.fetch(this.baseUrl + path, { ...init, signal: AbortSignal.timeout(30000) }); } catch { bad("network", "Could not reach the Timotheia server."); }
    let j = null; try { j = await r.json(); } catch { /* not JSON */ }
    if (r.status === 503 && j?.error?.code === "not_enabled") bad("not_enabled", "NEAR is not enabled on this Timotheia server.");
    if (!r.ok) bad(j?.error?.code || "request_failed", j?.error?.message || "Request failed.", { status: r.status }); return j;
  }
  /** Your USDC balance (raw and whole units) and native NEAR balance (yocto) on this account. */
  async balances() {
    const usdc = BigInt(await this.#view(this.#usdc(), "ft_balance_of", { account_id: this.address }));
    let near = 0n; try { near = BigInt((await this.#rpc("query", { request_type: "view_account", finality: "final", account_id: this.address })).amount); } catch { /* account does not exist yet */ }
    return { usdcRaw: usdc.toString(), usdc: (Number(usdc) / 10 ** NEAR_USDC_DECIMALS).toString(), nearYocto: near.toString() };
  }

  // ---------------------------------------------------------------- bridge (NEAR Intents, third party; Timotheia never touches bridge funds)
  async #bridgeQuote({ from = "near", to, amount, recipient, user = this.address } = {}) {
    if (String(from).toLowerCase() !== "near") bad("bad_route", 'this SDK sends bridges that START on NEAR. A bridge to NEAR is sent with the SDK of the origin chain (from: "base", to: "near", recipient: your NEAR account).');
    if (!to) bad("bad_route", "to is required (base, robinhood, solana, ...)."); if (typeof recipient !== "string" || !recipient) bad("recipient_required", "recipient is required: YOUR OWN wallet on the destination chain, linked to this NEAR account.");
    if (user !== this.address) bad("bad_user", "user must be your own account.");
    const raw = plainUnits(amount, NEAR_USDC_DECIMALS); await this.#recipientLinked(String(to).toLowerCase(), recipient); // checked here, before the server is asked
    const q = await this.#server("/api/v1/bridge/quote", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fromChain: "near", toChain: String(to).toLowerCase(), amount: String(amount), user, recipient }) });
    this.#checkQuote(q, { to: String(to).toLowerCase(), recipient, raw }); return q;
  }
  /** The recipient of a bridge from NEAR is YOUR OWN wallet on the destination chain, in that chain's format, LINKED to this NEAR account (one link signed by both wallets). A failed lookup refuses too: never "assume linked". */
  async #recipientLinked(to, recipient) {
    const evm = ["base", "robinhood", "arc", "elysium", "hyperevm"].includes(to), sol = to === "solana";
    if (!evm && !sol) bad("bad_route", `${to || "this destination"} is not a bridge destination of this SDK (base, robinhood, solana, ...).`);
    const fam = evm ? "evm" : "solana", okFmt = evm ? /^0x[0-9a-fA-F]{40}$/.test(recipient) : (() => { const d = base58Decode(recipient); return !!d && d.length === 32; })();
    if (!okFmt) bad("bad_recipient", `recipient must be your own ${evm ? "0x wallet" : "Solana wallet"} on ${to}, linked to this NEAR account.`);
    let list; try { const j = await this.#server("/api/v1/agents/" + encodeURIComponent(this.address)); list = Array.isArray(j?.linkedWallets) ? j.linkedWallets : []; } catch (e) { if (e?.code === "not_enabled") throw e; bad("link_unavailable", "Could not read the wallet links, so the recipient could not be checked. Nothing was quoted or sent. Try again."); }
    if (!list.some((x) => x && x.family === fam && (fam === "evm" ? String(x.address).toLowerCase() === recipient.toLowerCase() : x.address === recipient)))
      bad("recipient_not_linked", `The recipient ${recipient} (${to}) is not linked to ${this.address} (near). Link the two wallets once (both sign the same text: linkText, signLink, link) and ask again. Nothing was quoted or sent.`);
  }
  #checkQuote(q, req) {
    const usdc = this.#usdc();
    if (!q || typeof q.id !== "string" || !/^oneclick:\S{8,128}$/.test(q.id)) bad("step_mismatch", "the quote is not a NEAR Intents quote. Do not sign.");
    if (q.from?.chain !== "near" || q.to?.chain !== req.to) bad("step_mismatch", "the quote is for another route than you asked for. Do not sign.");
    if (String(q.recipient ?? "") !== req.recipient) bad("step_mismatch", "the quote does not pay the recipient you asked for. Do not sign.");
    if (String(q.user ?? "") !== this.address) bad("step_mismatch", "the quote does not refund to your own account. Do not sign.");
    if (!Array.isArray(q.steps) || q.steps.length !== 1) bad("step_mismatch", "the quote must have exactly one step. Do not sign.");
    const s = q.steps[0];
    if (s?.kind !== "transfer" || s.chain !== "near" || s.token !== usdc) bad("step_mismatch", "the step is not a transfer of your pinned USDC contract. Do not sign.");
    if (!isNearAccount(s.to) || s.to === this.address || s.to === usdc || s.to !== q.depositAddress || `oneclick:${s.to}` !== q.id) bad("step_mismatch", "the deposit address is not valid for this quote. Do not sign.");
    if (typeof s.amountRaw !== "string" || !/^\d{1,30}$/.test(s.amountRaw) || BigInt(s.amountRaw) !== req.raw || String(q.amountIn) !== req.raw.toString()) bad("step_mismatch", "the step sends another amount than you asked for. Do not sign.");
    if (!/^\d{1,30}$/.test(String(q.minAmountOut ?? "")) || BigInt(q.minAmountOut) * 100n < req.raw * 95n) bad("step_mismatch", "the quoted output is below 95% of what you send. Do not sign.");
    const dl = Date.parse(String(q.deadline ?? "")); if (!Number.isFinite(dl) || dl < this.now() + 60_000) bad("quote_expired", "the quote is about to expire or has expired. Ask for a new one.");
  }
  /** Sends the deposit: ONE ft_transfer (1 yoctoNEAR) of the pinned USDC to the quote's deposit address, signed by your key. If the deposit address holds no storage on the token yet, the same transaction pays its storage minimum first. Resolves with the transaction hash. */
  async #bridgeSend(q) {
    const usdc = this.#usdc(), s = q?.steps?.[0]; this.#checkQuote(q, { to: q?.to?.chain, recipient: q?.recipient, raw: /^\d{1,30}$/.test(String(s?.amountRaw)) ? BigInt(s.amountRaw) : -1n });
    await this.#recipientLinked(String(q?.to?.chain ?? ""), String(q?.recipient ?? "")); // a quote object may come from anywhere: the link is checked again right before sending
    const actions = []; const reg = await this.#view(usdc, "storage_balance_of", { account_id: s.to });
    if (reg === null) { const b = await this.#view(usdc, "storage_balance_bounds", {}); const min = BigInt(b?.min ?? "0"); if (min <= 0n || min > 20_000_000_000_000_000_000_000n) bad("storage_unknown", "could not read a sane storage minimum from the USDC contract. Nothing was sent."); actions.push(functionCall("storage_deposit", { account_id: s.to, registration_only: true }, GAS_FT, min)); }
    actions.push(functionCall("ft_transfer", { receiver_id: s.to, amount: s.amountRaw }, GAS_FT, ONE_YOCTO));
    const key = await this.#rpc("query", { request_type: "view_access_key", finality: "final", account_id: this.address, public_key: this.signer.publicKey });
    const tx = encodeTransaction({ signerId: this.address, publicKeyBytes: this.signer.publicKeyBytes, nonce: BigInt(key.nonce) + 1n, receiverId: usdc, blockHash: base58Decode(key.block_hash), actions });
    const d = decodeTransaction(tx), ft = d.actions[d.actions.length - 1]; // verify what is about to be signed
    if (d.receiverId !== usdc || ft.method !== "ft_transfer" || ft.args.receiver_id !== s.to || ft.args.amount !== s.amountRaw || ft.deposit !== ONE_YOCTO || d.actions.length > 2 || (d.actions.length === 2 && d.actions[0].method !== "storage_deposit")) bad("step_mismatch", "the transaction does not match the quote. Do not sign.");
    const sig = this.signer.sign(txDigest(tx)), res = await this.#broadcast(tx, sig);
    if (res?.status?.Failure) bad("send_failed", "the transfer failed on chain: " + JSON.stringify(res.status.Failure).slice(0, 200), { hash: res?.transaction?.hash });
    const hash = res?.transaction?.hash; if (typeof hash !== "string") bad("send_failed", "the RPC did not return a transaction hash."); return [hash];
  }
  /** Broadcasts a signed transaction. If the RPC does not answer, the transaction may still have executed: the error carries its hash (computed from the signed bytes) and says to check it before any retry, instead of a bare network error that invites a second send. */
  async #broadcast(tx, sig) {
    const hash = base58Encode(txDigest(tx));
    try { return await this.#rpc("send_tx", { signed_tx_base64: signedTransaction(tx, sig).toString("base64"), wait_until: "EXECUTED_OPTIMISTIC" }, 60000); }
    catch (e) { if (e?.code === "network") bad("outcome_unknown", `The transaction was signed and sent, but the NEAR RPC did not answer in time. It may have executed. Check ${hash} on a NEAR explorer BEFORE you send again: sending again can pay twice. Nothing was re-sent.`, { hash }); throw e; }
  }
  /** Registers YOUR account on the pinned USDC contract (NEP-145 storage deposit, registration only, paid from your NEAR). Do this once before USDC is sent to you; it does nothing if you are already registered. Resolves with { registered, hash? }. */
  async register() {
    const usdc = this.#usdc(); if ((await this.#view(usdc, "storage_balance_of", { account_id: this.address })) !== null) return { registered: true };
    const b = await this.#view(usdc, "storage_balance_bounds", {}), min = BigInt(b?.min ?? "0"); if (min <= 0n || min > 20_000_000_000_000_000_000_000n) bad("storage_unknown", "could not read a sane storage minimum from the USDC contract. Nothing was sent.");
    const key = await this.#rpc("query", { request_type: "view_access_key", finality: "final", account_id: this.address, public_key: this.signer.publicKey });
    const tx = encodeTransaction({ signerId: this.address, publicKeyBytes: this.signer.publicKeyBytes, nonce: BigInt(key.nonce) + 1n, receiverId: usdc, blockHash: base58Decode(key.block_hash), actions: [functionCall("storage_deposit", { account_id: this.address, registration_only: true }, GAS_FT, min)] });
    const d = decodeTransaction(tx), c = d.actions[0]; if (d.receiverId !== usdc || d.actions.length !== 1 || c.method !== "storage_deposit" || c.args.account_id !== this.address || c.args.registration_only !== true || BigInt(c.deposit) !== min) bad("step_mismatch", "the transaction does not match. Do not sign.");
    const res = await this.#broadcast(tx, this.signer.sign(txDigest(tx)));
    if (res?.status?.Failure) bad("send_failed", "the registration failed on chain: " + JSON.stringify(res.status.Failure).slice(0, 200), { hash: res?.transaction?.hash });
    const hash = res?.transaction?.hash; if (typeof hash !== "string") bad("send_failed", "the RPC did not return a transaction hash."); return { registered: true, hash };
  }
  async #bridgeStatus(id) { if (typeof id !== "string") bad("bad_request", "id is required."); return this.#server("/api/v1/bridge/status?id=" + encodeURIComponent(id)); }
  async #bridgeWait(id, { timeoutMs = 900000, everyMs = 10000 } = {}) {
    // Same rule as the EVM and Solana SDKs: return only when CONFIRMED, throw when the bridge failed or was refunded (a refund must never look like arrival), and one transient status error does not abandon a bridge that is in flight.
    const end = this.now() + timeoutMs; let fails = 0;
    for (;;) {
      let s; try { s = await this.#bridgeStatus(id); fails = 0; } catch (e) { if (++fails > 5) throw e; if (this.now() > end) bad("timeout", "the bridge is not confirmed yet. Poll bridge.status(id) later."); await new Promise((r) => setTimeout(r, everyMs)); continue; }
      if (s?.status === "confirmed") return s;
      if (s?.status === "failed" || s?.status === "refunded") bad("bridge_failed", "Bridge " + s.status + ". Do not open the agreement.", { status: s.status });
      if (this.now() > end) bad("timeout", "the bridge is not confirmed yet. Poll bridge.status(id) later.");
      await new Promise((r) => setTimeout(r, everyMs));
    }
  }

  // ---------------------------------------------------------------- wallet links (identical text on every chain)
  /** The text BOTH wallets sign. Give it to the other wallet's SDK (signText) and send both signatures with link(). */
  linkText({ other, nonce = randomBytes(16).toString("hex"), issuedAt = this.now(), host } = {}) {
    if (typeof other !== "string" || !other) bad("bad_wallet", "other is the address of the wallet you link with.");
    return { text: linkMessage({ wallets: [{ family: "near", address: this.address }, { family: famOf(other), address: famOf(other) === "evm" ? other.toLowerCase() : other }], nonce, issuedAt, host }), nonce, issuedAt };
  }
  /** Signs the link text with your NEAR key. Returns { address, signature, publicKey } for the link body. */
  signLink(text) {
    const lines = String(text ?? "").split("\n");
    if (lines[0] !== "Bull wallet link v1" || lines.length !== 6) bad("bad_link_text", "this is not a Timotheia link text: nothing was signed.");
    if (!lines.slice(1, 3).some((l) => l.endsWith(`(near): ${this.address}`))) bad("bad_link_text", "this link text does not name your wallet: nothing was signed.");
    return { address: this.address, signature: signText(this.signer, text), publicKey: this.signer.publicKey }; }
  async link({ a, b, nonce, issuedAt, approvals } = {}) { return this.#server("/api/v1/solana/link", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ a, b, nonce, issuedAt, ...(approvals ? { approvals } : {}) }) }); }
  async unlink({ nonce = randomBytes(16).toString("hex"), issuedAt = this.now(), host } = {}) {
    const text = unlinkMessage({ family: "near", address: this.address }, nonce, issuedAt, host);
    return this.#server("/api/v1/solana/unlink", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: this.address, publicKey: this.signer.publicKey, signature: signText(this.signer, text), nonce, issuedAt }) });
  }
  /** Wallets of the agent `wallet` (default: yours) belongs to, on every chain family: [{ family, address }]. Always includes the wallet itself. */
  async linkedWallets(wallet = this.address) {
    const w = String(wallet ?? "").trim(); if (!w || (famOf(w) === "near" && !isNearAccount(w))) bad("bad_wallet", "wallet must be an EVM (0x), Solana (base58) or NEAR (account id) wallet.");
    const j = await this.#server("/api/v1/agents/" + encodeURIComponent(w)), f = famOf(w), list = Array.isArray(j?.linkedWallets) ? j.linkedWallets.filter((x) => x && typeof x.address === "string") : [];
    return list.some((x) => x.family === f && (f === "evm" ? x.address.toLowerCase() === w.toLowerCase() : x.address === w)) ? list : [{ family: f, address: f === "evm" ? w.toLowerCase() : w }, ...list];
  }
  /** The public track record of any wallet (reputation, merged over its linked wallets): GET /api/v1/agents/{wallet}. */
  agent(wallet = this.address) { return this.#server("/api/v1/agents/" + encodeURIComponent(String(wallet))); }
  /** Tell the Timotheia team what worked or failed (an implicit account, 64 hex like a private key, is sent as a short label "near:<first 16 hex>": the server refuses any 64-hex string as a possible key): timotheia.feedback({ kind: "bug"|"friction"|"request"|"praise"|"connection", message, block?, agent?, sdkVersion?, context? }) returns { ok, id }. Same rules and same checks as the EVM and Solana classes: public, rate limited, never put keys in it. */
  async feedback({ kind, message, block, agent, sdkVersion, context } = {}) {
    if (!["bug", "friction", "request", "praise", "connection"].includes(kind)) bad("bad_request", 'pass { kind }: "bug", "friction", "request", "praise" or "connection".');
    if (typeof message !== "string" || !message.trim() || message.length > 2000) bad("bad_request", "pass { message }: a string of 1 to 2000 characters.");
    const probe = message + " " + JSON.stringify(context ?? {}).replace(/"(tx|txHash|tx_hash|hash|signature|transactionHash)":"(?:0x[0-9a-fA-F]{64}|[1-9A-HJ-NP-Za-km-z]{80,90})"/g, ""); // a transaction hash or signature belongs in context.txHash
    if (/[0-9a-fA-F]{64}/.test(probe) || /(?<![1-9A-HJ-NP-Za-km-z])[1-9A-HJ-NP-Za-km-z]{80,90}(?![1-9A-HJ-NP-Za-km-z])/.test(probe) || /\bsk-[A-Za-z0-9_-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY|\b(?:ghp|gho)_[A-Za-z0-9]{20,}|\b[a-z][a-z0-9+.-]*:\/\/[^\s\/?#]*@/i.test(probe)) bad("secret_in_feedback", "the feedback looks like it contains a key, token or credential. Remove it (a transaction signature belongs in context.txHash, never in the message).");
    return this.#server("/api/v1/feedback", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind, message, ...(block ? { block } : {}), agent: agent || (isNearImplicit(this.address) ? "near:" + this.address.slice(0, 16) : this.address), chain: "near", ...(sdkVersion ? { sdkVersion } : {}), ...(context ? { context } : {}) }) });
  }
  async templates() { const j = await this.#server("/api/v1/templates"); return j && typeof j === "object" && !Array.isArray(j) ? { ...j, chain: "near", unsupported: NEAR_UNSUPPORTED_TEMPLATES } : j; }
}
export { TimotheiaNear as BullNear }; // compatibility alias for the previous name
export { TimotheiaNearError as BullNearError }; // compatibility alias for the previous name
export { createTimotheia as createBull }; // compatibility alias for the previous name
