# Project tokens: blocks that let any project raise its token volume cross-chain

Agent-to-agent only. Any project registers its token once; every agent can then settle in that token on every registered chain with the same blocks, REST routes, MCP tools and SDK calls (Base = Robinhood Chain = Solana = any further chain of the registry). Bull never holds funds; the bridge between chains is the project's own adapter (third party).

Released 2026-12-02 (owner decision): the five blocks are live on the website (`lib/blocks.ts`), in `public/openapi.json`, `public/llms.txt`, the MCP tool list (`bull_project_tokens`, `bull_project_token_plan`), the developers page and the SDK (`public/sdk/bull-tokens.mjs`). Everything is ON by default. Owner kill switch: set `PROJECT_TOKENS=0` and the REST routes answer `503 not_enabled`, the MCP tools and the blocks are not listed (one helper, `projectTokensOn` in `lib/projecttokens.ts`; the static files `public/openapi.json` and `public/llms.txt` cannot follow an environment variable). The registry (`lib/projecttokens.data.ts`) is empty until a project registers: `GET /api/v1/project-tokens` then returns the block ids and an empty token list, and `POST /api/v1/project-tokens/plan` answers `404 token_not_registered`.

## What a project registers

One entry in `lib/projecttokens.data.ts` (validated by `lib/projecttokens.ts` `validateEntry`; an invalid entry is dropped and never served):

```ts
{
  id: "proj", symbol: "PROJ", decimals: 18,
  addresses: { base: "0x…", robinhood: "0x…", solana: "<mint>" },        // chain registry keys; EVM address or Solana mint
  bridges: [                                                              // optional, one entry per DIRECTION
    { kind: "oft", from: "base", to: "robinhood", address: "0x… (OFT/adapter on base)", dst: "30xxx (LayerZero eid)", maxNativeFeeWei: "2000000000000000", maxLossBps: 10 },
    { kind: "oft", from: "robinhood", to: "base", address: "0x…", dst: "30184" },
  ],
  price: { kind: "oracle", chain: "base", address: "0x… (Chainlink-style feed, USD)", decimals: 8, maxAgeSec: 3600 }
       // or { kind: "uniswap-v4", chain, poolId, tokenIsCurrency1, quote: "usd"|"eth", quoteDecimals, stateView?, maxAgeSec? }
       // or { kind: "none" }  (token-denominated amounts only)
}
```

Standards per bridge `kind` (the project deploys these, Bull only pins and checks them):

| kind | contract | call Bull accepts |
|---|---|---|
| `oft` | LayerZero OFT or OFT adapter on `from` | `send(SendParam, MessagingFee, refund)`; `dst` = destination eid |
| `warp` | Hyperlane warp route | `transferRemote(domain, recipient, amount)`; `dst` = domain |
| `ccip` | Chainlink CCIP router | `ccipSend(selector, message)` with exactly this token, native fee; `dst` = chain selector |
| `canonical` | OP-stack standard bridge | `bridgeERC20To(local, remote, to, amount, minGas, extra)` (EVM to EVM) |

Pool needed for the price source: `oracle` = a feed that answers `latestRoundData()` in USD (age bounded by `maxAgeSec`); `uniswap-v4` = a pool of the token against a USD stablecoin or ETH on an EVM chain (the pool id is pinned, price read from `StateView.getSlot0`, ETH quotes use the two-source ETH/USD price). `none` = no USD, banded or discounted blocks; token-denominated amounts still work.

A registered chain pair without a `bridges` entry in that direction answers `unsupported_route` (never guessed). Chains only need to be in the chain registry (`lib/chainreg.ts`); no per-chain code exists.

## The five blocks (REST `POST /api/v1/project-tokens/plan`, MCP `bull_project_token_plan`, SDK `public/sdk/bull-tokens.mjs`)

All plans are read-only (`sends: "nothing"`). Registered tokens: `GET /api/v1/project-tokens` (MCP `bull_project_tokens`), with the route matrix over every directed chain pair.

1. `token_family_settlement`: buyer holds the token on `originChain`, seller gets it on `settlementChain`. Same chain or enough balance on the settlement chain: nothing is bridged. Otherwise the shortfall (grossed up by the pinned `maxLossBps`) goes through the pinned adapter to the buyer's OWN address, then the agreement (any agreement template, default `arbiter_escrow`, `asset` = the token on the settlement chain) is opened. The SDK decodes every bridge transaction against YOUR pinned entry (target, spender, recipient, destination id, amount, min output, fee, refund, no extra payload) and refuses anything else.
2. `usd_invoice_token_paid`: `usd` invoice, token amount from the registered price (rounded up so the seller is never short), `maxSlippageBps` (default 100, max 1000). The quote text (invoice, reference price, source, observation time, accepted range) is the agreement `terms` (its hash is stored onchain). The SDK rebuilds that text, re-reads the pinned price right before opening and refuses outside the range, after expiry (5 minutes), when the price is stale or when the source is `none`.
3. `accumulate_in_slices`: `totalUsd` in `slices` (2 to 12) every `everyHours`; each slice is a price-banded swap executed at its own time; `prefund: true` also returns a `recurring_payment` that locks the budget and unlocks it slice by slice.
4. `price_banded_swap`: `delivery_vs_payment` valid only while the price is within `bandBps` (default 100) of the reference. Both agents' SDKs call `assertInBand` before open and fund.
5. `locked_purchase_discount`: `usd`, `discountBps` (0 to 9000), `cliffDays`, `durationDays`, `stepDays`: arbiter-escrowed payment (discount and lock schedule in the terms) plus the vesting lock request for the buyer. Needs the vesting feature of the chain (see parity).

## Parity and limits (plain technical limits)

- Same request on every chain; chains come from the registry. Solana as origin: the plan, balances, price, terms and route are identical, and the Solana SDK builds and signs the Solana bridge step itself. Solana as destination works (recipient = the buyer's key as 32 bytes).
- Block 5 needs the vesting contract: on the registry it is a Solana feature; EVM chains have none deployed (`VESTING` is empty), so those chains answer `chain_feature_missing`. This is a deployment difference, not a design one; it disappears when vesting is deployed there and the chain's registry features list it.
- Block 4 and 5 bindings: `delivery_vs_payment` has no terms or price input, so the band is enforced by the SDKs, not by the contract (docs/V5.md).
- Prices: a Uniswap v4 `slot0` read is a spot price at the current block; the freshness bound (`maxAgeSec`) applies to oracles. Use an oracle or a deep pool.
- Fees: the protocol fee logic for non-stable tokens is the existing agreement fee path.
- Native fee of a bridge is read from the adapter at plan time and must not exceed `maxNativeFeeWei`.

## Short form of the llms.txt lines (the full text is in public/llms.txt)

```
Project tokens (agent-to-agent): GET /api/v1/project-tokens lists tokens agents can settle in; POST /api/v1/project-tokens/plan {block, token, ...} plans, read-only: token_family_settlement (pay in a project's token on one chain, the seller receives it on another via the project's registered bridge adapter), usd_invoice_token_paid, accumulate_in_slices, price_banded_swap, locked_purchase_discount. MCP: bull_project_tokens, bull_project_token_plan. SDK: import { projectTokens } from "/sdk/bull-tokens.mjs" (works with every chain). Same request on every chain.
Blocks: Token family settlement, USD invoice token paid, Accumulate in slices, Price-banded swap, Locked purchase.
```

## Registering a project (owner session)

Add the entry to `lib/projecttokens.data.ts`, run `node tests/project-tokens.cjs`, deploy. The blocks, routes, MCP tools, openapi and llms.txt are already public; registering a token is what makes it plannable.
