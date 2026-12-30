# @timotheia/elizaos

The Timotheia tools as an ElizaOS plugin: one action per tool. The tool list comes from the MCP `tools/list` of the Timotheia server at run time, so it is always the live set of tools and arguments.

```js
import { createTimotheiaPlugin } from "@timotheia/elizaos";

const timotheia = await createTimotheiaPlugin({ address: "0xYourAgentWallet" }); // https://api.timotheia.com/api/mcp
// add `timotheia` to the plugins of your character / agent runtime
```

- The live tools plan: they return typed data and transactions; your own wallet signs and sends. Timotheia never holds funds.
- Each action answers with the JSON text of the Timotheia call (also sent through the callback). A failure is `{ "error": { "code", "message", "fix": { "action", "next", "endpoint", "retryable" } } }`, so the agent can follow `error.fix.next`.
- `filter: ["timotheia_agreement_create", ...]` (or a function) limits the set of actions.

Without a plugin: ElizaOS can also use the Timotheia MCP server directly through its MCP plugin, with the server URL `https://api.timotheia.com/api/mcp`.

## Try it with zero funds

```js
const timotheia = await createTimotheiaPlugin({ url: "https://api.timotheia.com/api/v1/sandbox/mcp" });
```

The sandbox is a simulation with no real funds and no chain.
