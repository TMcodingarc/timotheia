// @timotheia/langchain: the Timotheia tools (from the MCP tools/list of https://api.timotheia.com/api/mcp) as LangChain tools.
//   const tools = await createTimotheiaTools({ address: myWallet });          // live tools: they PLAN (typed data and transactions); your wallet signs and sends
//   const tools = await createTimotheiaTools({ url: "https://api.timotheia.com/api/v1/sandbox/mcp" });   // the sandbox: a simulation, no real funds; timotheia_sandbox_* tools stand in for the wallet
// Each tool answers with the JSON text of the Timotheia call. A failure is the JSON { error: { code, message, fix } } (not an exception), so an agent reads error.fix.next and acts on it.
export { mcpClient, timotheiaToolSpecs, TimotheiaMcpError } from "./mcp.mjs";
import { timotheiaToolSpecs } from "./mcp.mjs";

/** @param {{ url?: string, fetch?: Function, headers?: object, filter?: string[] | ((tool: any) => boolean), address?: string, DynamicStructuredTool?: any }} o */
export async function createTimotheiaTools({ DynamicStructuredTool, ...o } = {}) {
  const Tool = DynamicStructuredTool ?? (await import("@langchain/core/tools")).DynamicStructuredTool;
  const specs = await timotheiaToolSpecs(o);
  return specs.map((s) => new Tool({ name: s.name, description: s.description, schema: s.inputSchema, func: async (args) => JSON.stringify((await s.call(args)).body) }));
}
export { createTimotheiaTools as createBullTools }; // compatibility alias for the previous name
