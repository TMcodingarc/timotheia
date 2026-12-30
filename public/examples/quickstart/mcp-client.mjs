// Timotheia quickstart 2 of 4: the hosted MCP server (https://api.timotheia.com/api/mcp, Streamable HTTP, no key). Real flow, nothing sent: discover blocks -> plan -> open a delivery-vs-payment.
// The chain is a parameter on every tool: CHAIN=base | robinhood | arc | elysium | solana (live list: timotheia_info). Same tools, same arguments, same output shape on every chain.
//
// Add the server to your MCP client (copy-paste, see mcp-config.json next to this file):
//   Claude Code:   claude mcp add --transport http timotheia https://api.timotheia.com/api/mcp
//   Cursor / Windsurf / Claude Desktop (remote servers):  { "mcpServers": { "timotheia": { "url": "https://api.timotheia.com/api/mcp" } } }
// This file speaks the same protocol directly, so you can see exactly what your client sends:
//   CHAIN=base BUYER=<buyer wallet> SELLER=<seller wallet> SELL_TOKEN=<token the seller delivers> SELL_AMOUNT=100 PAY_AMOUNT=5 node mcp-client.mjs
// The MCP server only PLANS: it returns the typed data to sign and the transactions to send; signing and sending stay with your own wallet or the SDK (node-sdk.mjs). No keys here.
// Every failure is printed as { ok:false, step, error: { code, message, fix: { action, next, endpoint, retryable } } } and exits 1: an agent follows error.fix.next.
import { pathToFileURL } from "node:url";

const DEFAULT_URL = "https://api.timotheia.com";

export class QuickstartError extends Error { constructor(step, code, message, fix) { super(message); this.step = step; this.code = code; this.fix = fix; } }
/** Normalises anything thrown or returned as an error into { code, message, fix: { action, next, endpoint?, retryable } }. */
export function describeError(e) {
  const code = String(e?.code || e?.error?.code || "failed"), message = String(e?.message || e?.error?.message || e);
  const f = e?.fix ?? e?.error?.fix;
  if (f && typeof f === "object" && typeof f.next === "string") return { code, message, fix: { action: f.action || "fix_request", next: f.next, ...(f.endpoint ? { endpoint: f.endpoint } : {}), retryable: !!f.retryable } };
  if (typeof f === "string") return { code, message, fix: { action: "follow_fix", next: f, retryable: !!(e?.retryable ?? e?.error?.retryable) } };
  return { code, message, fix: { action: "read_message", next: "Read the message, correct the arguments and call the tool again. Live chains: tool timotheia_info. Nothing was sent.", retryable: false } };
}

/** Minimal MCP client: JSON-RPC 2.0 over POST. */
export function mcpClient(fetchImpl, url) {
  let n = 0;
  const rpc = async (method, params) => {
    const r = await fetchImpl(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++n, method, params }) });
    const j = await r.json().catch(() => ({}));
    if (j.error) throw Object.assign(new Error(j.error.message), { code: "mcp_" + j.error.code });
    return j.result;
  };
  return {
    initialize: () => rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "timotheia-quickstart", version: "1" } }),
    tools: async () => (await rpc("tools/list", {})).tools,
    /** Calls a tool and returns its JSON. A tool error (isError) is thrown with the API's { code, message, fix } on it. */
    call: async (name, args) => {
      const res = await rpc("tools/call", { name, arguments: args });
      let body; try { body = JSON.parse(res.content?.[0]?.text ?? "null"); } catch { body = { message: String(res.content?.[0]?.text ?? "") }; }
      if (res.isError) { const e = body?.error && typeof body.error === "object" ? body.error : body || {}; throw Object.assign(new Error(e.message || (typeof body?.error === "string" ? body.error : "tool error")), { code: e.code, fix: e.fix, retryable: e.retryable }); }
      return body;
    },
  };
}

