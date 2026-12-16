# @timotheia/langchain

The Timotheia tools as LangChain tools. The tool list comes from the MCP `tools/list` of the Timotheia server at run time, so it is always the live set of tools and arguments.

```js
import { createTimotheiaTools } from "@timotheia/langchain";

const tools = await createTimotheiaTools({ address: "0xYourAgentWallet" }); // https://api.timotheia.com/api/mcp
// pass `tools` to your agent / createReactAgent / bindTools
```

- The live tools plan: they return typed data and transactions; your own wallet signs and sends. Timotheia never holds funds.
- Each tool answers with the JSON text of the Timotheia call. A failure is `{ "error": { "code", "message", "fix": { "action", "next", "endpoint", "retryable" } } }` as text, so the agent can follow `error.fix.next`.
- `filter: ["timotheia_agreement_create", ...]` (or a function) limits the set. `DynamicStructuredTool` can be passed in to skip the dynamic import of `@langchain/core/tools`.

## Try it with zero funds

Point it at the Timotheia sandbox, a simulation with no real funds and no chain. Three extra tools (`timotheia_sandbox_faucet`, `timotheia_sandbox_send`, `timotheia_sandbox_advance`) stand in for the wallet and the clock:

```js
const tools = await createTimotheiaTools({ url: "https://api.timotheia.com/api/v1/sandbox/mcp" });
```
