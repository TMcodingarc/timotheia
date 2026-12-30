// @timotheia/solana-agent-kit: the Timotheia tools (from the MCP tools/list of https://api.timotheia.com/api/mcp) as a Solana Agent Kit (SendAI) plugin.
//   const agent = new SolanaAgentKit(wallet, rpcUrl, {}).use(await createTimotheiaPlugin());
// The plugin shape is { name, methods, actions, initialize }. When the agent has a wallet, its public key is the default `address` of the tools that ask for the acting wallet.
// Each action answers { status: "success", data } with the parsed JSON of the Timotheia call as data. A failure is { status: "error", error: { code, message, fix } } so the agent reads error.fix.next.
// Behaviour is identical on every chain: Solana is one chain of the registry, the `chain` argument picks any other.
export { mcpClient, timotheiaToolSpecs, TimotheiaMcpError } from "./mcp.mjs";
import { timotheiaToolSpecs } from "./mcp.mjs";
export { previewSteps } from "./preview.mjs";

/** JSON Schema -> zod (same subset as the other Timotheia adapters). */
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

const walletOf = (agent) => { try { return agent?.wallet?.publicKey?.toBase58?.() ?? agent?.wallet_address?.toBase58?.() ?? undefined; } catch { return undefined; } };

/** A Solana Agent Kit plugin with one action (and one method) per Timotheia tool. Pass z (zod) to skip the dynamic import. */
export async function createTimotheiaPlugin({ name = "timotheia", z, ...o } = {}) {
  const zod = z ?? (await import("zod")).z, specs = await timotheiaToolSpecs(o), methods = {}, actions = [];
  for (const s of specs) {
    const run = async (agent, args = {}) => {
      const own = walletOf(agent), a = own && s.inputSchema?.properties?.address && args.address === undefined && !o.address ? { ...args, address: own } : args;
      const { body, isError } = await s.call(a);
      return isError || body?.error ? { status: "error", error: body?.error } : { status: "success", data: body };
    };
    methods[s.name] = run;
    actions.push({ name: s.name.toUpperCase(), similes: [s.name, s.name.replace(/^timotheia_/, "").replace(/_/g, " ")], description: s.description, examples: [], schema: jsonSchemaToZod(zod, s.inputSchema), handler: run });
  }
  return { name, methods, actions, initialize() {} };
}
export default createTimotheiaPlugin;
export { createTimotheiaPlugin as createBullPlugin }; // compatibility alias for the previous name
