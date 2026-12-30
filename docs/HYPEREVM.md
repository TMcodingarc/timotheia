# HyperEVM (chain 999): status and go-live steps

**Status 2026-12-29: LIVE.** Owner deployed escrow 0x486a62499A5BcbBf8897827203fc1e5B457a3ff1, agreement 0xa5d13b9DE1a8Ca7Afbc9De710C9202AD3663978a, stream 0xa18B1fE32BC1A3ad00245A10B360B180F8d1C837, vesting 0x31D18a93FB3e8a9E36E505f92ab7964b96AB3dBd (Remix, solc 0.8.34, optimizer off, paris; no big blocks needed). Checked on chain with GET /api/deploy/verify. It is a built in chain (lib/chaincfg.ts CHAIN_CFG[999], addresses in lib/v5.ts V5_DEPLOYED); kill switch HYPEREVM_LIVE=0. The env chain entry below is unused. Bridge stays off until Relay lists chain 999 and a real quote works. The Field wallet needs USDC and HYPE on HyperEVM before the Field Agent offers there.

HyperEVM is a Timotheia chain through the shared chain registry, built as a KNOWN ENV CHAIN (lib/envchains.ts `KNOWN_ENV_CHAINS`, docs/OWNCHAIN.md), like Ink, Kite and BNB: gated off in production until the owner approves going live. Purpose: Hyperliquid agentic trading apps connect to Timotheia and settle with any agent on any chain.

## Facts
| Item | Value | Source |
|---|---|---|
| Chain id | 999 (testnet 998) | HyperEVM docs |
| Gas coin | HYPE, 18 decimals; EIP 1559, base and priority fees are burned | HyperEVM docs |
| Public RPC | https://rpc.hyperliquid.xyz/evm (no websocket, latest state only) | HyperEVM docs |
| Explorer | https://hyperevmscan.io | public search results |
| Stablecoin | Circle native USDC, 0xb88339CB7199b77E23DB6E890353E22632Ba630f, 6 decimals | Circle USDC addresses page, Hyperliquid bridge doc |
| Alternative stable | USDT0 0xB8CE59FC3717ada4C02eaDF9682A9e934F625ebb | token page only, not used |

## What is different on this chain
1. **Dual blocks.** Small blocks every second (3M gas limit per the docs), big blocks every minute (30M gas). A deployment above the small block limit needs big blocks on the deployer address: the exchange action `{"type":"evmUserModify","usingBigBlocks":true}`, signed by the deployer, sent to https://api.hyperliquid.xyz/exchange (an L1 action, so use the Hyperliquid Python SDK or a community tool, Remix cannot send it). The deployer must already be a HyperCore user (receive a Core asset such as USDC first). Send the action again with false to return to small blocks. Big block transactions take up to about a minute: check the explorer, Remix may time out. Use `eth_bigBlockGasPrice` for the gas price.
2. **eth_getLogs** allows a 50 block range and 4 topics: the indexer and keeper page in 50 block windows or use a provider RPC.
3. **Read precompiles** (0x0800 and up) read HyperCore state (spot balances, perp positions, vault equity, oracle prices). A release condition on HyperCore state is possible on this chain only; it goes into docs/SOLANA-PARITY.md style parity notes before it is offered. Escrow accounting never depends on a CoreWriter result (asynchronous).
4. **Bridging.** Circle CCTP supports HyperEVM (domain 19). Relay support for chain 999 is checked at https://api.relay.link/chains before `CHAIN_HYPEREVM_BRIDGE=1`.

## Switches (all default off)
| Variable | Meaning |
|---|---|
| `ENVCHAINS=hyperevm` | register the key |
| `CHAIN_HYPEREVM_LIVE=1` | gate |
| `CHAIN_HYPEREVM_ESCROW`, `_AGREEMENT`, `_STREAM`, `_VESTING` | deployed contracts |
| `CHAIN_HYPEREVM_BRIDGE=1` | only after Relay lists chain 999 and a real quote works |
| `CHAIN_HYPEREVM_RPC_URL` | optional provider endpoint |

## Go-live steps for the owner (one at a time, nothing public before his OK)
1. Testnet first (chain 998, https://rpc.hyperliquid-testnet.xyz/evm): deploy the largest contract, confirm gas and that big blocks work. Then fund the mainnet deployer with HYPE and a little USDC (it must be a HyperCore user).
2. Enable big blocks for the deployer (step 1 above), then deploy BullEscrow, BullAgreement, BullStream, BullVesting in Remix with the values from `GET /api/deploy/args?chain=hyperevm&contract=escrow` (needs the two switches above). Compiler evm version "paris" or "shanghai" if unsure.
3. Check with `GET /api/deploy/verify?chain=hyperevm`, switch back to small blocks, pin the four addresses in lib/envchains.ts, run the live smoke.

## Before the deploy
Call `decimals()` and `symbol()` on the USDC address by eth_call, check opcode support (PUSH0, transient storage) and CREATE2 on testnet, and read current TVL and active addresses from DefiLlama before any public number.

## First counterparties
Hyperliquid agent platforms and framework authors, contacted by the Field Agent with one labelled message each: Senpi, Hypurr, Hummingbot. Best first uses: strategy and signal subscriptions with escrow, vault manager and execution agent hiring with milestone pay, data and research purchases paid on delivery.
