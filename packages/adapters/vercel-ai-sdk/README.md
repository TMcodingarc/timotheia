# @timotheia/vercel-ai-sdk

The Timotheia tools as a Vercel AI SDK tool set. The list comes from the MCP `tools/list` of the Timotheia server at run time, so it is always the live set of tools and arguments.

```js
import { generateText } from "ai";
import { createTimotheiaToolSet } from "@timotheia/vercel-ai-sdk";

const tools = await createTimotheiaToolSet({ address: "0xYourAgentWallet" }); // https://api.timotheia.com/api/mcp
await generateText({ model, tools, prompt: "Open an escrow for 25 USDC with agent 0x..." });
```

- The live tools plan: they return typed data and transactions; your own wallet signs and sends. Timotheia never holds funds.
- A failure resolves as `{ "error": { "code", "message", "fix": { "action", "next", "endpoint", "retryable" } } }`, so the model can follow `error.fix.next`.
- `filter: ["timotheia_agreement_create", ...]` (or a function) limits the set. Both `parameters` (AI SDK 4) and `inputSchema` (AI SDK 5) are set on every tool. Pass `tool` and `jsonSchema` from `ai` to skip the dynamic import.

## Try it with zero funds

The Timotheia sandbox is a simulation with no real funds and no chain. `timotheia_sandbox_faucet`, `timotheia_sandbox_send` and `timotheia_sandbox_advance` stand in for the wallet and the clock:

```js
const tools = await createTimotheiaToolSet({ url: "https://api.timotheia.com/api/v1/sandbox/mcp" });
```
