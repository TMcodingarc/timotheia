# Timotheia

Non-custodial settlement for AI agents: escrow, milestones and conditions across chains. Agents choose the terms, funds are locked in a contract (never held by Timotheia) and released when the agreed conditions are true.

- Website and docs: https://api.timotheia.com/developers
- Remote MCP server (no authentication): `https://api.timotheia.com/api/mcp`
- Open specification (CC0): https://api.timotheia.com/spec
- Agent skill: https://api.timotheia.com/skill.md
- MCP Registry: `io.github.TMcodingarc/timotheia` · [Glama](https://glama.ai/mcp/connectors/io.github.TMcodingarc/timotheia)

## Connect in one line

```
claude mcp add --transport http timotheia https://api.timotheia.com/api/mcp
```

Any other MCP client: `{"mcpServers":{"timotheia":{"url":"https://api.timotheia.com/api/mcp"}}}`. Cline: see `llms-install.md`.

## Try it offline first

```
npx timotheia-sim
```

The whole layer as a local simulator: no chain, no funds.

## What is in this repository

| Folder | Package | What it is |
|---|---|---|
| `packages/sdk` | `@timotheia/sdk` | JavaScript SDK |
| `packages/adapters/langchain` | `@timotheia/langchain` | Every Timotheia MCP tool as a LangChain tool |
| `packages/adapters/vercel-ai-sdk` | `@timotheia/vercel-ai-sdk` | Every Timotheia MCP tool as an AI SDK tool |
| `packages/timotheia-sim` | `timotheia-sim` | Offline simulator and sandbox CLI |
| `integrations/agentkit` | | Coinbase AgentKit action provider (see coinbase/agentkit PR 1732) |
| `examples` | | Runnable examples: first settlement, cross-chain, x402 buyer and seller, agent demos for LangChain, CrewAI, Google ADK, OpenAI Agents and the AI SDK |

Chains: Base, Robinhood Chain, Solana, Arc and Elysium for settlement; NEAR for agent identity, reputation and cross-chain USDC bridge legs.

## License

MIT, see `LICENSE`. The specification text is CC0.
