// @timotheia/vercel-ai-sdk: the Timotheia tools (from the MCP tools/list of https://api.timotheia.com/api/mcp) as a Vercel AI SDK tool set.
//   import { generateText } from "ai";
//   const tools = await createTimotheiaToolSet({ address: myWallet });
//   await generateText({ model, tools, prompt: "..." });
// Each tool resolves to the parsed JSON of the Timotheia call. A failure is { error: { code, message, fix } } (not an exception), so the model reads error.fix.next.
export { mcpClient, timotheiaToolSpecs, TimotheiaMcpError } from "./mcp.mjs";
import { timotheiaToolSpecs } from "./mcp.mjs";

/** @param {{ url?: string, fetch?: Function, headers?: object, filter?: string[] | ((tool: any) => boolean), address?: string, tool?: Function, jsonSchema?: Function }} o */
export async function createTimotheiaToolSet({ tool, jsonSchema, ...o } = {}) {
  if (!tool || !jsonSchema) { const ai = await import("ai"); tool = tool ?? ai.tool; jsonSchema = jsonSchema ?? ai.jsonSchema; }
  const out = {};
  for (const s of await timotheiaToolSpecs(o)) {
    const schema = jsonSchema(s.inputSchema);
    // `parameters` is the AI SDK v4 name, `inputSchema` the v5 name: both are set, each version reads its own.
    out[s.name] = tool({ description: s.description, parameters: schema, inputSchema: schema, execute: async (args) => (await s.call(args)).body });
  }
  return out;
}
export { createTimotheiaToolSet as createBullToolSet }; // compatibility alias for the previous name
