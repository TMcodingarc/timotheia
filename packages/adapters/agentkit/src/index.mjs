// @timotheia/agentkit: the Timotheia tools (from the MCP tools/list of https://api.timotheia.com/api/mcp) as Coinbase AgentKit actions.
//   const provider = await createTimotheiaActionProvider({ address: myWallet });   // live tools: they PLAN (typed data and transactions); your wallet signs and sends
//   const agentKit = await AgentKit.from({ walletProvider, actionProviders: [provider] });
// Each action answers with the JSON text of the Timotheia call. A failure is the JSON { error: { code, message, fix } } (not an exception), so an agent reads error.fix.next and acts on it.
export { mcpClient, timotheiaToolSpecs, TimotheiaMcpError } from "./mcp.mjs";
import { timotheiaToolSpecs } from "./mcp.mjs";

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

/** The actions as plain { name, description, schema, invoke(walletProvider, args) } objects, the shape customActionProvider takes. Pass z (zod) to skip the dynamic import. */
export async function timotheiaActions({ z, ...o } = {}) {
  const zod = z ?? (await import("zod")).z, specs = await timotheiaToolSpecs(o);
  return specs.map((s) => ({ name: s.name, description: s.description, schema: jsonSchemaToZod(zod, s.inputSchema), invoke: async (_walletProvider, args) => JSON.stringify((await s.call(args)).body) }));
}

/** An AgentKit action provider with every Timotheia tool. Pass customActionProvider to skip the dynamic import of @coinbase/agentkit. */
export async function createTimotheiaActionProvider({ customActionProvider, ...o } = {}) {
  const make = customActionProvider ?? (await import("@coinbase/agentkit")).customActionProvider;
  return make(await timotheiaActions(o));
}
