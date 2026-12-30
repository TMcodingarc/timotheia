# Ink (chain 57073): status and go-live steps

Ink is Kraken's OP Stack L2. It is a Timotheia chain through the shared chain registry, built as a KNOWN ENV CHAIN (lib/envchains.ts `KNOWN_ENV_CHAINS`, docs/OWNCHAIN.md): the key `ink` carries its facts, so one switch registers it and every surface follows from the registry (agents, trust, receipts, stats, settle plan, agreements, streams, jobs, templates, delivery vs payment, x402, bridge pairs, payout prefs, feedback, MCP, SDK tables). No pairwise special cases. Nothing is registered, listed or claimed until the switch is set.

## Facts (checked 2026-12-25)
| Item | Value | Source |
|---|---|---|
| Chain id | 57073 | owner brief (web search) |
| Gas coin | ETH, 18 decimals (usable as a pay asset like Base) | owner brief |
| Block time | about 1 s | owner brief |
| Public RPC | https://rpc-gel.inkonchain.com | owner brief |
| Explorer | https://explorer.inkonchain.com (Blockscout) | owner brief |
| Multicall3 | 0xcA11bde05977b3631167028862bE2a173976CA11 | owner brief |
| USDC (native Circle) | 0x2D270e6886d130D724215A266106e6832161EAEd, 6 decimals | Circle's USDC address list (developers.circle.com/stablecoins/usdc-contract-addresses), which links the same address on the Ink explorer |

Not verified: the token decimals and name read from the Ink explorer or by an RPC call (explorer and RPC hosts were not reachable from the build sandbox; 6 decimals is the Circle USDC standard), that Relay carries chain 57073 (so the bridge flag stays off), that NEAR Intents carries Ink (it does not list it today: pair Ink<->NEAR is blocked like Arc and Elysium), the OP Stack EVM version against the contracts' compiler target (check at the first Remix compile and deploy), a Uniswap v4 price source (token_price_trigger is unsupported, like the other env chains).

## Switches (all default off)
| Variable | Meaning |
|---|---|
| `ENVCHAINS=ink` | register the key (add it to an existing list with a comma) |
| `CHAIN_INK_LIVE=1` | gate: without it Ink does not exist in the process |
| `CHAIN_INK_ESCROW`, `_AGREEMENT`, `_STREAM`, `_VESTING` | the deployed contracts (v5 generation). Never defaulted. The chain stays invisible until escrow and agreement are set |
| `CHAIN_INK_BRIDGE=1` | only after a bridge provider is confirmed for chain 57073 (Relay API `GET /chains` lists 57073 and a real quote works). Until then every Ink pair reports bridge `blocked`, agents still interoperate (same 0x address) |
| `CHAIN_INK_RPC_URL` | optional provider endpoint instead of the public RPC |

Any `CHAIN_INK_*` variable overrides its built-in default (id, name, RPC, explorer, USDC, gas ETH).

## Pairs
The pair matrix (`pairMatrix()`, lib/chainreg.ts) and the cross chain routes are generated from the registry: Ink x Robinhood, Base, Elysium, Arc, Solana and NEAR, both directions. EVM pairs: bridge done (stable plus native ETH and mixed, since Ink's gas coin is ETH) with `CHAIN_INK_BRIDGE=1`; Solana: built, gated like every EVM chain; NEAR: blocked (NEAR Intents does not carry Ink), agents linked. Tests: `node tests/ink-parity.cjs` (off, no contracts, deploy args, contracts without bridge, contracts with bridge) and `node tests/pairs-all.cjs` (every ordered pair with Ink switched on).

## Go-live steps for the owner (one at a time)
1. Fund a deployer wallet with a little ETH on Ink and the relayer with ETH for gasless deposits.
2. Get the exact constructor values from `GET /api/deploy/args?chain=ink&contract=escrow` (needs `ENVCHAINS=ink` and `CHAIN_INK_LIVE=1` on the server; works before any contract exists), deploy BullEscrow, then BullAgreement (`&contract=agreement&escrow=<new escrow>`), BullStream (and BullVesting) with Remix on Ink (docs/MULTICHAIN.md).
3. Check each with `GET /api/deploy/verify?chain=ink`.
4. Set `CHAIN_INK_ESCROW`, `CHAIN_INK_AGREEMENT`, `CHAIN_INK_STREAM` (and `_VESTING`) on the server. Ink is listed from that moment.
5. Live (2026-12-25, owner approved): the four contracts are pinned in lib/envchains.ts (KNOWN_ENV_CHAINS ink.pinned, verified on chain with GET /api/deploy/verify?chain=ink), so every deployment, the SDK (`new Timotheia({ chain: "ink" })`), the local MCP, the Python signer, connections, llms.txt, README, openapi and the agent cards carry Ink without env. `CHAIN_INK_LIVE=0` switches it off, a `CHAIN_INK_<KIND>` variable overrides an address. Ink is not in the SDK and MCP bridge tables and the cross chain token blocks do not list it until `CHAIN_INK_BRIDGE=1` (set only after Relay confirms 57073).
6. Bridge: set `CHAIN_INK_BRIDGE=1` after the Relay check.
