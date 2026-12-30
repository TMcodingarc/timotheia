// A minimal MCP client (Streamable HTTP, JSON-RPC 2.0 over POST) for the Timotheia MCP server. Same file in every Timotheia JS adapter (tests/adapters.cjs checks that they are identical).
export class TimotheiaMcpError extends Error { constructor(code, message, fix) { super(message); this.name = "TimotheiaMcpError"; this.code = code; this.fix = fix; } }

export function mcpClient({ url = "https://api.timotheia.com/api/mcp", fetch: f = globalThis.fetch, headers = {} } = {}) {
  let n = 0;
  const rpc = async (method, params) => {
    const r = await f(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: ++n, method, params }) });
    const j = await r.json().catch(() => ({}));
    if (j.error) throw new TimotheiaMcpError("mcp_" + j.error.code, j.error.message, { action: "fix_request", next: "Correct the call and send it again.", retryable: false });
    if (!r.ok) throw new TimotheiaMcpError("http_" + r.status, `Timotheia MCP answered ${r.status}.`, { action: "retry_later", next: "Try again in a minute; GET /api/v1/status shows the health of the API.", retryable: r.status >= 500 || r.status === 429 });
    return j.result;
  };
  return {
    url,
    initialize: () => rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "timotheia-adapter", version: "0.1.0" } }),
    listTools: async () => (await rpc("tools/list", {})).tools,
    /** Calls a tool: resolves { isError, body } where body is the parsed JSON of the answer (an error body is { error: { code, message, fix } }). */
    callTool: async (name, args) => {
      const res = await rpc("tools/call", { name, arguments: args || {} });
      let body; try { body = JSON.parse(res.content?.[0]?.text ?? "null"); } catch { body = { error: { code: "bad_answer", message: String(res.content?.[0]?.text ?? "") } }; }
      return { isError: !!res.isError, body };
    },
  };
}

/** The MCP tools as plain specs { name, description, inputSchema, call(args) }. filter: array of names, or (tool) => boolean. address: filled in for tools that ask for the acting wallet and were not given one. */
export async function timotheiaToolSpecs({ filter, address, ...o } = {}) {
  const c = mcpClient(o), all = await c.listTools();
  const keep = Array.isArray(filter) ? (t) => filter.includes(t.name) : typeof filter === "function" ? filter : () => true;
  // With a default address the argument is no longer required of the model (the framework validates the schema before calling).
  const schemaFor = (t) => address && t.inputSchema?.required?.includes("address") ? { ...t.inputSchema, required: t.inputSchema.required.filter((k) => k !== "address") } : t.inputSchema;
  return all.filter(keep).map((t) => ({
    name: t.name, description: t.description, inputSchema: schemaFor(t),
    call: (args = {}) => c.callTool(t.name, address && t.inputSchema?.properties?.address && args.address === undefined ? { ...args, address } : args),
  }));
}
export { TimotheiaMcpError as BullMcpError }; // compatibility alias for the previous name
export { timotheiaToolSpecs as bullToolSpecs }; // compatibility alias for the previous name
