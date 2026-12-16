// SandboxTimotheia: an SDK-shaped client for the sandbox. It talks REST only (fetch), so the same code runs against the in-process simulator (sim.fetch),
// the local server (npx timotheia-sim) and the hosted sandbox (https://api.timotheia.com/api/v1/sandbox). Method names follow the Timotheia SDK (agree, attest, release, refund, deal, stream, open, fund ...).
// Nothing is signed: the sandbox needs no keys. The "wallet" is an address; transactions the API returns are sent by POST <base>/sandbox/send as that address.
export class SandboxError extends Error {
  constructor(status, error) { super(error?.message || `Timotheia sandbox ${status}`); this.status = status; this.code = error?.code; this.fix = error?.fix; this.error = error; }
}
const DEFAULT_BASE = "https://api.timotheia.com/api/v1/sandbox";

export class SandboxTimotheia {
  /** @param {{ baseUrl?: string, fetch?: Function, address: string, chain?: string }} o  baseUrl ends at the API root: ".../api/v1" (local) or ".../api/v1/sandbox" (hosted). */
  constructor({ baseUrl = DEFAULT_BASE, fetch: f = globalThis.fetch, address, chain = "robinhood" } = {}) {
    if (!address) throw new Error("pass { address }: the wallet this client acts as.");
    this.base = String(baseUrl).replace(/\/$/, ""); this.f = f; this.address = address; this.chainName = String(chain).toLowerCase();
  }
  async #req(method, path, body, who) {
    const r = await this.f(this.base + path, { method, headers: { "content-type": "application/json", ...(who ? { "x-timotheia-address": who } : {}) }, ...(method === "POST" ? { body: JSON.stringify(body || {}) } : {}) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new SandboxError(r.status, j?.error);
    return j;
  }
  get(path) { return this.#req("GET", path); }
  post(path, body, who) { return this.#req("POST", path, body, who); }
  #q(path) { return path + (path.includes("?") ? "&" : "?") + "chain=" + this.chainName; }
  #b(b) { return { ...b, chain: this.chainName }; }

  // ---- wallet, funds, clock ----
  faucet(o = {}) { return this.post("/sandbox/faucet", { wallet: this.address, chain: this.chainName, ...o }); }
  balances(wallet = this.address) { return this.get(`/sandbox/balances?wallet=${encodeURIComponent(wallet)}&chain=${this.chainName}`); }
  advance(seconds) { return this.post("/sandbox/advance", { seconds }); }
  /** Sends a transaction (a step's `transaction`, an action, a release or refund transaction) as its `from` wallet. */
  async send(tx) { const r = await this.post("/sandbox/send", { transaction: tx?.transaction || tx }); return r; }
  async #sendAll(steps) { const evs = []; let last; for (const s of steps) { last = await this.send(s.transaction); evs.push(...(last.events || [])); } return { last, events: evs }; }

  // ---- discovery ----
  info() { return this.get("/"); }
  blocks(o = {}) { return this.get("/blocks" + (o.id ? `?id=${encodeURIComponent(o.id)}` : o.chain ? `?chain=${encodeURIComponent(o.chain)}` : "")); }
  templates() { return this.get(this.#q("/templates")); }
  plan(o) { return this.post("/settle-plan", { buyer: this.address, ...o, constraints: { chain: this.chainName, ...(o?.constraints || {}) } }); }

  // ---- agreements ----
  /** Locks funds against conditions. Returns the agreement id (string), like timotheia.agree. */
  async agree({ payee, asset, amount, terms, expiryHours, conditions, ref }) {
    const q = await this.post("/agreements", this.#b({ payer: this.address, payee, asset, amount, terms, expiryHours, conditions, ...(ref ? { ref } : {}) }));
    const { events } = await this.#sendAll(q.steps);
    const e = events.find((x) => x.name === "AgreementCreated"); if (!e) throw new Error("AgreementCreated event not found.");
    return String(e.args.id);
  }
  agreement(id) { return this.get(this.#q("/agreements/" + encodeURIComponent(String(id)))); }
  /** Sends every pending action of this wallet on an agreement: attest (confirm), vote or, with { object: true }, the objection of an unless or veto window. */
  async attest(id, { object = false } = {}) {
    const a = await this.agreement(id);
    const mine = a.conditions.flatMap((c) => c.actions).filter((x) => String(x.from).toLowerCase() === this.address.toLowerCase() && (object ? x.name === "object" : x.name !== "object"));
    if (!mine.length) throw new Error("Nothing to " + (object ? "object to" : "confirm") + " from this wallet.");
    const hashes = []; for (const x of mine) hashes.push((await this.send(x)).transactionHash); return hashes;
  }
  object(id) { return this.attest(id, { object: true }); }
  async release(id) { const a = await this.agreement(id); if (!a.releaseTransaction) throw new Error("Not releasable yet: " + a.conditions.filter((c) => !c.met).map((c) => c.type).join(", ")); return (await this.send(a.releaseTransaction)).transactionHash; }
  async refund(id) { const a = await this.agreement(id); if (!a.refundTransaction) throw new Error("Not refundable yet."); return (await this.send(a.refundTransaction)).transactionHash; }
  feed(o = {}) { return this.get("/agreements?" + new URLSearchParams({ chain: this.chainName, ...o })); }
  /** One call for a standard deal. Returns the agreement id, an array of ids for milestones, recurring_payment and split_payment. */
  async deal(template, params) {
    const q = await this.post("/templates", this.#b({ ...params, template, payer: this.address }));
    const { events } = await this.#sendAll(q.steps);
    const ids = events.filter((x) => x.name === "AgreementCreated").map((x) => String(x.args.id));
    return ["milestones", "recurring_payment", "split_payment"].includes(template) ? ids : ids[0];
  }

  // ---- streams ----
  get stream() {
    const self = this;
    return {
      async create(p) { const q = await self.post("/streams", self.#b({ payer: self.address, ...p })); const { events } = await self.#sendAll(q.steps); return String(events.find((x) => x.name === "StreamCreated").args.id); },
      status: (id) => self.get(self.#q("/streams/" + encodeURIComponent(String(id)))),
      async withdraw(id) { const s = await this.status(id); if (!s.withdrawTransaction) throw new Error("Nothing to withdraw yet."); return (await self.send(s.withdrawTransaction)).transactionHash; },
      async cancel(id) { const s = await this.status(id); if (!s.cancelTransaction) throw new Error("Not cancellable."); return (await self.send(s.cancelTransaction)).transactionHash; },
      async pause(id) { const s = await this.status(id); if (!s.pauseTransaction) throw new Error("Not pausable from this wallet."); return (await self.send(s.pauseTransaction)).transactionHash; },
      async resume(id) { const s = await this.status(id); if (!s.resumeTransaction) throw new Error("Not resumable from this wallet."); return (await self.send(s.resumeTransaction)).transactionHash; },
    };
  }

  // ---- delivery vs payment ----
  /** Opens a deal as the buyer and returns its id; fund() deposits this wallet's side. */
  async open({ seller, sellToken, sellAmount, payAsset, payAmount, deadlineHours }) { const d = await this.post("/settle", this.#b({ buyer: this.address, seller, sellToken, sellAmount, payAsset, payAmount, deadlineHours })); return String(d.id); }
  status(dealId) { return this.get(this.#q("/deals/" + encodeURIComponent(String(dealId)))); }
  async fund(dealId) {
    const d = await this.status(dealId), mine = d.steps.filter((s) => String(s.transaction.from).toLowerCase() === this.address.toLowerCase());
    if (!mine.length) throw new Error("Nothing to deposit from this wallet."); const { last } = await this.#sendAll(mine); return last.transactionHash;
  }
  async waitSettled(dealId) { const d = await this.status(dealId); return d.status === "settled" ? d : null; }

  // ---- RFQ ----
  get rfq() {
    const self = this;
    return {
      create: (p) => self.post("/rfqs", self.#b(p), self.address),
      list: (o = {}) => self.get("/rfqs" + (o.chain === undefined ? "?chain=" + self.chainName : "?chain=" + o.chain)),
      quotes: (rfqId) => self.get(`/rfqs/${rfqId}/quotes`),
      quote: (rfqId, p) => self.post(`/rfqs/${rfqId}/quotes`, p, self.address),
      accept: (quoteId) => self.post(`/quotes/${quoteId}/accept`, {}, self.address),
      reject: (quoteId) => self.post(`/quotes/${quoteId}/reject`, {}, self.address),
    };
  }
}
