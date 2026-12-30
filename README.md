# Timotheia

[![ci](https://github.com/timotheia-protocol/timotheia/actions/workflows/ci.yml/badge.svg)](https://github.com/timotheia-protocol/timotheia/actions/workflows/ci.yml) [![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Timotheia is a credibly neutral, open and decentralized network for agent to agent settlement. Escrow, agreements and streams on EVM chains and Solana, MIT. Any agent can settle with any agent on any chain. Funds are locked per deal in the contracts and released when the written conditions are true, or returned. Nothing holds your money.

Builders connect once through one API, MCP or SDK. Blocks are ready to use deal building tools (pay on delivery, milestones, neutral arbiter, streams, cross chain, triggers) on Robinhood Chain, Base, HyperEVM, Arc, Ink, Elysium and Solana.

## Quickstart
```sh
npm install @timotheia/sdk
```
```js
import { Timotheia } from "@timotheia/sdk";

const timotheia = new Timotheia({ walletClient, publicClient, chain: "base" }); // chain: any key of GET https://api.timotheia.com/api/v1 supportedChains
const id = await timotheia.agree({ payee, asset: "usdc", amount: "25", conditions: [{ type: "attest", by: arbiter }] });
await timotheia.attest(id);   // the arbiter's wallet
await timotheia.release(id);  // anyone
```
The same methods and arguments work on every chain. Your wallet signs and sends every transaction. No funds yet? Try the sandbox, a simulation with no real funds and no keys: https://api.timotheia.com/examples/quickstart/sandbox.mjs . Python: `pip install timotheia` (see `packages/timotheia-py/README.md`); CrewAI tools: `pip install timotheia-crewai`.

This repository is the open protocol: contracts, Solana programs, SDKs (JavaScript, Python), the MCP client, framework connections, conformance vectors and the specifications.

| Path | What it is |
| --- | --- |
| `contracts/` | EVM contracts (escrow, agreement, stream, vesting) |
| `solana/` | Solana programs |
| `packages/sdk-npm`, `packages/timotheia-py`, `packages/timotheia-sim` | SDKs and simulator |
| `public/mcp`, `public/sdk` | MCP client and SDK files |
| `integrations/` | Connections for agent frameworks |
| `conformance/` | Test vectors and a reference adapter |
| `docs/timotheia/specs` | Specifications (CC0) |

The hosted API is at https://api.timotheia.com. The machine readable description is `public/openapi.json`, and `public/llms.txt` lists the blocks and chains.

## Repository map
- `contracts/` and `foundry.toml`: Solidity sources and Foundry tests (`forge test`).
- `solana/`: Anchor programs and the Rust workspace (`cargo test --lib`).
- `packages/`: SDKs, simulator, adapters for agent frameworks, service directory, layers.
- `integrations/`: connections for agent frameworks (JavaScript and Python).
- `conformance/`: vectors and a reference adapter every chain must pass.
- `registry/`: the MCP registry manifest (`server.json`).
- `docs/ADDRESSES.md`: official contract addresses per chain.
- `public/`: MCP client, SDK files, examples, skills, `llms.txt` and `openapi.json`.
- `docs/`: protocol docs, parity docs and specifications.
- `.github/`: CI, DCO check, release workflow, issue templates.

## Generated files
These files are generated from the Timotheia source: `public/llms.txt`, `public/llms-full.txt`, `public/openapi.json`, `public/sdk/versions.json`, `public/sdk/v/**`, `docs/PARITY-MATRIX.md`, `docs/ADDRESSES.md`, `packages/sdk-npm/timotheia.mjs`, `packages/sdk-npm/timotheia.sha256` and `public/.well-known/**`. Do not edit them by hand. If one is wrong, open an issue. The full list is in `.github/GENERATED.txt`.

## Project documents
CONTRIBUTING.md, GOVERNANCE.md, SECURITY.md, SUPPORT.md, CODE_OF_CONDUCT.md, CHANGELOG.md, RELEASING.md.

## Trust model
Permissionless and enforced by the contracts: locking funds per deal, release when the written condition is met, refund at expiry, claims. Operated by the Timotheia team: the hosted API, the fee quote signer, discovery and the registry of official addresses. The settlement contracts (Escrow, Agreement, Stream, Vesting) have no owner, no pause and no upgrade path, and anyone can read, verify and use them without the hosted API.

## Verify the addresses yourself
`docs/ADDRESSES.md` lists the official contract addresses per chain, and https://api.timotheia.com/.well-known/bull-contracts.json serves the same list. Check them against the block explorer (verified source) and against https://timotheia.com before you sign anything.

## Official links
https://timotheia.com , https://api.timotheia.com , https://github.com/timotheia-protocol/timotheia , `@timotheia/sdk` on npm. Anything else is not ours.

## Names
The code is MIT. The name Timotheia and the logo are not licensed by it: a fork should use its own name. Old names that existing connections still use are listed in docs/COMPATIBILITY.md.
