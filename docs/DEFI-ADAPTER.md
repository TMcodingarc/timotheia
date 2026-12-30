# DeFi position adapter: design

Goal: blocks for agentic DeFi that behave identically on every EVM chain of the registry. A protocol is one registry entry per chain, never chain-specific code. Template: the project-token registry (docs/PROJECT-TOKENS.md). Not enabled on the hosted API until it is released.

## 1. What the conditions can read today

- **On-chain (contracts/BullAgreement.sol): any target, any view call.** createAgreement only checks `target != 0` and `data.length >= 4` for CallGte / CallLte / CallGteHeld / CallLteHeld (BullAgreement.sol:166-167). `_callMet` is a `staticcall` with `CALL_GAS = 100_000` (BullAgreement.sol:69, 319-324) and decodes **only the first 32-byte word** (`abi.decode(ret, (uint256))`, :322).
- **The effective gate is the server, because of the signed quote.** createAgreement needs a quote signed by `feeSigner` that binds every condition (BullAgreement.sol:150, quote hash described at ~:326-330). Nobody can create an agreement with a condition the server did not sign.
- **Server rules (the hosted API):**
  - `call_gte` / `call_lte` always become the **held** kinds 7/8: must stay true 10 minutes (`HOLD = 600`, BullAgreement.sol:71) and be seen by pokes (`MAX_GAP = 300`, :74).
  - The call is simulated now and must return **exactly one uint256 (32 bytes)**; the only exception is the Uniswap v4 `getSlot0` read.
  - A read of `balanceOf(payer|payee)` is refused (borrowable balance).
  - Held conditions are refused on a chain whose keeper wallet holds less than 2e14 wei.
- **Consequence for adapters:**
  - Fits as is: Pendle `getPtToSyRate(market, twap)` (one uint256), ERC-4626 `convertToAssets(uint256)`, Aave Oracle `getAssetPrice(address)`, `balanceOf` of a third wallet.
  - Does **not** fit: Aave `getUserAccountData` (six words, health factor is the sixth, the contract compares the first, which is the collateral), Chainlink-style `latestRoundData` (first word is a round id), anything returning a struct.
  - Options for a health-factor condition: (a) a small helper view contract per chain that returns the health factor as one uint256 (a new contract, no change to Timotheia contracts, deployer wallet deployment), or (b) a Timotheia contract change that selects a word index (needs a new agreement generation, redeploy). Recommendation: (a).

## 2. What escrow, agreement, stream and vesting do with unusual tokens

All four pull with the same pattern: record balance, `transferFrom`, require the balance rose by **exactly** `amount` (BullEscrow.sol:306-312, BullAgreement.sol:350-356, BullStream.sol:273-279, BullVesting.sol:177-183: `bal1 - bal0 != amount` reverts `WrongAmount`). Payouts use `_trySend` and require the balance to drop by **at least** `amount` (BullEscrow.sol:330-339, BullAgreement.sol:389-398, BullStream.sol:241-250); a failed send is credited to `owed` and pulled with `claim`.

- **Fee-on-transfer tokens:** rejected on purpose at funding (revert `WrongAmount`). Nothing is lost.
- **Rebasing tokens (Aave aTokens, other balance-growth tokens):**
  - The contracts store a fixed `amount`. The token balance of the contract grows while funds sit in escrow; only `amount` is paid out. The surplus stays in the contract: there is no sweep and no admin (header of BullEscrow.sol and BullAgreement.sol: "No owner, no admin, no upgrade path"). So the growth is unreachable.
  - aTokens move scaled balances, so a transfer can change the balance by `amount` plus or minus a unit of rounding. If that happens, the exact-delta check at funding (`!= amount`) reverts, and the at-least check on payout turns a shortfall into `owed`. This follows from Aave's scaled balance design.
  - Decision for the adapter: refuse raw aTokens. Accept a non-rebasing wrapper (an ERC-4626 static wrapper of the aToken, if the market has one) and treat it like any ERC-4626 share (the hosted API already prices a pinned list of shares through `convertToAssets`).
- **Pendle PT:** a plain ERC-20 without rebasing; passes the exact-delta check. Fits `delivery_vs_payment`.
- **Pendle YT:** accrues interest to whoever holds it, in this case the escrow contract. No contract function can claim it, so it would be unreachable. Refuse YT until a claim hook exists (needs a new contract generation or a wrapper).
- **ERC-4626 shares (Morpho vaults and similar, non-rebasing):** pass; the price is `convertToAssets`.

## 3. ERC-721 (Uniswap v4 positions and other NFTs)

Not supported. The contracts know only an ERC-20 interface (BullEscrow.sol:4-9, BullAgreement.sol:4-8) and none implements `onERC721Received`; `grep 721 contracts/*.sol` finds nothing. An NFT delivery needs a **new escrow contract** (deployer wallet deployment, registry entry per chain), not a server change.

