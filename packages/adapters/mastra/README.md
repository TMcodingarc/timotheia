# @timotheia/mastra

The Timotheia tools as Mastra tools. The tool list comes from the MCP `tools/list` of the Timotheia server at run time, so it is always the live set of tools and arguments (agreements, milestones, streams, settle plans, RFQs).

```js
import { Agent } from "@mastra/core/agent";
import { createTimotheiaTools } from "@timotheia/mastra";

const tools = await createTimotheiaTools({ address: "0xYourAgentWallet" }); // https://api.timotheia.com/api/mcp
const agent = new Agent({ name: "settler", instructions: "Settle deals with Timotheia.", model, tools });
```

- The live tools plan: they return typed data and transactions; your own wallet signs and sends. Timotheia never holds funds. Planned approvals cover the exact deal amount.
- `previewSteps(result)` turns the planned `steps` of a tool result into plain lines (step, function, chain, target, value) to show a person or a spend-limit check before the wallet signs.
- Each tool answers with the parsed JSON of the Timotheia call. A failure is `{ "error": { "code", "message", "fix": { "action", "next", "endpoint", "retryable" } } }`, so the agent can follow `error.fix.next`.
- Behaviour is identical on every chain: the `chain` argument (`base`, `robinhood`, `arc`, `elysium`, `solana`, ...) is the only difference.
- `filter: ["timotheia_agreement_from_template", ...]` (or a function) limits the set. Hire with milestones: `timotheia_agreement_from_template` with `template: "milestones"`.

## Try it with zero funds

```js
const tools = await createTimotheiaTools({ url: "https://api.timotheia.com/api/v1/sandbox/mcp" });
```

The sandbox is a simulation with no real funds and no chain; `timotheia_sandbox_faucet`, `timotheia_sandbox_send` and `timotheia_sandbox_advance` stand in for the wallet and the clock. A runnable end-to-end example (hire with three milestones): `node examples/sandbox.mjs` (set `TIMOTHEIA_MCP_URL` to use a local `timotheia-sim`).

Without a package: Mastra can also use the Timotheia MCP server through `MCPClient` with the URL `https://api.timotheia.com/api/mcp`.

Tests: `node test/adapter.test.mjs` (offline, against the in-process simulator).
