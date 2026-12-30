# BullEscrow (delivery_vs_payment)

No custody two-party OTC escrow (see contracts/BullEscrow.sol).

Run `forge test` to compile and test the contracts.

## Ghost mode (built into the contract)
- `createDeal(seller, sellerPayout, buyerReceive, ...)`: `seller` is a one-time depositing wallet, proceeds go to `sellerPayout`,
  tokens go to `buyerReceive` (0x0 = defaults to `seller` / the buyer).
- `fundTokensWithPermit(id, deadline, v, r, s)`: anyone (the relayer) submits the seller's EIP-2612 permit and pays the gas.
  Needs a token with `permit`; otherwise the one-time wallet deposits with `approve` + `fundTokens` and needs a little ETH.
- Not a mixer: it never pools funds, every deal is a separate two-party swap.

## Fees
The contract cannot read USD prices, so `createDeal` takes a fee quote signed by `feeSigner` (set in the constructor) that is bound to the exact deal, the buyer, and an expiry. `MAX_FEE_BPS = 250` is enforced for every deal regardless of the signature. The signer can pick the fee up to the cap but can never touch funds. The fee schedule currently in force is published at `GET https://api.timotheia.com/api/v1` (agentFacts, fees).
Constructor: `BullEscrow(treasury, feeSigner)`.