## 4. The template to copy: project tokens

- Registry data: a `PROJECT_TOKENS` list, validated entry by entry; an invalid entry is dropped, never served.
- Entry shape (docs/PROJECT-TOKENS.md): `id`, `symbol`, `decimals`, `addresses` per chain **registry key**, optional `bridges` per direction, `price` as `oracle` (Chainlink-style `latestRoundData`, USD), `uniswap-v4` (pool read) or `none`.
- Surfaces: `GET /api/v1/project-tokens`, `POST /api/v1/project-tokens/plan` (read only), MCP tools `timotheia_project_tokens` and `timotheia_project_token_plan`, SDK `public/sdk/timotheia-tokens.mjs`, and the token blocks in the block catalogue.
- The project-token surfaces are on by default. The DeFi adapter is the opposite: every surface is off until it is explicitly enabled.
- Gap for Pendle: the `oracle` price kind expects USD. Pendle's Chainlink-style wrapper returns the PT-to-SY rate (a ratio), not USD, so a USD value needs the ratio times a USD price of the SY underlying. That needs new price kinds (below).

## 5. Proposed registry entry (one entry per protocol and chain, no chain code)

```ts
// DeFi position registry (new). Validated like a project-token entry; invalid entries are dropped.
export type DefiPriceSource =
  | { kind: "pendle-pt"; oracle: string; market: string; twapSec: number /* 900 or 1800 */; underlying: PriceSource }   // getPtToSyRate(market, twap) x underlying USD
  | { kind: "erc4626"; convertToAssetsOf: string; underlying: PriceSource }                                              // generalised ERC-4626 share pricing
  | { kind: "aave-oracle"; oracle: string; asset: string; decimals: number };                                            // getAssetPrice(asset)
export type DefiPosition = {
  id: string;                      // "pendle:pt:<market-id>", "aave:wrapped:<asset>", "morpho:vault:<id>"
  protocol: "pendle" | "aave" | "morpho" | string;
  form: "pt" | "erc4626" | "wrapped-atoken";   // "yt", "atoken" (raw) and "nft" are refused, see sections 2 and 3
  token: Record<string, string>;   // chain registry key -> token address (a chain without an entry answers position_not_available_on_chain)
  decimals: number;
  maturity?: number;               // unix seconds; the plan refuses a deal that expires after maturity
  price: DefiPriceSource;          // per chain pin where addresses differ: price.chain
  health?: { helper: string; chain: string };   // optional single-uint256 health reader (section 1, option a)
};
```

- Enablement: every surface is off until enabled (routes answer 503 `not_enabled`, MCP tools and blocks are not listed).
- A chain is served only if the registry says it is enabled and the entry has an address for it; unsupported pairs answer a clear code, never a guess (same rule as `unsupported_route` for bridges).
- Parity text: a protocol that is not deployed on a chain is a physical difference; state it in the parity docs per protocol.

Blocks that need only server changes (no Timotheia contract change):
1. PT swap: `delivery_vs_payment` with an allow-list check and a price band (SDK `assertInBand`, as in project-token block 4).
2. Maturity-gated release: `time_after` condition at maturity plus the escrow already there.
3. ERC-4626 share swap or accumulation slices (same plan code as the project-token blocks).
4. Price band against Pendle oracle or Aave oracle through a held `call_gte` / `call_lte` (single uint256).

Blocks that need deployer wallet deployments:
5. Aave health-factor condition: helper view contract per chain (new contract).
6. NFT positions: new NFT escrow contract per chain.
7. YT or raw aToken in escrow: new generation (claim or sweep hook), or a wrapper that makes them non-rebasing and claimable.

## 6. Where a new block has to be added

A block is added everywhere in the same change: the block catalogue (status live), public/openapi.json, public/llms.txt, the MCP tool list, the SDK, the developers page and the docs. A block that is a new agreement template also updates the chain registry's unsupported template list, the per chain template counts, the Solana template table (Solana answers `template_not_supported` where it cannot do it) and the parity docs.

Guard tests cover the parity matrix, the chain surfaces, the public wording and the chain parity of every registry chain.

Recommendation: plan routes like project tokens (no template count change, no per chain template lists).

## 7. Open points

- Pendle addresses per chain (deployment files in pendle-core-v2-public, e.g. `8453-core.json`); the docs state one oracle address for all networks (`0x5542be50420E88dd7D5B4a3D488FA6ED82F6DAc2`).
- Whether Pendle's oracle read stays under `CALL_GAS = 100_000`, and the oracle initialisation per market (cardinality, wait time) before a condition can use it.
- Aave rounding on aToken transfers, and whether a wrapped aToken exists per market and chain.
- The Aave health-factor helper needs design and a deployment per chain.
- The keeper wallet must be funded on every chain where held conditions are offered.
- Fees for tokens without a DexScreener pool: a PT or a share is priced at 0 (minimum fee) or refused until its price kind is implemented.
