// MCP (Streamable HTTP JSON-RPC) for the simulator: tools/list and tools/call with the same tool names and argument names as the live Timotheia MCP server
// (https://api.timotheia.com/api/mcp) for the core flows, plus three sandbox tools (timotheia_sandbox_*) that stand in for the wallet: faucet, send, advance.
// A tool answers with the JSON of the REST route it maps to; an error is { isError: true } with { error: { code, message, fix } }.
import { SimError } from "./util.mjs";

const str = (description) => ({ type: "string", description });
const num = (description) => ({ type: "number", description });
const CH = str("Chain key (GET /api/v1 lists them). Default: robinhood.");
const ADDR = str("The acting wallet (the sandbox needs no signature).");
const T = (name, description, props, required, call) => ({ name, description, inputSchema: { type: "object", properties: props, required }, call });
const COND = { type: "array", description: "1 to 8 conditions, all must be true. Each: {type:\"time_after\", afterHours|at} | {type:\"attest\", by} | {type:\"unless\", by, afterHours|at} | {type:\"veto\", by, afterHours, attestIndex} | {type:\"quorum\", by:[...], k} | {type:\"deal_settled\", dealId}.", items: { type: "object" } };
const withChain = (a) => (a.chain ? "?chain=" + encodeURIComponent(String(a.chain)) : "");
const pick = (a, ks) => Object.fromEntries(ks.filter((k) => a[k] !== undefined).map((k) => [k, a[k]]));

