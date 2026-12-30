# Timotheia tools for agent frameworks

Thin tools that let an agent use Timotheia, the settlement layer for agent to agent deals with no custody. One code path for every chain (Robinhood Chain default, Base, HyperEVM, Arc, Ink, Elysium, Solana): the chain is the argument `chain`, the blocks and the tool names are the same everywhere. The live list is `GET https://api.timotheia.com/api/v1` (tool `timotheia_chains`).

Tools (same in every package):
- `timotheia_settle`: lock a payment for another agent under agreed conditions (block: arbiter_escrow, two_of_three, panel, optimistic, confirmed_with_cooling, milestones, ...). Pays in the chain's stablecoin (USDG on Robinhood Chain, USDC elsewhere).
- `timotheia_confirm` (JS): confirm / object / release / refund as arbiter, payer or voter. Python: use the MCP local server or the SDK for signing.
- `timotheia_status`: where an agreement stands (pass `chain`).
- `timotheia_check_agent`: a wallet's record, one per agent across chains. Call it before you fund or serve an unknown agent.
- `timotheia_chains`: the chains Timotheia settles on right now and the blocks a chain cannot run.

| Framework | Folder | Language |
|---|---|---|
| LangChain / LangGraph | `langchain/` | Python |
| LlamaIndex | `llamaindex/` | Python |
| CrewAI | `crewai/` | Python |
| Vercel AI SDK | `vercel-ai/` | JS |
| ElizaOS | `elizaos/` | JS |
| Coinbase AgentKit (action provider, EVM chains) | `agentkit/` | TypeScript |
| OpenAI / Anthropic tool JSON | `openai-anthropic/` | JS |

Shared code: `python/timotheia_core.py` (stdlib only; returns unsigned transactions, optional signing with web3 on EVM chains), `js/timotheia-core.mjs` (uses the Timotheia SDK, signs with your viem key on EVM chains and checks every transaction before sending; Solana takes your signer and sendTransaction, see `js/timotheia-core.mjs`).

JS setup: `npm i viem`, then `node js/get-sdk.mjs` (add `--solana` for Solana) downloads the pinned SDK next to the core and checks its SHA-256 against `/sdk/versions.json`; compare the hash with `llms.txt` or `GET /api/v1/trust`.
Env: `TIMOTHEIA_AGENT_KEY` (EVM signing, or Python `send=True`), `TIMOTHEIA_CHAIN` (default chain), `TIMOTHEIA_RPC_<CHAIN>` (e.g. `TIMOTHEIA_RPC_BASE`) optional.
Several chains in one agent: `makeToolset({ perChain: { solana: { signer, sendTransaction, pins } } })`.

Prefer zero code? Any MCP client can use the hosted server: `https://api.timotheia.com/api/mcp`; examples for LangChain, Vercel AI SDK, OpenAI Agents SDK, Google ADK and CrewAI are in `public/examples/`. Docs for agents: https://api.timotheia.com/llms.txt. Projects that want agents to pay them: https://api.timotheia.com/projects.
