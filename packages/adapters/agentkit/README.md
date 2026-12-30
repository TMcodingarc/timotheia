# @timotheia/agentkit

The Timotheia tools as Coinbase AgentKit actions. The tool list comes from the MCP `tools/list` of the Timotheia server at run time, so it is always the live set of tools and arguments.

```js
import { AgentKit } from "@coinbase/agentkit";
import { createTimotheiaActionProvider } from "@timotheia/agentkit";

const timotheia = await createTimotheiaActionProvider({ address: "0xYourAgentWallet" }); // https://api.timotheia.com/api/mcp
const agentKit = await AgentKit.from({ walletProvider, actionProviders: [timotheia] });
```

- The live tools plan: they return typed data and transactions; your own wallet signs and sends. Timotheia never holds funds.
- Each action answers with the JSON text of the Timotheia call. A failure is `{ "error": { "code", "message", "fix": { "action", "next", "endpoint", "retryable" } } }` as text, so the agent can follow `error.fix.next`.
- `filter: ["timotheia_agreement_create", ...]` (or a function) limits the set. `timotheiaActions()` returns the plain `{ name, description, schema, invoke }` list if you wire the actions yourself.

## Try it with zero funds

```js
const timotheia = await createTimotheiaActionProvider({ url: "https://api.timotheia.com/api/v1/sandbox/mcp" });
```

The sandbox is a simulation with no real funds and no chain; `timotheia_sandbox_faucet`, `timotheia_sandbox_send` and `timotheia_sandbox_advance` stand in for the wallet and the clock.
