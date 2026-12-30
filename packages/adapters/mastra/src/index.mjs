// @timotheia/mastra: the Timotheia tools (from the MCP tools/list of https://api.timotheia.com/api/mcp) as Mastra tools.
//   const tools = await createTimotheiaTools({ address: myWallet });          // an object keyed by tool name: pass it as `tools` to a Mastra Agent
//   const tools = await createTimotheiaTools({ url: "https://api.timotheia.com/api/v1/sandbox/mcp" });   // the sandbox: a simulation, no real funds
// Each tool answers with the parsed JSON of the Timotheia call. A failure is { error: { code, message, fix } } (not an exception), so the agent reads error.fix.next.
export { mcpClient, timotheiaToolSpecs, TimotheiaMcpError } from "./mcp.mjs";
import { timotheiaToolSpecs } from "./mcp.mjs";
export { previewSteps } from "./preview.mjs";

/** JSON Schema -> zod (the subset the Timotheia tools use: object, string, number, integer, boolean, array, enum, nested objects). Anything else becomes z.any(). */
export function jsonSchemaToZod(z, s) {
  if (!s || typeof s !== "object") return z.any();
  let t;
  if (Array.isArray(s.enum) && s.enum.length && s.enum.every((v) => typeof v === "string")) t = z.enum(s.enum);
  else if (s.type === "string") t = z.string();
  else if (s.type === "number") t = z.number();
  else if (s.type === "integer") t = z.number().int();
  else if (s.type === "boolean") t = z.boolean();
  else if (s.type === "array") t = z.array(jsonSchemaToZod(z, s.items));
  else if (s.type === "object" || s.properties) {
    const req = new Set(s.required || []), shape = {};
    for (const [k, v] of Object.entries(s.properties || {})) { const f = jsonSchemaToZod(z, v); shape[k] = req.has(k) ? f : f.optional(); }
    t = z.object(shape).passthrough();
  } else t = z.any();
  return s.description && t.describe ? t.describe(s.description) : t;
}

/** Mastra tools keyed by name. Pass createTool and z to skip the dynamic imports of @mastra/core/tools and zod.
 *  Mastra passes the arguments as `context` (v0) or as the first argument itself (v1): both are read. */
export async function createTimotheiaTools({ createTool, z, ...o } = {}) {
  const make = createTool ?? (await import("@mastra/core/tools")).createTool, zod = z ?? (await import("zod")).z, out = {};
  for (const s of await timotheiaToolSpecs(o)) {
    out[s.name] = make({
      id: s.name, description: s.description, inputSchema: jsonSchemaToZod(zod, s.inputSchema),
      execute: async (arg) => (await s.call(arg && typeof arg === "object" && arg.context && typeof arg.context === "object" ? arg.context : arg)).body,
    });
  }
  return out;
}
export { createTimotheiaTools as createBullTools }; // compatibility alias for the previous name
