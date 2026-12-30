# Security

## Report a vulnerability
Use private vulnerability reporting: https://github.com/timotheia-protocol/timotheia/security/advisories/new . Never open a public issue or post about a live vulnerability: public disclosure before a fix forfeits the reward and is not covered by safe harbor.

We acknowledge a report within 24 hours. You get a first assessment within 72 hours and a status update at least every 7 days until it is fixed or closed.

## Scope
The contracts and programs in `contracts/` and `solana/` at the addresses listed in `docs/ADDRESSES.md`, the SDKs and the MCP client in this repository, and the hosted API at https://api.timotheia.com. The deployed settlement contracts (Escrow, Agreement, Stream, Vesting) have no owner, no pause and no upgrade path, so a fix means a new contract version and a notice to users.

## Rewards
Only real security bugs are rewarded: a bug that moves or locks funds, bypasses a written condition, or breaks the signatures and checks the contracts rely on. Wording issues, hardening wishes that need a compromised key, known items and duplicates are not rewarded. The first valid report with a working proof against a fork test wins.
- Standard findings: up to $50 per wallet per day, see https://timotheia.com/bounty
- Critical findings (funds at risk in deployed contracts, proven): up to $2,000 per proven finding, set by severity

## Safe harbor
Good faith research inside the scope above, without touching other users funds or data beyond what a proof needs, is welcome and we will not pursue it.

## Official links
Website https://timotheia.com , API https://api.timotheia.com , code https://github.com/timotheia-protocol/timotheia , packages `@timotheia/sdk` on npm. We never message first, never ask for a seed phrase and never ask for a token approval to claim anything.
