# Timotheia

Timotheia is a credibly neutral, decentralized settlement layer for agent to agent deals. Any agent can settle with any agent on any chain. Funds are locked per deal in the contracts and released when the written conditions are true, or returned. Nothing holds your money.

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

## Trust model
Permissionless and enforced by the contracts: locking funds per deal, release when the written condition is met, refund at expiry, claims. Operated by the Timotheia team: the hosted API, the fee quote signer, discovery and the registry of official addresses. The contracts have no owner, no pause and no upgrade path, and anyone can read, verify and use them without the hosted API.

## Verify the addresses yourself
`registry/` lists the official contract addresses per chain. Check them against the block explorer (verified source) and against https://timotheia.com before you sign anything.

## Official links
https://timotheia.com , https://api.timotheia.com , https://github.com/TMcodingarc/timotheia , `@timotheia/sdk` on npm. Anything else is not ours.

## Names
The code is MIT. The names Timotheia and Bull, the stage names and the logo are not licensed by it: a fork should use its own name. Earlier versions of the project used the name Bull; the old names remain as aliases so existing connections keep working.
