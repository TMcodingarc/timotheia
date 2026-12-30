// Timotheia quickstart 3 of 4: framework-agnostic tool calling. Generates OpenAI-style and Anthropic-style tool definitions from Timotheia's live MCP tool list, executes the tool calls a model
// returns (either format), and runs the real flow end to end with those calls: discover blocks -> plan -> open a delivery-vs-payment. Works with any LLM API or agent framework that takes function/tool JSON.
// The chain is a parameter of every tool: CHAIN=base | robinhood | arc | elysium | solana. Same tools, same arguments, same output on every chain. Nothing is sent, no key is used.
//
//   CHAIN=base BUYER=<buyer wallet> SELLER=<seller wallet> SELL_TOKEN=<token the seller delivers> SELL_AMOUNT=100 PAY_AMOUNT=5 node tool-calling.mjs
//   node tool-calling.mjs --print openai      (or: anthropic)   prints the tool definitions to paste into your own request
//
// Wire it to a model (any provider):
//   const tools = openaiTools(await listTools(fetch, BASE));            // POST /chat/completions { model, messages, tools }
//   for (const c of message.tool_calls) messages.push({ role: "tool", tool_call_id: c.id, content: JSON.stringify(await executeToolCall(fetch, BASE, c)) });
//   const tools = anthropicTools(await listTools(fetch, BASE));         // POST /v1/messages { model, messages, tools }
//   for (const b of content.filter((x) => x.type === "tool_use")) results.push({ type: "tool_result", tool_use_id: b.id, content: JSON.stringify(await executeToolCall(fetch, BASE, b)) });
// A failed tool returns { error: { code, message, fix: { action, next, endpoint, retryable } } }: give it to the model as the tool result, it follows error.fix.next.
import { pathToFileURL } from "node:url";

const DEFAULT_URL = "https://api.timotheia.com";
/** The tools of this flow. TOOLS=all passes every Timotheia tool (about 40) instead. */
export const QUICKSTART_TOOLS = ["timotheia_info", "timotheia_agreement_templates", "timotheia_recipes", "timotheia_settle_plan", "timotheia_settle", "timotheia_settle_steps", "timotheia_agreement_from_template", "timotheia_agent_reputation", "timotheia_get_deal"];

export class QuickstartError extends Error { constructor(step, code, message, fix) { super(message); this.step = step; this.code = code; this.fix = fix; } }
export function describeError(e) {
  const code = String(e?.code || e?.error?.code || "failed"), message = String(e?.message || e?.error?.message || e);
  const f = e?.fix ?? e?.error?.fix;
  if (f && typeof f === "object" && typeof f.next === "string") return { code, message, fix: { action: f.action || "fix_request", next: f.next, ...(f.endpoint ? { endpoint: f.endpoint } : {}), retryable: !!f.retryable } };
  if (typeof f === "string") return { code, message, fix: { action: "follow_fix", next: f, retryable: !!(e?.retryable ?? e?.error?.retryable) } };
  return { code, message, fix: { action: "read_message", next: "Read the message, correct the arguments and call the tool again. Live chains: tool timotheia_info. Nothing was sent.", retryable: false } };
}

let rpcId = 0;
const rpc = async (fetchImpl, base, method, params) => {
  const r = await fetchImpl(base + "/api/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }) });
  const j = await r.json().catch(() => ({}));
  if (j.error) throw Object.assign(new Error(j.error.message), { code: "mcp_" + j.error.code });
  return j.result;
};
/** The live MCP tool list: [{ name, description, inputSchema }]. */
export const listTools = async (fetchImpl, base) => (await rpc(fetchImpl, base, "tools/list", {})).tools;
/** OpenAI-style (Chat Completions / Responses / OpenAI-compatible APIs): [{ type: "function", function: { name, description, parameters } }]. */
export const openaiTools = (tools) => tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema || { type: "object", properties: {} } } }));
/** Anthropic-style (Messages API): [{ name, description, input_schema }]. */
export const anthropicTools = (tools) => tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema || { type: "object", properties: {} } }));
/** Runs ONE tool call exactly as a model returned it: OpenAI { id, function: { name, arguments: "<json>" } } or Anthropic { id, name, input }. Returns the JSON result, or { error: { code, message, fix } } (never throws on a tool error). */
export async function executeToolCall(fetchImpl, base, call) {
  const name = call.function?.name ?? call.name;
  let args = call.function ? call.function.arguments : call.input;
  if (typeof args === "string") { try { args = JSON.parse(args || "{}"); } catch { return { error: { code: "bad_arguments", message: "Tool arguments are not valid JSON.", fix: { action: "fix_request", next: "Send the arguments as one JSON object that matches the tool's parameters.", retryable: false } } }; } }
  let res;
  try { res = await rpc(fetchImpl, base, "tools/call", { name, arguments: args || {} }); }
  catch (e) { return { error: { code: e.code || "mcp_error", message: e.message, fix: { action: "fix_request", next: "Call a tool from the tool list with its listed arguments.", retryable: false } } }; }
  let body; try { body = JSON.parse(res.content?.[0]?.text ?? "null"); } catch { body = { message: String(res.content?.[0]?.text ?? "") }; }
  if (!res.isError) return body;
  const e = body?.error && typeof body.error === "object" ? body.error : { message: typeof body?.error === "string" ? body.error : body?.message || "tool error", ...(body && typeof body === "object" ? body : {}) };
  return { error: { code: e.code || "tool_error", message: e.message, fix: describeError(e).fix } };
}

