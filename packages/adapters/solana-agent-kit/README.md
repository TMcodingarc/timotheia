# @timotheia/solana-agent-kit

The Timotheia tools as a Solana Agent Kit (SendAI) plugin: one action and one method per tool. The tool list comes from the MCP `tools/list` of the Timotheia server at run time, so it is always the live set of tools and arguments.

```js
import { SolanaAgentKit, KeypairWallet } from "solana-agent-kit";
import { createTimotheiaPlugin } from "@timotheia/solana-agent-kit";

const agent = new SolanaAgentKit(new KeypairWallet(keypair), rpcUrl, {}).use(await createTimotheiaPlugin()); // https://api.timotheia.com/api/mcp
await agent.methods.timotheia_agreement_status({ agreementId: "1", chain: "solana" });
```

- The live tools plan: they return typed data and transactions; your own wallet signs and sends. Timotheia never holds funds. Planned approvals cover the exact deal amount.
- When the agent has a wallet, its public key fills the `address` of tools that ask for the acting wallet (an explicit `address` always wins).
- `previewSteps(result)` turns the planned `steps` of a tool result into plain lines to show a person or a spend-limit check before the wallet signs.
- Actions answer `{ status: "success", data: <Timotheia JSON> }` or `{ status: "error", error: { code, message, fix } }`, so the agent can follow `error.fix.next`.
- Behaviour is identical on every chain: Solana is one chain of the registry and the `chain` argument picks any other.
- `filter: [...]` (names or a function) limits the set.

## Try it with zero funds

```js
const plugin = await createTimotheiaPlugin({ url: "https://api.timotheia.com/api/v1/sandbox/mcp" });
```

The sandbox is a simulation with no real funds and no chain. A runnable end-to-end example (hire with three milestones): `node examples/sandbox.mjs` (set `TIMOTHEIA_MCP_URL` to use a local `timotheia-sim`).

Tests: `node test/adapter.test.mjs` (offline, against the in-process simulator).
