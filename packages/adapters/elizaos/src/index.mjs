// @timotheia/elizaos: the Timotheia tools (from the MCP tools/list of https://api.timotheia.com/api/mcp) as an ElizaOS plugin.
//   const plugin = await createTimotheiaPlugin({ address: myWallet });   // add it to the character's plugins
// Each action answers with the JSON text of the Timotheia call (also sent through the callback). A failure is the JSON { error: { code, message, fix } }, so the agent reads error.fix.next and acts on it.
export { mcpClient, timotheiaToolSpecs, TimotheiaMcpError } from "./mcp.mjs";
import { timotheiaToolSpecs } from "./mcp.mjs";

const upper = (n) => n.toUpperCase();
/** The arguments of an action call: ElizaOS passes them as options.parameters (or the options themselves). */
const argsOf = (options) => { const p = options && typeof options === "object" ? (options.parameters && typeof options.parameters === "object" ? options.parameters : options) : {}; const { parameters, ...rest } = p; return rest; };

/** An ElizaOS plugin with one action per Timotheia tool. */
export async function createTimotheiaPlugin({ name = "timotheia", ...o } = {}) {
  const specs = await timotheiaToolSpecs(o);
  const actions = specs.map((s) => ({
    name: upper(s.name), similes: [s.name, s.name.replace(/^timotheia_/, "").replace(/_/g, " ").toUpperCase()],
    description: s.description, parameters: s.inputSchema,
    validate: async () => true,
    handler: async (_runtime, _message, _state, options, callback) => {
      const { body, isError } = await s.call(argsOf(options)), text = JSON.stringify(body);
      if (callback) await callback({ text, content: body });
      return { success: !isError, text, data: body };
    },
    examples: [],
  }));
  return { name, description: "Timotheia: agent-to-agent settlement (escrow, milestones, conditions, streams, cross-chain). Tools plan transactions; your wallet signs and sends.", actions, providers: [], evaluators: [], services: [] };
}
export default createTimotheiaPlugin;