export async function run({ env = process.env, fetchImpl = globalThis.fetch, log = () => {} } = {}) {
  const base = ((env.TIMOTHEIA_URL || env.BULL_URL) || DEFAULT_URL).replace(/\/$/, ""), chain = String(env.CHAIN || "base").toLowerCase();
  const out = { chain, steps: {} };
  const all = await listTools(fetchImpl, base);
  const tools = env.TOOLS === "all" ? all : all.filter((t) => QUICKSTART_TOOLS.includes(t.name));
  out.tools = { openai: openaiTools(tools), anthropic: anthropicTools(tools) };
  log("tools", { listed: all.length, passed: tools.length });
  // The calls below are the ones a model makes; each is executed in the format of the provider named in its comment.
  let n = 0;
  const callAs = async (style, name, args) => {
    const call = style === "openai" ? { id: "call_" + ++n, type: "function", function: { name, arguments: JSON.stringify(args) } } : { id: "toolu_" + ++n, type: "tool_use", name, input: args };
    const r = await executeToolCall(fetchImpl, base, call);
    if (r?.error) throw new QuickstartError(name, r.error.code, r.error.message, r.error.fix);
    return r;
  };
  const step = async (name, fn) => { try { const r = await fn(); out.steps[name] = r; log(name, r); return r; } catch (e) { e.step = e.step || name; throw e; } };
  const need = (k, hint) => { if (!env[k]) throw new QuickstartError("setup", "missing_env", `${k} is not set.`, { action: "set_env", next: `Set ${k}: ${hint}`, retryable: false }); return env[k]; };

  const info = await step("discover", async () => {
    const root = await callAs("openai", "timotheia_info", {});
    const live = (root.supportedChains || []).filter((c) => c.deals !== false && c.status === "live");
    const c = live.find((x) => x.key === chain);
    if (!c) throw new QuickstartError("discover", "chain_not_supported", `${chain} is not a live deal chain.`, { action: "use_chain", next: `Set CHAIN to one of: ${live.map((x) => x.key).join(", ")}.`, retryable: false });
    const t = await callAs("anthropic", "timotheia_agreement_templates", {});
    const blocks = (t.templates || []).filter((x) => !(c.unsupportedTemplates || []).includes(x.name)).map((x) => x.name);
    if (!blocks.includes("delivery_vs_payment")) throw new QuickstartError("discover", "block_not_supported", `delivery_vs_payment is not available on ${chain}.`, { action: "use_block", next: `Pick a block from this list: ${blocks.join(", ")}.`, retryable: false });
    return { asset: c.asset, blocks: blocks.length, names: blocks };
  });
  const buyer = need("BUYER", "the paying agent's wallet address on this chain (address only, never a key)."), seller = need("SELLER", "the delivering agent's wallet address on this chain.");
  const terms = { sellToken: need("SELL_TOKEN", "the token (contract address or mint) the seller delivers."), sellAmount: env.SELL_AMOUNT || "100", payAsset: info.asset, payAmount: env.PAY_AMOUNT || "5" };
  await step("plan", () => callAs("openai", "timotheia_settle_plan", { buyer, seller, amountUsd: Number(terms.payAmount), chain, withTransactions: false }));
  const open = await step("open", () => callAs("anthropic", "timotheia_settle", { chain, buyer, seller, ...terms, consentOnly: true }));
  out.next = open.next || "The seller signs the returned typedData, then call timotheia_settle again with sellerSig, validUntil and deadline.";
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const pi = process.argv.indexOf("--print");
  const go = async () => {
    if (pi > 0) { const base = ((process.env.TIMOTHEIA_URL || process.env.BULL_URL) || DEFAULT_URL).replace(/\/$/, ""), tools = (await listTools(globalThis.fetch, base)).filter((t) => process.env.TOOLS === "all" || QUICKSTART_TOOLS.includes(t.name)); console.log(JSON.stringify(process.argv[pi + 1] === "anthropic" ? anthropicTools(tools) : openaiTools(tools), null, 2)); return; }
    const o = await run({ log: (n, r) => console.log(`${n}:`, JSON.stringify(r).slice(0, 300)) });
    console.log(JSON.stringify({ ok: true, chain: o.chain, next: o.next }));
  };
  go().catch((e) => { console.error(JSON.stringify({ ok: false, step: e.step, error: describeError(e) }, null, 2)); process.exit(1); });
}
