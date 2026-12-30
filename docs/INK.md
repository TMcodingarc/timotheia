# Ink (chain 57073)

Ink is Kraken's OP Stack L2. It is a Timotheia chain through the shared chain registry: the registry entry carries its facts, so every surface follows from it (agents, trust, receipts, stats, settle plan, agreements, streams, jobs, templates, delivery vs payment, x402, bridge pairs, payout prefs, feedback, MCP, SDK tables). There are no pairwise special cases.

## Facts
| Item | Value | Source |
|---|---|---|
| Chain id | 57073 | Ink documentation |
| Gas coin | ETH, 18 decimals (usable as a pay asset like Base) | Ink documentation |
| Block time | about 1 s | Ink documentation |
| Public RPC | https://rpc-gel.inkonchain.com | Ink documentation |
| Explorer | https://explorer.inkonchain.com (Blockscout) | Ink documentation |
| Multicall3 | 0xcA11bde05977b3631167028862bE2a173976CA11 | canonical Multicall3 address |
| USDC (native Circle) | 0x2D270e6886d130D724215A266106e6832161EAEd, 6 decimals | Circle USDC address list (developers.circle.com/stablecoins/usdc-contract-addresses) |

## Contracts and configuration
The four contracts (escrow, agreement, stream, vesting) are deployed and pinned in the registry, so every deployment, the SDK (`new Timotheia({ chain: "ink" })`), the local MCP, the Python signer, connections, llms.txt, README, openapi and the agent cards carry Ink. The built in defaults (id, name, RPC, explorer, USDC, gas coin) can be overridden per deployment, and an optional provider endpoint can replace the public RPC.

Constructor values for a new deployment come from `GET /api/deploy/args?chain=ink&contract=escrow` (and `contract=agreement&escrow=<escrow address>`); `GET /api/deploy/verify?chain=ink` checks a deployment on chain.

## Pairs
The pair matrix and the cross chain routes are generated from the registry: Ink x Robinhood, Base, Elysium, Arc, Solana and NEAR, both directions. EVM pairs bridge stable coins, native ETH and mixed routes (Ink's gas coin is ETH) once the bridge flag for the chain is set, which happens when Relay lists chain 57073 and a real quote works. Until then every Ink pair reports bridge `blocked` and agents still interoperate (same 0x address). Solana pairs work like every EVM chain. NEAR pairs are blocked because NEAR Intents does not carry Ink; agents can be linked. Ink is not in the SDK and MCP bridge tables and the cross chain token blocks do not list it until the bridge flag is set.

Technical notes: `token_price_trigger` is unsupported on Ink (no Uniswap v4 price source), like the other registry chains without one. The OP Stack EVM version is checked against the contracts' compiler target at deployment.