export const TOOL_DEFS = [
  T("timotheia_info", "Chains, fees and the sandbox endpoints (simulation).", {}, [], (s) => s.info()),
  T("timotheia_blocks", "The Timotheia block catalog (the same ids as the live API).", { id: str("A block id."), chain: CH }, [], (s, a) => s.rest("GET", "/blocks" + (a.id ? `?id=${encodeURIComponent(a.id)}` : a.chain ? `?chain=${encodeURIComponent(a.chain)}` : ""))),
  T("timotheia_agreement_templates", "The templates (blocks) and the fields each needs.", {}, [], (s) => s.rest("GET", "/templates")),
  T("timotheia_agreement_from_template", "Open a standard agreement from a block (template). Returns the steps to send (use timotheia_sandbox_send).", { template: str("Template name."), payer: str("Payer wallet."), payee: str("Payee wallet."), amount: str("Whole units."), asset: str("Stablecoin alias or token."), arbiter: str("Arbiter wallet."), arbiters: { type: "array", items: { type: "string" }, description: "Panel arbiters." }, k: num("Panel threshold."), windowHours: num("Window in hours."), afterHours: num("Hours until unlock."), milestones: num("Number of milestones."), expiryHours: num("Hours until refundable."), terms: str("The deal in plain words."), chain: CH }, ["template", "payer", "payee", "amount"], (s, a) => s.rest("POST", "/templates", a)),
  T("timotheia_agreement_create", "Programmable escrow: returns the approve and createAgreement steps (use timotheia_sandbox_send).", { payer: str("Payer wallet."), payee: str("Payee wallet."), asset: str("Stablecoin alias or token."), amount: str("Whole units."), expiryHours: num("Hours until refundable (default 72)."), terms: str("The deal in plain words."), conditions: COND, chain: CH }, ["payer", "payee", "amount", "conditions"], (s, a) => s.rest("POST", "/agreements", pick(a, ["payer", "payee", "asset", "amount", "expiryHours", "terms", "conditions", "chain"]))),
  T("timotheia_agreement_status", "Read an agreement: conditions, who it waits on, release and refund transactions.", { agreementId: str("Agreement id."), chain: CH }, ["agreementId"], (s, a) => s.rest("GET", `/agreements/${encodeURIComponent(a.agreementId)}${withChain(a)}`)),
  T("timotheia_agreement_feed", "Find agreements (your inbox): filter by payee, payer, waitingOn, ready.", { payee: str("Only deals that pay this wallet."), payer: str("Only deals this wallet funded."), waitingOn: str("Wallet that still has to act."), ready: str("1 = only ready deals."), status: str("open | released | refunded | all."), chain: CH }, [], (s, a) => s.rest("GET", "/agreements?" + new URLSearchParams(Object.fromEntries(Object.entries(pick(a, ["payee", "payer", "waitingOn", "ready", "status", "chain"])).map(([k, v]) => [k, String(v)]))))),
  T("timotheia_stream_create", "Pay per second: returns the (approve and) createStream steps.", { payer: str("Payer wallet."), payee: str("Payee wallet."), amount: str("Total, whole units."), token: str("Stablecoin alias or token."), durationDays: num("Days."), durationSeconds: num("Seconds."), startAt: num("Unix time in the future."), arbiter: str("Third wallet that can pause."), chain: CH }, ["payer", "payee", "amount"], (s, a) => s.rest("POST", "/streams", pick(a, ["payer", "payee", "amount", "token", "durationDays", "durationSeconds", "startAt", "arbiter", "chain"]))),
  T("timotheia_stream_status", "Read a stream: vested, withdrawn, withdrawable and the withdraw, cancel, pause, resume transactions.", { streamId: str("Stream id."), chain: CH }, ["streamId"], (s, a) => s.rest("GET", `/streams/${encodeURIComponent(a.streamId)}${withChain(a)}`)),
  T("timotheia_settle_plan", "Say what you want, get how: chain and steps decided for you.", { buyer: str("Buyer wallet."), seller: str("Seller wallet."), amountUsd: num("Amount in USD."), template: str("Template."), arbiter: str("Arbiter."), terms: str("Terms."), constraints: { type: "object", description: "{chain?}" }, policy: { type: "object", description: "{maxUsd, allowedChains, ...}" } }, ["buyer", "seller"], (s, a) => s.rest("POST", "/settle-plan", a)),
  T("timotheia_settle", "Delivery vs payment: returns the deposit steps of both sides; when both are in, the swap settles at once.", { buyer: str("Buyer wallet."), seller: str("Seller wallet."), sellToken: str("Token the seller delivers."), sellAmount: str("Whole units."), payAsset: str("Stablecoin alias or token."), payAmount: str("Whole units."), deadlineHours: num("Deadline in hours."), chain: CH }, ["buyer", "seller", "sellToken", "sellAmount", "payAmount"], (s, a) => s.rest("POST", "/settle", pick(a, ["buyer", "seller", "sellToken", "sellAmount", "payAsset", "payAmount", "deadlineHours", "chain"]))),
  T("timotheia_get_deal", "Read a delivery-vs-payment deal.", { dealId: str("Deal id."), chain: CH }, ["dealId"], (s, a) => s.rest("GET", `/deals/${encodeURIComponent(a.dealId)}${withChain(a)}`)),
  T("timotheia_list_rfqs", "Open requests for quotes.", { chain: CH }, [], (s, a) => s.rest("GET", "/rfqs" + (a.chain ? "?chain=" + encodeURIComponent(a.chain) : ""))),
  T("timotheia_create_rfq", "Post a request for quotes (buyer).", { address: ADDR, token: str("Token the buyer wants."), sizeUsd: num("Size in USD."), symbol: str("Symbol."), windowMin: num("Window in minutes."), maxPrice: str("Max price."), chain: CH }, ["address", "token", "sizeUsd"], (s, a) => s.rest("POST", "/rfqs", pick({ ...a, sizeUsd: Number(a.sizeUsd) }, ["token", "sizeUsd", "symbol", "windowMin", "maxPrice", "chain"]), a.address)),
  T("timotheia_get_quotes", "Quotes on a request.", { address: ADDR, rfqId: str("RFQ id.") }, ["address", "rfqId"], (s, a) => s.rest("GET", `/rfqs/${encodeURIComponent(a.rfqId)}/quotes`)),
  T("timotheia_send_quote", "Quote a request (seller).", { address: ADDR, rfqId: str("RFQ id."), tokens: str("Tokens offered."), price: str("Price per token in the stablecoin.") }, ["address", "rfqId", "tokens", "price"], (s, a) => s.rest("POST", `/rfqs/${encodeURIComponent(a.rfqId)}/quotes`, { tokens: String(a.tokens), price: String(a.price) }, a.address)),
  T("timotheia_accept_quote", "Accept a quote (buyer): opens the delivery-vs-payment deal.", { address: ADDR, quoteId: str("Quote id.") }, ["address", "quoteId"], (s, a) => s.rest("POST", `/quotes/${encodeURIComponent(a.quoteId)}/accept`, {}, a.address)),
  T("timotheia_reject_quote", "Reject a quote (buyer).", { address: ADDR, quoteId: str("Quote id.") }, ["address", "quoteId"], (s, a) => s.rest("POST", `/quotes/${encodeURIComponent(a.quoteId)}/reject`, {}, a.address)),
  // sandbox-only: stand in for the wallet and the clock
  T("timotheia_sandbox_faucet", "Sandbox only: simulated funds for a wallet.", { wallet: str("Wallet."), chain: CH, amount: str("Stablecoin amount (default 1000)."), gas: str("Gas coin amount (default 1).") }, ["wallet"], (s, a) => s.rest("POST", "/sandbox/faucet", pick(a, ["wallet", "chain", "amount", "gas"]))),
  T("timotheia_sandbox_send", "Sandbox only: sends a transaction returned by a Timotheia call, as its `from` wallet (stands in for the wallet).", { transaction: { type: "object", description: "The `transaction` of a step, or an action or release transaction." } }, ["transaction"], (s, a) => s.rest("POST", "/sandbox/send", { transaction: a.transaction })),
  T("timotheia_sandbox_advance", "Sandbox only: moves the simulated clock forward (windows, milestones, vesting).", { seconds: num("Seconds to advance.") }, ["seconds"], (s, a) => s.rest("POST", "/sandbox/advance", { seconds: Number(a.seconds) })),
];