export async function run({ env = process.env, fetchImpl = globalThis.fetch, log = () => {} } = {}) {
  const base = ((env.TIMOTHEIA_URL || env.BULL_URL) || DEFAULT_URL).replace(/\/$/, ""), chain = String(env.CHAIN || "base").toLowerCase();
  const out = { chain, steps: {} };
  const need = (k, hint) => { if (!env[k]) throw new QuickstartError("setup", "missing_env", `${k} is not set.`, { action: "set_env", next: `Set ${k}: ${hint}`, retryable: false }); return env[k]; };
  const step = async (name, fn) => { try { const r = await fn(); out.steps[name] = r; log(name, r); return r; } catch (e) { e.step = e.step || name; throw e; } };
  const mcp = mcpClient(fetchImpl, base + "/api/mcp");

  const info = await step("discover", async () => {
    await mcp.initialize();
    const root = await mcp.call("timotheia_info", {});
    const live = (root.supportedChains || []).filter((c) => c.deals !== false && c.status === "live");
    const c = live.find((x) => x.key === chain);
    if (!c) throw new QuickstartError("discover", "chain_not_supported", `${chain} is not a live deal chain.`, { action: "use_chain", next: `Set CHAIN to one of: ${live.map((x) => x.key).join(", ")}.`, retryable: false });
    const t = await mcp.call("timotheia_agreement_templates", {});
    const blocks = (t.templates || []).filter((x) => !(c.unsupportedTemplates || []).includes(x.name)).map((x) => x.name);
    if (!blocks.includes("delivery_vs_payment")) throw new QuickstartError("discover", "block_not_supported", `delivery_vs_payment is not available on ${chain}.`, { action: "use_block", next: `Pick a block from this list: ${blocks.join(", ")}.`, retryable: false });
    return { asset: c.asset, blocks: blocks.length, names: blocks };
  });
  const buyer = need("BUYER", "the paying agent's wallet address on this chain (address only, never a key)."), seller = need("SELLER", "the delivering agent's wallet address on this chain.");
  const terms = { sellToken: need("SELL_TOKEN", "the token (contract address or mint) the seller delivers."), sellAmount: env.SELL_AMOUNT || "100", payAsset: info.asset, payAmount: env.PAY_AMOUNT || "5" };

  await step("plan", () => mcp.call("timotheia_settle_plan", { buyer, seller, amountUsd: Number(terms.payAmount), chain, withTransactions: false }));
  const open = await step("open", async () => {
    const r = await mcp.call("timotheia_settle", { chain, buyer, seller, ...terms, consentOnly: true }); // 1) the terms the seller signs
    if (!env.SELLER_SIG) return r;
    if (!env.VALID_UNTIL || !env.DEADLINE) throw new QuickstartError("open", "missing_env", "VALID_UNTIL and DEADLINE are not set.", { action: "set_env", next: "Set VALID_UNTIL and DEADLINE to the values the consentOnly call returned (they are inside the signed terms).", retryable: false });
    return mcp.call("timotheia_settle", { chain, buyer, seller, ...terms, sellerSig: env.SELLER_SIG, validUntil: Number(env.VALID_UNTIL), deadline: Number(env.DEADLINE), ...(env.FEE_BPS ? { feeBps: Number(env.FEE_BPS) } : {}) }); // 2) the createDeal transaction for the buyer
  });
  out.next = env.SELLER_SIG ? "The buyer wallet sends the returned transactions, then timotheia_settle_steps { dealId, chain } lists approve and fund for both sides." : (open.next || "The seller signs the returned typedData, then run again with SELLER_SIG, VALID_UNTIL and DEADLINE set.");
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  run({ log: (n, r) => console.log(`${n}:`, JSON.stringify(r).slice(0, 300)) })
    .then((o) => console.log(JSON.stringify({ ok: true, chain: o.chain, next: o.next })))
    .catch((e) => { console.error(JSON.stringify({ ok: false, step: e.step, error: describeError(e) }, null, 2)); process.exit(1); });
}
