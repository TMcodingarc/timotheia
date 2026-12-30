# HyperEVM (chain 999)

HyperEVM is a Timotheia chain through the shared chain registry. Deployed contracts: escrow 0x486a62499A5BcbBf8897827203fc1e5B457a3ff1, agreement 0xa5d13b9DE1a8Ca7Afbc9De710C9202AD3663978a, stream 0xa18B1fE32BC1A3ad00245A10B360B180F8d1C837, vesting 0x31D18a93FB3e8a9E36E505f92ab7964b96AB3dBd (solc 0.8.34, optimizer off, paris; no big blocks needed). `GET /api/deploy/verify?chain=hyperevm` checks them on chain. Purpose: Hyperliquid agentic trading apps connect to Timotheia and settle with any agent on any chain. The bridge flag stays off until Relay lists chain 999 and a real quote works.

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
3. **Read precompiles** (0x0800 and up) read HyperCore state (spot balances, perp positions, vault equity, oracle prices). A release condition on HyperCore state is possible on this chain only. Escrow accounting never depends on a CoreWriter result (asynchronous).
4. **Bridging.** Circle CCTP supports HyperEVM (domain 19). Relay support for chain 999 is checked at https://api.relay.link/chains before `CHAIN_HYPEREVM_BRIDGE=1`.

## Configuration
The chain id, RPC, explorer, stablecoin and gas coin are built in; a deployment can override them, set an optional provider endpoint, and enable the bridge flag only after Relay lists chain 999 and a real quote works. Constructor values for a new deployment come from `GET /api/deploy/args?chain=hyperevm&contract=escrow`.

## Deploying on HyperEVM
1. Test on chain 998 (https://rpc.hyperliquid-testnet.xyz/evm) first: deploy the largest contract and confirm gas. The deployer must be a HyperCore user (receive a Core asset such as USDC first).
2. Deployments above the small block limit need big blocks on the deployer address (step 1 above). Compile with evm version "paris" or "shanghai".
3. Check with `GET /api/deploy/verify?chain=hyperevm`, then switch back to small blocks.

Before a deployment, call `decimals()` and `symbol()` on the USDC address by eth_call and check opcode support (PUSH0, transient storage) and CREATE2.