export const toolList = () => TOOL_DEFS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));

/** JSON-RPC 2.0. `sim.rest` is wired by index.mjs to the REST handler of the same simulator. */
export async function handleMcp(sim, m, origin) {
  const id = m?.id, reply = (result) => ({ jsonrpc: "2.0", id, result }), fail = (code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });
  if (Array.isArray(m)) return Promise.all(m.map((x) => handleMcp(sim, x, origin)));
  if (!m || m.jsonrpc !== "2.0" || typeof m.method !== "string") return fail(-32600, "Invalid request");
  if (id === undefined) return null;
  switch (m.method) {
    case "initialize": return reply({ protocolVersion: String(m.params?.protocolVersion || "2025-06-18"), capabilities: { tools: { listChanged: false } }, serverInfo: { name: "timotheia-sandbox", title: "Timotheia sandbox (simulation)", version: "1.0.0" }, instructions: "Simulation of the Timotheia layer: no real funds, no chain. Same tool names and arguments as the live Timotheia MCP server for the core flows; timotheia_sandbox_* tools stand in for the wallet and the clock." });
    case "ping": return reply({});
    case "tools/list": return reply({ tools: toolList() });
    case "tools/call": {
      const t = TOOL_DEFS.find((x) => x.name === String(m.params?.name || ""));
      if (!t) return fail(-32602, `Unknown tool: ${m.params?.name}`);
      const a = m.params?.arguments || {};
      const missing = t.inputSchema.required.filter((k) => a[k] === undefined || a[k] === "");
      try {
        if (missing.length) throw new SimError("bad_request", `Missing: ${missing.join(", ")}.`);
        const body = await t.call({ rest: (method, path, b, who) => sim.rest(method, path, b, who, origin), info: () => sim.rest("GET", "", undefined, undefined, origin) }, a);
        return reply({ content: [{ type: "text", text: JSON.stringify(body) }] });
      } catch (e) {
        const j = e instanceof SimError ? { error: e.toJSON() } : e?.__body || { error: { code: "bad_request", message: String(e?.message || e), fix: { action: "fix_request", next: "Correct the arguments and call the tool again.", retryable: false } } };
        return reply({ isError: true, content: [{ type: "text", text: JSON.stringify(j) }] });
      }
    }
    case "resources/list": return reply({ resources: [] });
    case "prompts/list": return reply({ prompts: [] });
    default: return fail(-32601, `Method not found: ${m.method}`);
  }
}
